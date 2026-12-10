import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import bcrypt from 'bcryptjs';
import { query, getOrgId, withTransaction } from '../db';
import { env } from '../env';
import { requireAuth, requireRole, ADMIN_OR_HR, AuthUser } from '../auth';
import { asyncHandler, badRequest, notFound, conflict, textField } from '../util';
import { writeAuditEvent } from '../audit';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Remove the PII files that belong to a deleted employee. The DB cascade
 * removes attendance rows, but files on disk are not part of the transaction:
 * without this, an offboarded person's avatars (public) and private selfie
 * captures stayed on the volume forever. Best-effort — a filesystem error must
 * never fail the already-committed deletion.
 */
async function removeEmployeeFiles(profileId: string, attendanceIds: string[]): Promise<void> {
  if (!UUID_RE.test(profileId)) return;
  const removeDir = async (root: string, name: string): Promise<void> => {
    if (!UUID_RE.test(name)) return;
    const absRoot = path.resolve(root);
    const dir = path.resolve(absRoot, name);
    if (!dir.startsWith(absRoot + path.sep)) return;
    try {
      await fs.promises.rm(dir, { recursive: true, force: true });
    } catch (err: any) {
      console.warn('[employees] could not remove ' + dir + ': ' + err?.message);
    }
  };
  await removeDir(path.resolve(env.dataDir, 'avatars'), profileId);
  for (const recordId of attendanceIds) {
    await removeDir(path.resolve(env.dataDir, 'selfies'), recordId);
  }
}

/** Roles that may read compensation. Everyone else gets the field omitted. */
const SALARY_ROLES = ADMIN_OR_HR;

const router = Router();

// Writes require ADMIN or HR; reads also open to managerial roles (they
// need the team directory). GET is mounted before the write guard.
router.use(requireAuth);
router.get('/', (req, res, next) => {
  // EMPLOYEE is allowed too: the client's "My Teammates" page (and people
  // search) relies on this endpoint, and the _scopeTeam predicate below
  // returns only the caller, their direct reports and their own team. The
  // salary field is still omitted for every non-ADMIN/HR role.
  const ok = [...ADMIN_OR_HR, 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'].includes(req.user!.role);
  if (!ok) return res.status(403).json({ error: 'Requires role: ADMIN or HR' });
  // Managerial roles see their team, not the whole org (reports summaries
  // must only include employees whose attendance they can actually read).
  req.query._scopeTeam = '1';
  next();
});
const requireWrite = requireRole(...ADMIN_OR_HR);

/** Form dropdowns left on "None" and untouched inputs arrive as empty
 *  strings. Store NULL for those instead of failing on a uuid/date column. */
const blankToNull = (v: unknown): unknown =>
  v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? null : v;

const SELECT_PROFILE = `
  select id, organization_id, email, name, role, status, verified, employee_id,
         designation, department, line_manager_id, team_id, shift_id, avatar,
         employment_type, work_type, joining_date, salary, mobile,
         to_char(joining_date, 'YYYY-MM-DD') as joining_date, emergency_contact, location, created, updated
  from profiles`;

function toClient(r: any, options: { includeSalary?: boolean } = {}) {
  const client: Record<string, unknown> = {
    id: r.id,
    organizationId: r.organization_id,
    email: r.email,
    name: r.name,
    role: r.role,
    status: r.status,
    verified: r.verified,
    employeeId: r.employee_id,
    designation: r.designation,
    department: r.department,
    lineManagerId: r.line_manager_id,
    teamId: r.team_id,
    shiftId: r.shift_id,
    avatar: r.avatar,
    employmentType: r.employment_type,
    workType: r.work_type,
    joiningDate: r.joining_date,
    mobile: r.mobile,
    emergencyContact: r.emergency_contact,
    location: r.location,
    created: r.created,
    updated: r.updated,
  };
  // Compensation is privileged data: only ADMIN/HR may receive it. Other
  // roles (MANAGER/TEAM_LEAD/MANAGEMENT included) get no salary key at all.
  if (options.includeSalary !== false) client.salary = r.salary;
  return client;
}

/**
 * GET /api/employees — all profiles for the org.
 * `?includeInactive=1` keeps offboarded employees visible (directory filter).
 */
router.get('/', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const params: unknown[] = [orgId];
  let sql = `${SELECT_PROFILE} where organization_id = $1`;
  if (req.query.includeInactive !== '1') {
    sql += ` and status <> 'INACTIVE'`;
  }
  if (req.query._scopeTeam === '1' && !['ADMIN', 'HR'].includes(req.user!.role)) {
    params.push(req.user!.id);
    sql += ` and (id = $${params.length} or line_manager_id = $${params.length}
      or team_id in (select team_id from profiles where id = $${params.length}))`;
  }
  sql += ' order by created asc';
  const { rows } = await query(sql, params);
  // Salary is privileged: managers/team leads/managers-of-managers only see
  // directory fields, never compensation.
  const includeSalary = SALARY_ROLES.includes(req.user!.role);
  res.json({ employees: rows.map(r => toClient(r, { includeSalary })) });
}));

