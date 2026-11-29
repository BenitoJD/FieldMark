import { Router } from 'express';
import { query, getOrgId } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR, AuthUser } from '../auth';
import { asyncHandler, badRequest, notFound, forbidden } from '../util';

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
  /** Row-level read rule overrides the default org scoping. */
  readScope?: (user: AuthUser) => Promise<string>;
  /** Row-level write rule: return SQL predicate fragment + params. */
  writeScope?: (user: AuthUser, id: string) => Promise<{ where: string; params: unknown[] }>;
  /** Hook before every insert/update (e.g. single-default enforcement). */
  beforeWrite?: (values: Record<string, unknown>, id: string | null) => Promise<void>;
  /** Row-level PATCH scoping (non-privileged callers). */
  patchScope?: (user: AuthUser, id: string, values: Record<string, unknown>) => Promise<{ where: string; params: unknown[]; allowedFields?: string[] }>;
  /** JSONB columns — JS arrays must be stringified before pg sees them. */
  jsonbFields?: string[];
  /** Required columns for POST. */
  requiredFields?: string[];
  orderBy?: string;
}

const MANAGER_PLUS = ['ADMIN', 'HR', 'MANAGER'];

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
      sql = `select ${cols} from ${def.table} where (${await def.readScope(req.user!)})`;
      params.length = 0;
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
  router.post('/', requireRole(...(def.writeRoles ?? ADMIN_OR_HR)), asyncHandler(async (req, res) => {
    const orgId = await getOrgId();
    for (const f of def.requiredFields ?? []) {
      if (req.body?.[f] === undefined || req.body?.[f] === null || req.body?.[f] === '') {
        throw badRequest(`${f} is required`);
      }
    }
    if (def.beforeWrite) await def.beforeWrite({ ...req.body }, null);
    const values: Record<string, unknown> = { organization_id: orgId };
    for (const col of def.writable) {
      if (req.body?.[col] !== undefined) {
        const v = req.body[col];
        values[col] = Array.isArray(v) && def.jsonbFields?.includes(col) ? JSON.stringify(v) : v;
      }
    }
    const keys = Object.keys(values);
    if (keys.length === 0) throw badRequest('Empty payload');
    const sql = `insert into ${def.table} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning ${cols}`;
    const { rows } = await query(sql, keys.map(k => values[k]));
    res.status(201).json({ data: rows[0] });
  }));

  // UPDATE
  router.patch('/:id', asyncHandler(async (req, res) => {
    const _scopePatch = def.patchScope;
    const values: Record<string, unknown> = {};
    for (const col of def.writable) {
      if (req.body?.[col] !== undefined) {
        const v = req.body[col];
        values[col] = Array.isArray(v) && def.jsonbFields?.includes(col) ? JSON.stringify(v) : v;
      }
    }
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
  beforeWrite: async (values, id) => {
    if (values.is_default === true) {
      await query("update shifts set is_default = false where is_default = true and id <> $1::uuid", [id ?? '00000000-0000-0000-0000-000000000000']);
    }
    // Invariant: the organization always keeps one default shift.
    if (values.is_default === false) {
      const { rows } = await query(
        'select count(*)::int as count from shifts where is_default = true and id <> $1::uuid',
        [id ?? '00000000-0000-0000-0000-000000000000']
      );
      if (rows[0].count === 0) throw badRequest('At least one default shift is required');
    }
  },
  writable: ['name', 'start_time', 'end_time', 'late_grace_period', 'early_out_grace_period',
             'earliest_check_in', 'auto_session_close_time', 'working_days', 'is_default'],
  orderBy: 'created asc',
});

export const teamsRouter = makeResourceRouter({
  table: 'teams',
  writable: ['name', 'department', 'leader_id'],
  orderBy: 'created asc',
});

export const announcementsRouter = makeResourceRouter({
  table: 'announcements',
  writable: ['author_id', 'author_name', 'title', 'content', 'items', 'priority', 'target_roles', 'expires_at'],
  orderBy: 'created desc',
});

export const reviewCyclesRouter = makeResourceRouter({
  table: 'review_cycles',
  writable: ['name', 'cycle_type', 'start_date', 'end_date', 'review_start_date', 'review_end_date', 'is_active', 'status'],
  requiredFields: ['name'],
  orderBy: 'created desc',
});

export const reviewsRouter = makeResourceRouter({
  table: 'performance_reviews',
  jsonbFields: ['self_ratings', 'manager_ratings', 'competency', 'active_competencies', 'leave_summary_json'],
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
  writable: ['cycle_id', 'employee_id', 'employee_name', 'line_manager_id', 'manager_name', 'status',
             'submitted_at', 'completed_at', 'finalized_by', 'self_ratings', 'manager_ratings',
             'manager_reviewed_at', 'hr_overall_rating', 'hr_final_remarks', 'rating',
             'competency', 'active_competencies', 'comment', 'present_days', 'absent_days',
             'late_days', 'early_out_days', 'attendance_percentage', 'annual_leave_taken',
             'casual_leave_taken', 'sick_leave_taken', 'leave_summary_json'],
  orderBy: 'created desc',
});

export const auditRouter = Router();
auditRouter.use(requireAuth, requireRole(...ADMIN_OR_HR));
auditRouter.get('/', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const limit = Math.min(parseInt(String(req.query.limit ?? '200'), 10) || 200, 1000);
  const { rows } = await query(
    `select * from audit_logs where organization_id = $1 order by occurred_at desc limit $2`,
    [orgId, limit],
  );
  res.json({ data: rows });
}));
