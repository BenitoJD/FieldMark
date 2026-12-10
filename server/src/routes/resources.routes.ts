import { Router } from 'express';
import { query, getOrgId } from '../db';
import { notifyAnnouncement } from '../notifications';
import { requireAuth, requireRole, ADMIN_OR_HR, AuthUser } from '../auth';
import {
  asyncHandler, badRequest, notFound, forbidden,
  jsonbParam, textField,
} from '../util';

/**
 * Generic org-scoped CRUD for simple resources. Rows are returned in their
 * native snake_case shape (the frontend services map them to domain types),
 * exactly like PostgREST did.
 */

interface ResourceDef {
  table: string;
  /** Columns a client may write. */
  writable: string[];
  /** Columns a client may read (default: *). */
  readable?: string[];
  /** Roles allowed to write. Read is any authenticated user. */
  writeRoles?: string[];
  /**
   * Roles allowed to CREATE rows (defaults to writeRoles). Creates can be more
   * permissive than update/delete as long as createGuard enforces ownership.
   */
  createRoles?: string[];
  /** Per-request ownership/state validation before an insert. */
  createGuard?: (user: AuthUser, body: Record<string, unknown>) => Promise<void> | void;
  /** Row-level read rule overrides the default org scoping. */
  readScope?: (user: AuthUser) => Promise<string>;
  /** Row-level write rule: return SQL predicate fragment + params. */
  writeScope?: (user: AuthUser, id: string) => Promise<{ where: string; params: unknown[] }>;
  /** Hook before every insert/update (e.g. single-default enforcement). */
  beforeWrite?: (values: Record<string, unknown>, id: string | null) => Promise<void>;
  /**
   * Best-effort hook after a successful CREATE (e.g. announcement fan-out).
   * A failure is logged and never fails the insert — the row is already stored.
   */
  afterCreate?: (user: AuthUser, row: Record<string, unknown>) => Promise<void> | void;
  /** Row-level PATCH scoping (non-privileged callers). */
  patchScope?: (user: AuthUser, id: string, values: Record<string, unknown>) => Promise<{ where: string; params: unknown[]; allowedFields?: string[] }>;
  /** JSONB columns — JS arrays/objects must be stringified before pg sees them. */
  jsonbFields?: string[];
  /** Required columns for POST. */
  requiredFields?: string[];
  /** FK columns -> referenced table ({ leader_id: 'profiles' }); existence is
   *  validated up front so a bad id is a clean 400 instead of a raw 23503. */
  fkFields?: Record<string, string>;
  /** Per-resource field validation shared by CREATE and PATCH. May mutate the
   *  body (e.g. trim text) and throw HttpError (400/403/404/409). */
  validateBody?: (
    user: AuthUser,
    body: Record<string, unknown>,
    mode: 'create' | 'update',
    id: string | null,
  ) => Promise<void> | void;
  orderBy?: string;
}