/** Number of non-deactivated ADMIN accounts other than `profileId`. */
async function activeAdminCountExcluding(profileId: string): Promise<number> {
  const { rows } = await query<{ count: number }>(
    "select count(*)::int as count from profiles where role = 'ADMIN' and status <> 'INACTIVE' and id <> $1",
    [profileId],
  );
  return rows[0]?.count ?? 0;
}

/**
 * POST /api/employees — create an employee account.
 * Body: name, email, password, role, employeeId?, designation?, department?, ...
 * Accounts are created verified and ACTIVE (no email system).
 */
router.post('/', requireWrite, asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const b = req.body ?? {};
  const name = textField(b.name, 'name', { required: true, max: 120 });
  const email = textField(b.email, 'email', { required: true, max: 254 });
  if (!b.password) throw badRequest('password is required (admin sets the initial password)');
  // Same minimum as change-password/reset-password: a 1-character bootstrap
  // password is a lockout/brute-force risk, so creation enforces >= 8 too.
  if (String(b.password).length < 8) throw badRequest('password must be at least 8 characters');
  if (String(b.password).length > 200) throw badRequest('password must be at most 200 characters');
  if (!b.role) throw badRequest('role is required');
  const employeeCode = b.employeeId !== undefined && b.employeeId !== null
    ? textField(b.employeeId, 'employeeId', { max: 60 })
    : null;
  const designation = textField(b.designation, 'designation', { max: 120 });
  const department = textField(b.department, 'department', { max: 120 });
  const mobile = textField(b.mobile, 'mobile', { max: 30 });
  const emergencyContact = textField(b.emergencyContact, 'emergencyContact', { max: 200 });
  const location = textField(b.location, 'location', { max: 120 });

  const allowedRoles = ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE', 'TEAM_LEAD', 'MANAGEMENT'];
  if (!allowedRoles.includes(b.role)) throw badRequest(`role must be one of: ${allowedRoles.join(', ')}`);

  const existing = await query('select id from profiles where lower(email) = lower($1) limit 1', [email]);
  if (existing.rows.length > 0) throw badRequest('A user with this email already exists');
  if (employeeCode) {
    const dupId = await query('select id from profiles where employee_id = $1 limit 1', [employeeCode]);
    if (dupId.rows.length > 0) throw badRequest('An employee with this employee ID already exists');
  }

  const hash = await bcrypt.hash(String(b.password), 10);
  const { rows } = await query(
    `insert into profiles
       (organization_id, email, password_hash, name, role, status, verified,
        employee_id, designation, department, line_manager_id, team_id, shift_id,
        employment_type, work_type, joining_date, salary, mobile, emergency_contact, location)
     values ($1,$2,$3,$4,$5,'ACTIVE',true,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     returning id`,
    [
      orgId, email, hash, name, b.role,
      blankToNull(employeeCode), blankToNull(designation), blankToNull(department),
      blankToNull(b.lineManagerId), blankToNull(b.teamId), blankToNull(b.shiftId),
      blankToNull(b.employmentType), blankToNull(b.workType), blankToNull(b.joiningDate),
      blankToNull(b.salary), blankToNull(mobile), blankToNull(emergencyContact), blankToNull(location),
    ],
  );

  const created = await query(`${SELECT_PROFILE} where id = $1`, [rows[0].id]);
  // Row history: the profiles AFTER INSERT trigger records this create with
  // the request's actor context (db.ts) — no explicit duplicate row here.
  res.status(201).json({ employee: toClient(created.rows[0]) });
}));

/**
 * PATCH /api/employees/:id — update profile fields.
 */
