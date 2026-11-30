import { Router } from 'express';
import { query, getOrgId, pool } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR } from '../auth';
import { asyncHandler, badRequest, notFound, forbidden } from '../util';

const router = Router();
router.use(requireAuth);

const READABLE = `id, organization_id, user_id, type, title, message, is_read, priority,
                  reference_id, reference_type, action_url, metadata, items, created, updated`;

/**
 * GET /api/notifications — the caller's notifications.
 * ?all=1 (ADMIN/HR) — org-wide list for the admin console.
 * ?unread=1 — only unread (mine).
 */
router.get('/', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const params: unknown[] = [orgId];
  let where = 'n.organization_id = $1';

  if (req.query.all === '1') {
    if (!ADMIN_OR_HR.includes(user.role)) throw forbidden('Requires ADMIN or HR');
    // org-wide: no user_id filter
  } else {
    params.push(user.id);
    where += ` and n.user_id = $${params.length}`;
    if (req.query.unread === '1') where += ' and n.is_read = false';
  }
  if (req.query.type) {
    params.push(req.query.type);
    where += ` and n.type = $${params.length}`;
  }

  const parsedLimit = parseInt(String(req.query.limit ?? '100'), 10);
  const limit = Math.min(Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 100, 1000);
  params.push(limit);
  const { rows } = await query(
    `select ${READABLE} from notifications n where ${where} order by n.created desc limit $${params.length}`,
    params,
  );
  res.json({ data: rows });
}));

/**
 * GET /api/notifications/unread-count
 */
router.get('/unread-count', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const { rows } = await query(
    `select count(*)::int as count from notifications
     where organization_id = $1 and user_id = $2 and is_read = false`,
    [orgId, req.user!.id],
  );
  res.json({ count: rows[0].count });
}));

/** POST /api/notifications — create one (ADMIN/HR). */
router.post('/', requireRole(...ADMIN_OR_HR), asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const b = req.body ?? {};
  if (!b.user_id || !b.title || !b.type) throw badRequest('user_id, title and type are required');
  if (b.priority && !['LOW','NORMAL','HIGH','URGENT'].includes(b.priority)) throw badRequest('Invalid priority');
  const userExists = await query('select 1 from profiles where id = $1 limit 1', [b.user_id]);
  if (userExists.rows.length === 0) throw badRequest('Target user not found');
  const { rows } = await query(
    `insert into notifications (organization_id, user_id, type, title, message, priority,
                                reference_id, reference_type, action_url, metadata, items)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning ${READABLE}`,
    [orgId, b.user_id, b.type, b.title, b.message ?? null, b.priority ?? 'NORMAL',
     b.reference_id ?? null, b.reference_type ?? null, b.action_url ?? null,
     b.metadata ?? null, b.items ?? null],
  );
  res.status(201).json({ data: rows[0] });
}));

/** POST /api/notifications/bulk — create for many users at once (ADMIN/HR). */
router.post('/bulk', requireRole(...ADMIN_OR_HR), asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const { userIds, ...b } = req.body ?? {};
  if (!Array.isArray(userIds) || userIds.length === 0) throw badRequest('userIds array is required');
  if (!b.title || !b.type) throw badRequest('title and type are required');
  if (b.priority && !['LOW','NORMAL','HIGH','URGENT'].includes(b.priority)) throw badRequest('Invalid priority');
  // All-or-nothing: validate every recipient up front, insert atomically.
  const existing = await query(
    `select id from profiles where id = any($1::uuid[]) and organization_id = $2`,
    [userIds, orgId]
  );
  const found = new Set(existing.rows.map(r => r.id));
  const missing = userIds.filter((id: string) => !found.has(id));
  if (missing.length > 0) throw badRequest(`Unknown recipient(s): ${missing.join(', ')}`);

  const inserted: any[] = [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const userId of userIds) {
      const { rows } = await client.query(
        `insert into notifications (organization_id, user_id, type, title, message, priority,
                                    reference_id, reference_type, action_url, metadata, items)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning ${READABLE}`,
        [orgId, userId, b.type, b.title, b.message ?? null, b.priority ?? 'NORMAL',
         b.reference_id ?? null, b.reference_type ?? null, b.action_url ?? null,
         b.metadata ?? null, b.items ?? null],
      );
      inserted.push(rows[0]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  res.status(201).json({ data: inserted });
}));

/** PATCH /api/notifications/:id — mark read / edit (owner or ADMIN/HR). */
router.patch('/:id', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const b = req.body ?? {};
  const values: Record<string, unknown> = {};
  for (const col of ['is_read', 'title', 'message', 'priority']) {
    if (b[col] !== undefined) values[col] = b[col];
  }
  const keys = Object.keys(values);
  if (keys.length === 0) throw badRequest('Empty payload');
  const isPrivileged = ADMIN_OR_HR.includes(user.role);
  const valStart = 3 + (isPrivileged ? 0 : 1);
  const setSql = keys.map((k, i) => `${k} = $${valStart + i}`).join(', ');
  const own = isPrivileged ? '' : ' and n.user_id = $3';
  const { rows } = await query(
    `update notifications n set ${setSql} where n.id = $1 and n.organization_id = $2${own} returning ${READABLE}`,
    [req.params.id, orgId, ...(isPrivileged ? [] : [user.id]), ...keys.map(k => values[k])],
  );
  if (rows.length === 0) throw notFound('Notification not found');
  res.json({ data: rows[0] });
}));

/** POST /api/notifications/read-all — mark all mine read. */
router.post('/read-all', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  await query(
    'update notifications set is_read = true where organization_id = $1 and user_id = $2 and is_read = false',
    [orgId, req.user!.id],
  );
  res.json({ success: true });
}));

/** DELETE /api/notifications/:id — owner or ADMIN/HR. */
router.delete('/:id', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const own = ADMIN_OR_HR.includes(user.role) ? '' : ' and user_id = $3';
  const params: unknown[] = [req.params.id, orgId];
  if (!ADMIN_OR_HR.includes(user.role)) params.push(user.id);
  const { rowCount } = await query(
    `delete from notifications where id = $1 and organization_id = $2${own}`,
    params,
  );
  if (rowCount === 0) throw notFound('Notification not found');
  res.json({ success: true });
}));

/** DELETE /api/notifications — delete all mine (or org-wide for ADMIN/HR with ?all=1). */
router.delete('/', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  if (req.query.all === '1' && ADMIN_OR_HR.includes(user.role)) {
    const { rowCount } = await query('delete from notifications where organization_id = $1', [orgId]);
    return res.json({ success: true, deleted: rowCount });
  }
  const { rowCount } = await query(
    'delete from notifications where organization_id = $1 and user_id = $2',
    [orgId, user.id],
  );
  res.json({ success: true, deleted: rowCount });
}));

export default router;
