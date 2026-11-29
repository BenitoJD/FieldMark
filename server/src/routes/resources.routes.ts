import { Router } from 'express';
import { query, getOrgId } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR, AuthUser } from '../auth';
import { asyncHandler, badRequest, notFound } from '../util';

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
    const values: Record<string, unknown> = { organization_id: orgId };
    for (const col of def.writable) {
      if (req.body?.[col] !== undefined) values[col] = req.body[col];
    }
    const keys = Object.keys(values);
    if (keys.length === 0) throw badRequest('Empty payload');
    const sql = `insert into ${def.table} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning ${cols}`;
    const { rows } = await query(sql, keys.map(k => values[k]));
    res.status(201).json({ data: rows[0] });
  }));

  // UPDATE
  router.patch('/:id', asyncHandler(async (req, res) => {
    const values: Record<string, unknown> = {};
    for (const col of def.writable) {
      if (req.body?.[col] !== undefined) values[col] = req.body[col];
    }
    const keys = Object.keys(values);
    if (keys.length === 0) throw badRequest('Empty payload');

    if (def.writeRoles) requireRolePromise(res, req, def.writeRoles);

    const orgId = await getOrgId();
    const sets = keys.map((k, i) => `${k} = $${i + 3}`).join(', ');
    const sql = `update ${def.table} set ${sets} where id = $1 and organization_id = $2 returning ${cols}`;
    const { rows } = await query(sql, [req.params.id, orgId, ...keys.map(k => values[k])]);
    if (rows.length === 0) throw notFound('Record not found');
    res.json({ data: rows[0] });
  }));

  // DELETE
  router.delete('/:id', requireRole(...(def.writeRoles ?? ADMIN_OR_HR)), asyncHandler(async (req, res) => {
    const orgId = await getOrgId();
    const { rowCount } = await query(`delete from ${def.table} where id = $1 and organization_id = $2`, [req.params.id, orgId]);
    if (rowCount === 0) throw notFound('Record not found');
    res.json({ success: true });
  }));

  return router;
}

function requireRolePromise(res: any, req: any, roles: string[]) {
  if (!req.user || !roles.includes(req.user.role)) {
    res.status(403).json({ error: `Requires role: ${roles.join(' or ')}` });
    throw new Error('__role_rejected__');
  }
}

// ── concrete resources ──────────────────────────────────────────────────────

export const shiftsRouter = makeResourceRouter({
  table: 'shifts',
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
  writable: ['name', 'cycle_type', 'start_date', 'end_date', 'review_start_date', 'review_end_date', 'is_active'],
  orderBy: 'created desc',
});

export const reviewsRouter = makeResourceRouter({
  table: 'performance_reviews',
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