router.patch('/:id', requireWrite, asyncHandler(async (req, res) => {
  const b = req.body ?? {};
  const orgId = await getOrgId();
  const target = (await query(
    'select id, role, status from profiles where id = $1 and organization_id = $2 limit 1',
    [req.params.id, orgId],
  )).rows[0];
  if (!target) throw notFound('Employee not found');

  const fields: Record<string, unknown> = {};
  if (b.role !== undefined && !['ADMIN','HR','MANAGER','EMPLOYEE','TEAM_LEAD','MANAGEMENT'].includes(b.role)) {
    throw badRequest('Invalid role');
  }
  if (b.status !== undefined && !['ACTIVE','INACTIVE','ON_LEAVE'].includes(b.status)) {
    throw badRequest('Invalid status');
  }
  const nextRole = b.role !== undefined ? b.role : target.role;
  const nextStatus = b.status !== undefined ? b.status : target.status;
  const removesActiveAdmin = target.role === 'ADMIN' && (nextRole !== 'ADMIN' || nextStatus === 'INACTIVE');
  if (removesActiveAdmin && (await activeAdminCountExcluding(target.id)) === 0) {
    throw conflict('Cannot remove the last administrator — promote another ADMIN first');
  }
  if (target.id === req.user!.id && b.status === 'INACTIVE') {
    throw conflict('You cannot deactivate your own account');
  }
  if (b.lineManagerId === req.params.id) {
    throw badRequest('An employee cannot be their own line manager');
  }
  // Length caps on the free-text columns (consistent with create).
  const textCaps: Record<string, number> = {
    name: 120, email: 254, employeeId: 60, designation: 120, department: 120,
    employmentType: 40, workType: 40, mobile: 30, emergencyContact: 200,
    location: 120, avatar: 500,
  };
  const map: Record<string, string> = {
    name: 'name', email: 'email', role: 'role', status: 'status',
    employeeId: 'employee_id', designation: 'designation', department: 'department',
    lineManagerId: 'line_manager_id', teamId: 'team_id', shiftId: 'shift_id',
    employmentType: 'employment_type', workType: 'work_type', joiningDate: 'joining_date',
    salary: 'salary', mobile: 'mobile', emergencyContact: 'emergency_contact',
    location: 'location', avatar: 'avatar',
  };
  for (const [k, col] of Object.entries(map)) {
    if (b[k] !== undefined) {
      if (textCaps[k] !== undefined) {
        fields[col] = blankToNull(textField(b[k], k, { max: textCaps[k] }));
      } else {
        fields[col] = blankToNull(b[k]);
      }
    }
  }
  if (b.password !== undefined) {
    if (String(b.password).length < 8) throw badRequest('password must be at least 8 characters');
    if (String(b.password).length > 200) throw badRequest('password must be at most 200 characters');
  }
  const keys = Object.keys(fields);
  if (keys.length === 0 && b.password === undefined) throw badRequest('No fields to update');

  await withTransaction(async (client) => {
    if (keys.length > 0) {
      const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
      const params = [req.params.id, ...keys.map(k => fields[k])];
      await client.query(`update profiles set ${sets} where id = $1`, params);
    }
    if (b.password !== undefined) {
      const hash = await bcrypt.hash(String(b.password), 10);
      await client.query('update profiles set password_hash = $1 where id = $2', [hash, req.params.id]);
    }
  });

  const updated = await query(`${SELECT_PROFILE} where id = $1`, [req.params.id]);
  if (updated.rows.length === 0) throw notFound('Employee not found');
  // The profiles AFTER UPDATE trigger records the row change; an admin setting
  // a password from the edit form additionally gets a semantic PASSWORD_RESET
  // event (never the password itself).
  if (b.password !== undefined) {
    await writeAuditEvent({
      action: 'PASSWORD_RESET',
      table: 'profiles',
      recordId: req.params.id,
      actorId: req.user!.id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      organizationId: req.user!.organizationId,
      details: { target_email: updated.rows[0].email, source: 'employee_update' },
      req,
    });
  }
  res.json({ employee: toClient(updated.rows[0]) });
}));

/**
 * DELETE /api/employees/:id — full cascade delete: attendance, leaves,
 * reviews, notifications authored for them, then the profile row.
 */