const MANAGER_PLUS = ['ADMIN', 'HR', 'MANAGER'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const APP_ROLES = ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE', 'TEAM_LEAD', 'MANAGEMENT'];
const REVIEW_STATUSES = ['DRAFT', 'SELF_REVIEW_SUBMITTED', 'MANAGER_REVIEWED', 'COMPLETED'];
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$/;
// The shift UI sends FULL day names ('Monday', …) while the seed default shift
// and some legacy rows store abbreviations ('MON', …). Both are canonical to
// different clients, so accept either and preserve whatever format was sent.
const DAY_TOKENS = new Set([
  'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN',
  'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY',
]);

/** True for a real calendar date in YYYY-MM-DD form. */
function isCalendarDate(value: string): boolean {
  if (!DATE_ONLY_RE.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Reject a malformed / non-existent foreign key before PostgreSQL sees it.
 * The referenced table is a compile-time constant from the resource config, so
 * interpolating it is safe (never client input).
 */
async function assertForeignKey(field: string, table: string, value: unknown): Promise<void> {
  if (value === undefined || value === null || value === '') return;
  const id = String(value);
  if (!UUID_RE.test(id)) throw badRequest(field + ' must be a valid UUID');
  const { rows } = await query(`select 1 from ${table} where id = $1 limit 1`, [id]);
  if (!rows[0]) throw badRequest(field + ' references a record that does not exist');
}

async function validateResourceBody(
  def: ResourceDef,
  user: AuthUser,
  body: Record<string, unknown>,
  mode: 'create' | 'update',
  id: string | null,
): Promise<void> {
  for (const [field, table] of Object.entries(def.fkFields ?? {})) {
    const value = body[field];
    if (value === undefined) continue;
    // The UI sends '' for "no selection" (e.g. a team without a lead, a cycle
    // picker left blank). Normalise that to NULL so a nullable uuid FK column
    // does not reject the empty string with 22P02.
    if (value === null || value === '') {
      body[field] = null;
      continue;
    }
    await assertForeignKey(field, table, value);
  }
  // Required columns may not be blanked by a PATCH either.
  if (mode === 'update') {
    for (const field of def.requiredFields ?? []) {
      const value = body[field];
      if (value === undefined) continue;
      if (value === null || (typeof value === 'string' && value.trim() === '')) {
        throw badRequest(field + ' is required');
      }
    }
  }
  if (def.validateBody) await def.validateBody(user, body, mode, id);
}

function makeResourceRouter(def: ResourceDef): Router {
  const router = Router();
  router.use(requireAuth);

  const cols = def.readable ? def.readable.join(', ') : '*';

  // LIST
  router.get('/', asyncHandler(async (req, res) => {
    const orgId = await getOrgId();
    const params: unknown[] = [orgId];
    let sql = `select ${cols} from ${def.table} where organization_id = $1`;
    if (def.readScope) {
      // Add the row-level predicate; keep the organization scoping (it used to
      // be REPLACED, so an ADMIN's 'true' scope returned every organization's
      // rows and non-admin scopes were not org-bounded).
      sql += ` and (${await def.readScope(req.user!)})`;
    }
    // Optional simple equality filters: ?employee_id=...&status=...
    for (const [k, v] of Object.entries(req.query)) {
      if (def.writable.includes(k) || ['id'].includes(k)) {
        params.push(v);
        sql += ` and ${k} = $${params.length}`;
      }
    }
    sql += ` order by ${def.orderBy ?? 'created asc'}`;
    const { rows } = await query(sql, params);
    res.json({ data: rows });
  }));

  // CREATE
  router.post('/', requireRole(...(def.createRoles ?? def.writeRoles ?? ADMIN_OR_HR)), asyncHandler(async (req, res) => {
    const orgId = await getOrgId();
    if (def.createGuard) await def.createGuard(req.user!, req.body ?? {});
    for (const f of def.requiredFields ?? []) {
      const raw = req.body?.[f];
      if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
        throw badRequest(`${f} is required`);
      }
    }
    // Per-resource validation (types/lengths/FKs/status enums) BEFORE touching
    // PostgreSQL, so bad input is a clean 400 instead of a raw 23502/23503 500.
    await validateResourceBody(def, req.user!, req.body ?? {}, 'create', null);
    // Pass the real body: normalize hooks (e.g. the shift default rule) may
    // promote a value that must be inserted, unlike a throwaway copy.
    if (def.beforeWrite) await def.beforeWrite(req.body ?? {}, null);
    const values: Record<string, unknown> = { organization_id: orgId };
    for (const col of def.writable) {
      if (req.body?.[col] !== undefined) {
        const v = req.body[col];
        values[col] = def.jsonbFields?.includes(col) ? jsonbParam(v) : v;
      }
    }
    const keys = Object.keys(values);
    if (keys.length === 0) throw badRequest('Empty payload');
    const sql = `insert into ${def.table} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning ${cols}`;
    const { rows } = await query(sql, keys.map(k => values[k]));
    if (def.afterCreate && rows[0]) {
      try {
        await def.afterCreate(req.user!, rows[0] as Record<string, unknown>);
      } catch (err) {
        console.warn('[resources] afterCreate hook failed for ' + def.table + ':', err instanceof Error ? err.message : err);
      }
    }
    res.status(201).json({ data: rows[0] });
  }));

  // UPDATE
  router.patch('/:id', asyncHandler(async (req, res) => {
    const values: Record<string, unknown> = {};
    for (const col of def.writable) {
      if (req.body?.[col] !== undefined) {
        const v = req.body[col];
        values[col] = def.jsonbFields?.includes(col) ? jsonbParam(v) : v;
      }
    }
    // Per-resource validation (types/lengths/FKs/status transitions) runs for
    // EVERY caller, including privileged ones, so a role cannot bypass the
    // review stage machine by being an ADMIN and it cannot store junk statuses.
    await validateResourceBody(def, req.user!, values, 'update', req.params.id);
    const keys = Object.keys(values);
    if (keys.length === 0) throw badRequest('Empty payload');

    // PATCH access: scoped resources (e.g. reviews) enforce their own row
    // scoping below; everything else requires the write roles unconditionally.
    if (!def.patchScope) requireRolePromise(res, req, def.writeRoles ?? ADMIN_OR_HR);
    if (def.beforeWrite) await def.beforeWrite(values, req.params.id);

    const orgId = await getOrgId();
      if (def.patchScope && !(def.writeRoles ?? ADMIN_OR_HR).includes(req.user!.role)) {
      const scope = await def.patchScope(req.user!, req.params.id, values);
      const allowed = scope.allowedFields;
      if (allowed) {
        for (const k of Object.keys(values)) {
          if (!allowed.includes(k)) throw forbidden(`Field not allowed in this review stage: ${k}`);
        }
      }
      const scopeParams = scope.params as string[];
      const base = 3 + keys.length;
      const extra = scopeParams.map((_, i) => `$${base + i}`).join(', ');
      const sql = `update ${def.table} set ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')} where id = $1 and organization_id = $2 and (${scope.where.replace(/\$(\d+)/g, (_m, n) => `$${base + parseInt(n) - 1}`)}) returning ${cols}`;
      const { rows } = await query(sql, [req.params.id, orgId, ...keys.map(k => values[k]), ...scopeParams]);
      if (rows.length === 0) throw notFound('Record not found');
      return res.json({ data: rows[0] });
    }
    const sql = `update ${def.table} set ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')} where id = $1 and organization_id = $2 returning ${cols}`;
    const { rows } = await query(sql, [req.params.id, orgId, ...keys.map(k => values[k])]);
    if (rows.length === 0) throw notFound('Record not found');
    res.json({ data: rows[0] });
  }));

  // DELETE
  router.delete('/:id', requireRole(...(def.writeRoles ?? ADMIN_OR_HR)), asyncHandler(async (req, res) => {
    const orgId = await getOrgId();
    if (def.beforeWrite) await def.beforeWrite({ is_default: false }, req.params.id);
    const { rowCount } = await query(`delete from ${def.table} where id = $1 and organization_id = $2`, [req.params.id, orgId]);
    if (rowCount === 0) throw notFound('Record not found');
    res.json({ success: true });
  }));

  return router;
}

function requireRolePromise(_res: any, req: any, roles: string[]): void {
  if (!req.user || !roles.includes(req.user.role)) {
    throw forbidden(`Requires role: ${roles.join(' or ')}`);
  }
}

// ── concrete resources ──────────────────────────────────────────────────────

export const shiftsRouter = makeResourceRouter({
  table: 'shifts',
  requiredFields: ['name', 'start_time', 'end_time'],
  validateBody: (_user, body) => {
    if (body.name !== undefined) body.name = textField(body.name, 'name', { required: true, max: 120 });
    for (const field of ['start_time', 'end_time', 'earliest_check_in', 'auto_session_close_time']) {
      const value = body[field];
      if (value === undefined) continue;
      if (value === null || value === '') { body[field] = null; continue; }
      if (!TIME_RE.test(String(value))) throw badRequest(field + ' must be a time formatted HH:MM');
    }
    if (body.working_days !== undefined && body.working_days !== null) {
      // Accept the payload format the real client sends (full day names) AND
      // the abbreviation format used by the seed/legacy rows. Empty arrays are
      // allowed (the UI lets an admin uncheck every day); the payload format is
      // preserved so stored data is not silently rewritten.
      if (!Array.isArray(body.working_days)) {
        throw badRequest('working_days must be an array of day names');
      }
      for (const day of body.working_days) {
        if (!DAY_TOKENS.has(String(day).trim().toUpperCase())) {
          throw badRequest('working_days contains an invalid day: ' + String(day));
        }
      }
    }
    for (const field of ['late_grace_period', 'early_out_grace_period']) {
      const value = body[field];
      if (value === undefined || value === null) continue;
      const minutes = Number(value);
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
        throw badRequest(field + ' must be an integer between 0 and 1440');
      }
    }
    if (body.is_default !== undefined && typeof body.is_default !== 'boolean') {
      throw badRequest('is_default must be a boolean');
    }
  },
  beforeWrite: async (values, id) => {
    // Creating the very first shift on a fresh organization: there is no
    // default yet, so the first shift *becomes* the default. Previously the
    // "at least one default" invariant rejected the first UI-created shift
    // when the admin left "Set as Default Shift" unchecked.
    if (id === null && values.is_default !== true) {
      const { rows } = await query('select count(*)::int as count from shifts');
      if (rows[0].count === 0) values.is_default = true;
    }
    if (values.is_default === true) {
      await query("update shifts set is_default = false where is_default = true and id <> $1::uuid", [id ?? '00000000-0000-0000-0000-000000000000']);
    }
    // Invariant: while shifts exist, one of them must stay the default.
    if (values.is_default === false) {
      const { rows } = await query(
        'select count(*)::int as total, count(*) filter (where is_default = true)::int as defaults from shifts where id <> $1::uuid',
        [id ?? '00000000-0000-0000-0000-000000000000']
      );
      if (rows[0].total > 0 && rows[0].defaults === 0) {
        throw badRequest('At least one default shift is required — set another shift as default first');
      }
    }
  },
  writable: ['name', 'start_time', 'end_time', 'late_grace_period', 'early_out_grace_period',
             'earliest_check_in', 'auto_session_close_time', 'working_days', 'is_default'],
  orderBy: 'created asc',
});

export const teamsRouter = makeResourceRouter({
  table: 'teams',
  requiredFields: ['name'],
  fkFields: { leader_id: 'profiles' },
  validateBody: (_user, body) => {
    if (body.name !== undefined) body.name = textField(body.name, 'name', { required: true, max: 120 });
    if (body.department !== undefined) body.department = textField(body.department, 'department', { max: 120 });
  },
  writable: ['name', 'department', 'leader_id'],
  orderBy: 'created asc',
});

export const announcementsRouter = makeResourceRouter({
  table: 'announcements',
  requiredFields: ['title', 'content'],
  // items is jsonb: a JS array must be JSON.stringify-ed before pg sees it
  // (otherwise pg serialises it as a text[] literal → 22P02 invalid input).
  jsonbFields: ['items'],
  fkFields: { author_id: 'profiles' },
  // Read scoping: ADMIN/HR see every announcement; everyone else only sees
  // announcements that (a) target their role (or have no target list) and
  // (b) have not expired. Previously the endpoint leaked manager-targeted and
  // expired announcements to employees.
  readScope: async (user) => {
    if (ADMIN_OR_HR.includes(user.role)) return 'true';
    const role = String(user.role).replace(/'/g, "''");
    return "(coalesce(cardinality(target_roles), 0) = 0 or target_roles @> array['" + role + "']::text[])"
      + ' and (expires_at is null or expires_at > now())';
  },
  validateBody: (_user, body) => {
    if (body.title !== undefined) body.title = textField(body.title, 'title', { required: true, max: 200 });
    if (body.content !== undefined) body.content = textField(body.content, 'content', { required: true, max: 5000 });
    if (body.author_name !== undefined) body.author_name = textField(body.author_name, 'author_name', { max: 120 });
    if (body.priority !== undefined && body.priority !== null && !['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(String(body.priority))) {
      throw badRequest('priority must be one of: LOW, NORMAL, HIGH, URGENT');
    }
    if (body.target_roles !== undefined) {
      const roles = body.target_roles;
      if (roles === null || (Array.isArray(roles) && roles.length === 0)) {
        body.target_roles = null;
      } else if (!Array.isArray(roles)) {
        throw badRequest('target_roles must be an array of role names');
      } else {
        for (const role of roles) {
          if (!APP_ROLES.includes(String(role))) {
            throw badRequest('target_roles contains an invalid role: ' + String(role));
          }
        }
      }
    }
    if (body.expires_at !== undefined) {
      const value = body.expires_at;
      if (value === null || value === '') {
        body.expires_at = null;
      } else if (Number.isNaN(new Date(String(value)).getTime())) {
        throw badRequest('expires_at must be a valid date');
      }
    }
  },
  writable: ['author_id', 'author_name', 'title', 'content', 'items', 'priority', 'target_roles', 'expires_at'],
  orderBy: 'created desc',
  // Server-side notification fan-out: delivery must not depend on the author's
  // browser staying open (the client used to create these rows after the POST).
  afterCreate: async (_user, row) => {
    const orgId = await getOrgId();
    await notifyAnnouncement(orgId, {
      id: String(row.id),
      title: String(row.title ?? ''),
      content: String(row.content ?? ''),
      priority: row.priority ? String(row.priority) : null,
      target_roles: Array.isArray(row.target_roles) ? row.target_roles.map(String) : null,
      author_id: row.author_id ? String(row.author_id) : null,
    });
  },
});

export const reviewCyclesRouter = makeResourceRouter({
  table: 'review_cycles',
  // Cast DATE columns to text so clients get 'YYYY-MM-DD' instead of a
  // timezone-shifted timestamptz ISO string (which the mobile card rendered raw).
  readable: ['id', 'name', 'cycle_type', 'status',
             "to_char(start_date, 'YYYY-MM-DD') as start_date",
             "to_char(end_date, 'YYYY-MM-DD') as end_date",
             "to_char(review_start_date, 'YYYY-MM-DD') as review_start_date",
             "to_char(review_end_date, 'YYYY-MM-DD') as review_end_date",
             'is_active', 'created', 'updated'],
  writable: ['name', 'cycle_type', 'start_date', 'end_date', 'review_start_date', 'review_end_date', 'is_active', 'status'],
  requiredFields: ['name'],
  validateBody: (_user, body) => {
    if (body.name !== undefined) body.name = textField(body.name, 'name', { required: true, max: 120 });
    if (body.cycle_type !== undefined) body.cycle_type = textField(body.cycle_type, 'cycle_type', { max: 60 });
    for (const field of ['start_date', 'end_date', 'review_start_date', 'review_end_date']) {
      const value = body[field];
      if (value === undefined) continue;
      if (value === null || value === '') { body[field] = null; continue; }
      if (!isCalendarDate(String(value))) throw badRequest(field + ' must be a valid YYYY-MM-DD date');
    }
    if (body.is_active !== undefined && typeof body.is_active !== 'boolean') {
      throw badRequest('is_active must be a boolean');
    }
    if (body.status !== undefined && body.status !== null) {
      const status = String(body.status);
      if (status.length > 40) throw badRequest('status must be at most 40 characters');
    }
  },
  orderBy: 'created desc',
});

export const reviewsRouter = makeResourceRouter({
  table: 'performance_reviews',
  jsonbFields: ['self_ratings', 'manager_ratings', 'competency', 'active_competencies', 'leave_summary_json'],
  // Employees may START their own review while a cycle is open (previously the
  // UI's "Begin Self-Assessment" button hit a 403 because only ADMIN/HR could
  // create rows, so the flow silently failed unless HR pre-created a draft).
  createRoles: [...ADMIN_OR_HR, 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'],
  createGuard: async (user, body) => {
    if (ADMIN_OR_HR.includes(user.role)) return;
    const mine = [String(user.id), String(user.employeeId ?? '')].filter(Boolean);
    const target = String(body.employee_id ?? '');
    const isSelf = mine.includes(target);
    if (user.role === 'EMPLOYEE') {
      if (!isSelf) throw forbidden('You can only start your own review');
      const cycleId = String(body.cycle_id ?? '');
      if (!cycleId) throw badRequest('cycle_id is required to start a review');
      const orgId = await getOrgId();
      const { rows } = await query(
        "select id from review_cycles where id = $1::uuid and organization_id = $2 and status = 'OPEN' and is_active = true limit 1",
        [cycleId, orgId],
      );
      if (!rows[0]) throw badRequest('Reviews can only be started while the review cycle is open');
      body.status = 'DRAFT';
      // The client matches reviews by profile UUID (user.id); legacy GW codes
      // are still accepted by read/patch scoping but must not be the stored key.
      body.employee_id = user.id;
      body.employee_name = body.employee_name ?? user.name;
      if (!body.line_manager_id && user.lineManagerId) body.line_manager_id = user.lineManagerId;
      return;
    }
    // Managerial roles: their own review or a direct report's — never an
    // unrelated employee's.
    if (isSelf) { body.status = 'DRAFT'; return; }
    const orgId = await getOrgId();
    const { rows } = await query(
      'select id from profiles where organization_id = $1 and (employee_id = $2 or id::text = $2) and line_manager_id = $3 limit 1',
      [orgId, target, user.id],
    );
    if (!rows[0]) throw forbidden('You can only start reviews for your direct reports');
    body.status = 'DRAFT';
  },
  // Reviews are keyed by profile UUID in the frontend AND legacy GW codes in
  // the DB — scoping must accept both identities.
  readScope: async (user) => {
    if (ADMIN_OR_HR.includes(user.role)) return 'true';
    const eid = String(user.employeeId ?? '').replace(/'/g, "''");
    const uid = String(user.id).replace(/'/g, "''");
    if (['MANAGER', 'TEAM_LEAD', 'MANAGEMENT'].includes(user.role)) {
      return `(employee_id in ('${eid}', '${uid}') or line_manager_id in ('${eid}', '${uid}')
        or employee_id in (select employee_id from profiles where line_manager_id in (select id from profiles where employee_id in ('${eid}', '${uid}'))))`;
    }
    return `employee_id in ('${eid}', '${uid}')`;
  },
  patchScope: async (user, id) => {
    const { rows } = await query('select employee_id, line_manager_id, status from performance_reviews where id = $1 limit 1', [id]);
    const rec = rows[0];
    if (!rec) throw notFound('Review not found');
    const mine = [String(user.employeeId ?? ''), String(user.id)];
    const isSelf = mine.includes(String(rec.employee_id));
    const isManager = mine.includes(String(rec.line_manager_id));
    if (isSelf && rec.status === 'DRAFT') {
      return { where: `employee_id in ('${String(rec.employee_id).replace(/'/g, "''")}') and status = 'DRAFT'`, params: [],
        allowedFields: ['self_ratings', 'submitted_at', 'status', 'comment'] };
    }
    if (isManager && rec.status === 'SELF_REVIEW_SUBMITTED') {
      return { where: `line_manager_id in ('${String(rec.line_manager_id).replace(/'/g, "''")}') and status = 'SELF_REVIEW_SUBMITTED'`, params: [],
        allowedFields: ['manager_ratings', 'manager_reviewed_at', 'status', 'comment'] };
    }
    throw notFound('Review not found');
  },
  // Review stage machine. Non-privileged callers may only make the ONE
  // transition their stage owns: EMPLOYEE DRAFT -> SELF_REVIEW_SUBMITTED,
  // line manager SELF_REVIEW_SUBMITTED -> MANAGER_REVIEWED. ADMIN/HR finalize.
  // Previously an employee could PATCH {"status":"APPROVED"} and self-approve.
  fkFields: { cycle_id: 'review_cycles' },
  validateBody: async (user, body, mode, id) => {
    if (body.status !== undefined) {
      const next = String(body.status);
      if (!ADMIN_OR_HR.includes(user.role)) {
        // Authorized transitions are the ONLY thing a non-privileged caller may
        // write. Do this check BEFORE enum validation so an unauthorized
        // self-approval (e.g. status APPROVED) is a 403 authorization failure,
        // not a 400 syntax complaint — and never reaches the UPDATE.
        if (mode === 'create') {
          // createGuard already pinned non-admin creations to DRAFT.
          if (next !== 'DRAFT') throw forbidden('Only ADMIN or HR can set a review status');
        } else {
          if (!id) throw forbidden('Only ADMIN or HR can set a review status');
          const rec = (await query(
            'select employee_id, line_manager_id, status from performance_reviews where id = $1 limit 1',
            [id],
          )).rows[0];
          if (!rec) throw notFound('Review not found');
          const mine = [String(user.employeeId ?? ''), String(user.id)].filter(Boolean);
          const isSelf = mine.includes(String(rec.employee_id));
          if (isSelf) {
            if (rec.status !== 'DRAFT' || next !== 'SELF_REVIEW_SUBMITTED') {
              throw forbidden('You may only submit your own self-assessment while the review is a draft');
            }
            return;
          }
          if (['MANAGER', 'TEAM_LEAD', 'MANAGEMENT'].includes(user.role)) {
            const isManager = mine.includes(String(rec.line_manager_id));
            if (!isManager || rec.status !== 'SELF_REVIEW_SUBMITTED' || next !== 'MANAGER_REVIEWED') {
              throw forbidden('Managers may only submit a manager review after the self-assessment is submitted');
            }
            return;
          }
          throw forbidden('You are not allowed to change this review status');
        }
      } else if (!REVIEW_STATUSES.includes(next)) {
        throw badRequest('status must be one of: ' + REVIEW_STATUSES.join(', '));
      }
    }
    if (body.employee_name !== undefined) body.employee_name = textField(body.employee_name, 'employee_name', { max: 120 });
    if (body.manager_name !== undefined) body.manager_name = textField(body.manager_name, 'manager_name', { max: 120 });
    if (body.comment !== undefined) body.comment = textField(body.comment, 'comment', { max: 2000 });
    if (body.hr_final_remarks !== undefined) body.hr_final_remarks = textField(body.hr_final_remarks, 'hr_final_remarks', { max: 2000 });
  },
  writable: ['cycle_id', 'employee_id', 'employee_name', 'line_manager_id', 'manager_name', 'status',
             'submitted_at', 'completed_at', 'finalized_by', 'self_ratings', 'manager_ratings',
             'manager_reviewed_at', 'hr_overall_rating', 'hr_final_remarks', 'rating',
             'competency', 'active_competencies', 'comment', 'present_days', 'absent_days',
             'late_days', 'early_out_days', 'attendance_percentage', 'annual_leave_taken',
             'casual_leave_taken', 'sick_leave_taken', 'leave_summary_json'],
  orderBy: 'created desc',
});

// The audit API lives in ./audit.routes.ts (mounted at /api/audit): a unified
// feed over every <table>_audit mirror plus the central semantic events. It is
// read-only by construction — only GET handlers exist there.
