import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { query, getOrgId, withTransaction } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR, AuthUser } from '../auth';
import { asyncHandler, badRequest, notFound } from '../util';

const router = Router();

// Writes require ADMIN or HR; reads also open to managerial roles (they
// need the team directory). GET is mounted before the write guard.
router.use(requireAuth);
router.get('/', (req, res, next) => {
  const ok = [...ADMIN_OR_HR, 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT'].includes(req.user!.role);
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

function toClient(r: any) {
  return {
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
    salary: r.salary,
    mobile: r.mobile,
    emergencyContact: r.emergency_contact,
    location: r.location,
    created: r.created,
    updated: r.updated,
  };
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
  res.json({ employees: rows.map(toClient) });
}));

/**
 * POST /api/employees — create an employee account.
 * Body: name, email, password, role, employeeId?, designation?, department?, ...
 * Accounts are created verified and ACTIVE (no email system).
 */
router.post('/', requireWrite, asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const b = req.body ?? {};
  if (!b.name) throw badRequest('name is required');
  if (!b.email) throw badRequest('email is required');
  if (!b.password) throw badRequest('password is required (admin sets the initial password)');
  if (!b.role) throw badRequest('role is required');

  const allowedRoles = ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE', 'TEAM_LEAD', 'MANAGEMENT'];
  if (!allowedRoles.includes(b.role)) throw badRequest(`role must be one of: ${allowedRoles.join(', ')}`);

  const existing = await query('select id from profiles where lower(email) = lower($1) limit 1', [b.email]);
  if (existing.rows.length > 0) throw badRequest('A user with this email already exists');
  if (b.employeeId) {
    const dupId = await query('select id from profiles where employee_id = $1 limit 1', [b.employeeId]);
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
      orgId, String(b.email).trim(), hash, b.name, b.role,
      blankToNull(b.employeeId), blankToNull(b.designation), blankToNull(b.department),
      blankToNull(b.lineManagerId), blankToNull(b.teamId), blankToNull(b.shiftId),
      blankToNull(b.employmentType), blankToNull(b.workType), blankToNull(b.joiningDate),
      blankToNull(b.salary), blankToNull(b.mobile), blankToNull(b.emergencyContact), blankToNull(b.location),
    ],
  );

  const created = await query(`${SELECT_PROFILE} where id = $1`, [rows[0].id]);
  await writeAudit(req.user, 'profiles', rows[0].id, 'INSERT', null, toClient(created.rows[0]));
  res.status(201).json({ employee: toClient(created.rows[0]) });
}));

/**
 * PATCH /api/employees/:id — update profile fields.
 */
router.patch('/:id', requireWrite, asyncHandler(async (req, res) => {
  const b = req.body ?? {};
  const fields: Record<string, unknown> = {};
  if (b.role !== undefined && !['ADMIN','HR','MANAGER','EMPLOYEE','TEAM_LEAD','MANAGEMENT'].includes(b.role)) {
    throw badRequest('Invalid role');
  }
  if (b.status !== undefined && !['ACTIVE','INACTIVE','ON_LEAVE'].includes(b.status)) {
    throw badRequest('Invalid status');
  }
  if (b.lineManagerId === req.params.id) {
    throw badRequest('An employee cannot be their own line manager');
  }
  const map: Record<string, string> = {
    name: 'name', email: 'email', role: 'role', status: 'status',
    employeeId: 'employee_id', designation: 'designation', department: 'department',
    lineManagerId: 'line_manager_id', teamId: 'team_id', shiftId: 'shift_id',
    employmentType: 'employment_type', workType: 'work_type', joiningDate: 'joining_date',
    salary: 'salary', mobile: 'mobile', emergencyContact: 'emergency_contact',
    location: 'location', avatar: 'avatar',
  };
  for (const [k, col] of Object.entries(map)) {
    if (b[k] !== undefined) fields[col] = blankToNull(b[k]);
  }
  if (b.password !== undefined) {
    if (String(b.password).length < 6) throw badRequest('password must be at least 6 characters');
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
  await writeAudit(req.user, 'profiles', req.params.id, 'UPDATE', null, toClient(updated.rows[0]));
  res.json({ employee: toClient(updated.rows[0]) });
}));

/**
 * DELETE /api/employees/:id — full cascade delete: attendance, leaves,
 * reviews, notifications authored for them, then the profile row.
 */
router.delete('/:id', requireWrite, asyncHandler(async (req, res) => {
  const id = req.params.id;
  await withTransaction(async (client) => {
    await client.query('delete from attendance where profile_id = $1::uuid or employee_id = $1::text or employee_id = (select employee_id from profiles where id = $1::uuid)', [id]);
    await client.query(`delete from leaves where employee_id = $1::text or employee_id = (select employee_id from profiles where id = $1::uuid)`, [id]);
    await client.query(`delete from performance_reviews where employee_id = $1::text or employee_id = (select employee_id from profiles where id = $1::uuid)`, [id]);
    await client.query('delete from notifications where user_id = $1', [id]);
    await client.query('delete from audit_logs where actor_id = $1', [id]);
    // Clear references so FKs don't dangle
    await client.query('update profiles set line_manager_id = null where line_manager_id = $1', [id]);
    await client.query('update teams set leader_id = null where leader_id = $1', [id]);
    await client.query('update announcements set author_id = null where author_id = $1', [id]);
    const deleted = await client.query('delete from profiles where id = $1 returning id', [id]);
    if (deleted.rowCount === 0) throw notFound('Employee not found');
  });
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
  let sql: string;
  switch (req.params.action) {
    case 'verify':
      sql = `update profiles set verified = true, status = 'ACTIVE' where id = $1`;
      break;
    case 'offboard':
      sql = `update profiles set status = 'INACTIVE' where id = $1`;
      break;
    default:
      sql = `update profiles set status = 'ACTIVE' where id = $1`;
  }
  const { rowCount } = await query(sql, [id]);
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
  if (!password || String(password).length < 6) throw badRequest('password must be at least 6 characters');
  const hash = await bcrypt.hash(String(password), 10);
  const { rowCount } = await query('update profiles set password_hash = $1 where id = $2', [hash, req.params.id]);
  if (rowCount === 0) throw notFound('Employee not found');
  res.json({ success: true });
}));

/** Audit helper used by other route modules — records who changed what. */
export async function writeAudit(
  actor: AuthUser | undefined,
  tableName: string,
  recordId: string,
  action: 'INSERT' | 'UPDATE' | 'DELETE',
  oldData?: unknown,
  newData?: unknown,
): Promise<void> {
  await query(
    `insert into audit_logs (actor_id, actor_role, actor_org_id, organization_id, table_name, record_id, action, old_data, new_data)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      actor?.id ?? null, actor?.role ?? null, actor?.organizationId ?? null,
      actor?.organizationId ?? null, tableName, recordId, action,
      oldData ? JSON.stringify(oldData) : null, newData ? JSON.stringify(newData) : null,
    ],
  );
}

export default router;