router.delete('/:id', requireWrite, asyncHandler(async (req, res) => {
  const id = req.params.id;
  // Lockout guards: an account must never delete itself (the caller would lose
  // the session that is doing the deleting) and the last ADMIN must survive.
  if (id === req.user!.id) throw conflict('You cannot delete your own account');
  const orgId = await getOrgId();
  const target = (await query(
    'select id, role from profiles where id = $1 and organization_id = $2 limit 1',
    [id, orgId],
  )).rows[0];
  if (!target) throw notFound('Employee not found');
  if (target.role === 'ADMIN' && (await activeAdminCountExcluding(id)) === 0) {
    throw conflict('Cannot delete the last administrator account');
  }
  // Capture the attendance ids BEFORE the cascade so their private photo
  // folders can be removed from the volume afterwards.
  const attendanceIds = (await query<{ id: string }>(
    'select id from attendance where profile_id = $1::uuid or employee_id = $1::text or employee_id = (select employee_id from profiles where id = $1::uuid)',
    [id],
  )).rows.map((row) => String(row.id));
  await withTransaction(async (client) => {
    await client.query('delete from attendance where profile_id = $1::uuid or employee_id = $1::text or employee_id = (select employee_id from profiles where id = $1::uuid)', [id]);
    await client.query(`delete from leaves where employee_id = $1::text or employee_id = (select employee_id from profiles where id = $1::uuid)`, [id]);
    await client.query(`delete from performance_reviews where employee_id = $1::text or employee_id = (select employee_id from profiles where id = $1::uuid)`, [id]);
    await client.query('delete from notifications where user_id = $1', [id]);
    // Per-user notification preferences are namespaced settings rows; they are
    // personal data with no FK, so cascade delete does not touch them.
    await client.query("delete from settings where organization_id = $1 and key = 'user_notif_prefs_' || $2", [orgId, id]);
    // NOTE: audit history intentionally survives employee deletion. Deleting
    // the actor's audit rows would have let a deleted account erase the trail
    // of what it did (and the admin-side history of its own offboarding).
    // Clear references so FKs don't dangle
    await client.query('update profiles set line_manager_id = null where line_manager_id = $1', [id]);
    await client.query('update teams set leader_id = null where leader_id = $1', [id]);
    await client.query('update announcements set author_id = null where author_id = $1', [id]);
    const deleted = await client.query('delete from profiles where id = $1 returning id', [id]);
    if (deleted.rowCount === 0) throw notFound('Employee not found');
  });
  await removeEmployeeFiles(id, attendanceIds);
  res.json({ success: true });
}));

/**
 * POST /api/employees/:id/verify — mark the account verified/active.
 * POST /api/employees/:id/offboard — status INACTIVE (blocks login).
 * POST /api/employees/:id/reactivate — back to ACTIVE.
 * Body for offboard/reactivate: optional { status: 'ACTIVE'|'INACTIVE'|'ON_LEAVE' }
 */
router.post('/:id/:action(verify|offboard|reactivate)', requireWrite, asyncHandler(async (req, res) => {
  const id = req.params.id;
  const orgId = await getOrgId();
  let sql: string;
  switch (req.params.action) {
    case 'verify':
      sql = `update profiles set verified = true, status = 'ACTIVE' where id = $1 and organization_id = $2`;
      break;
    case 'offboard': {
      // Offboarding yourself (or the last admin) is the same lockout as
      // self-deletion; refuse it explicitly.
      const target = (await query(
        'select id, role from profiles where id = $1 and organization_id = $2 limit 1',
        [id, orgId],
      )).rows[0];
      if (!target) throw notFound('Employee not found');
      if (target.id === req.user!.id) throw conflict('You cannot deactivate your own account');
      if (target.role === 'ADMIN' && (await activeAdminCountExcluding(id)) === 0) {
        throw conflict('Cannot deactivate the last administrator');
      }
      sql = `update profiles set status = 'INACTIVE' where id = $1 and organization_id = $2`;
      break;
    }
    default:
      sql = `update profiles set status = 'ACTIVE' where id = $1 and organization_id = $2`;
  }
  const { rowCount } = await query(sql, [id, orgId]);
  if (rowCount === 0) throw notFound('Employee not found');
  const updated = await query(`${SELECT_PROFILE} where id = $1`, [id]);
  res.json({ employee: toClient(updated.rows[0]) });
}));

/**
 * POST /api/employees/:id/reset-password — admin sets a new password.
 * Body: { password }
 */
router.post('/:id/reset-password', requireWrite, asyncHandler(async (req, res) => {
  const password = req.body?.password;
  if (!password || String(password).length < 8) throw badRequest('password must be at least 8 characters');
  const hash = await bcrypt.hash(String(password), 10);
  const { rows, rowCount } = await query(
    'update profiles set password_hash = $1 where id = $2 returning id, email, role',
    [hash, req.params.id],
  );
  if (rowCount === 0) throw notFound('Employee not found');
  await writeAuditEvent({
    action: 'PASSWORD_RESET',
    table: 'profiles',
    recordId: req.params.id,
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    organizationId: req.user!.organizationId,
    details: { target_email: rows[0]?.email ?? null, source: 'admin_reset' },
    req,
  });
  res.json({ success: true });
}));

/** Backwards-compatible re-export: the audit helper now lives in ../audit. */
export { writeAudit } from '../audit';

export default router;
