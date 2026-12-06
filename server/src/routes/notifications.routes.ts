import { Router } from 'express';
import { query, getOrgId, withTransaction } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR } from '../auth';
import { asyncHandler, badRequest, notFound, forbidden, jsonbField, textField } from '../util';

const router = Router();
router.use(requireAuth);

const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];

/**
 * Validate + serialise the documented jsonb fields. Without this the route
 * passed a JS array straight to node-postgres, which encodes it as a SQL array
 * literal and PostgreSQL rejected it with 22P02 (HTTP 400 with a confusing
 * "Invalid identifier or date format" message).
 */
function notificationJsonb(body: Record<string, any>) {
  return {
    items: jsonbField(body.items, 'items', 'array'),
    metadata: jsonbField(body.metadata, 'metadata', 'object'),
  };
}

/** Common scalar validation for create/bulk create. */
function notificationFields(body: Record<string, any>) {
  const title = textField(body.title, 'title', { required: true, max: 200 })!;
  const type = textField(body.type, 'type', { required: true, max: 50 })!;
  const message = textField(body.message, 'message', { max: 4000 });
  if (body.priority !== undefined && body.priority !== null && !PRIORITIES.includes(body.priority)) {
    throw badRequest('Invalid priority');
  }
  return {
    title,
    type,
    message,
    priority: body.priority ?? 'NORMAL',
    reference_id: textField(body.reference_id, 'reference_id', { max: 200 }),
    reference_type: textField(body.reference_type, 'reference_type', { max: 100 }),
    action_url: textField(body.action_url, 'action_url', { max: 1000 }),
  };
}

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
  const userId = textField(b.user_id, 'user_id', { required: true, max: 64 })!;
  const fields = notificationFields(b);
  const jsonb = notificationJsonb(b);
  const userExists = await query(
    'select 1 from profiles where id = $1 and organization_id = $2 limit 1',
    [userId, orgId],
  );
  if (userExists.rows.length === 0) throw badRequest('Target user not found');
  const { rows } = await query(
    `insert into notifications (organization_id, user_id, type, title, message, priority,
                                reference_id, reference_type, action_url, metadata, items)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning ${READABLE}`,
    [orgId, userId, fields.type, fields.title, fields.message, fields.priority,
     fields.reference_id, fields.reference_type, fields.action_url,
     jsonb.metadata, jsonb.items],
  );
  res.status(201).json({ data: rows[0] });
}));

/** POST /api/notifications/bulk — create for many users at once (ADMIN/HR). */
router.post('/bulk', requireRole(...ADMIN_OR_HR), asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const { userIds, ...b } = req.body ?? {};
  if (!Array.isArray(userIds) || userIds.length === 0) throw badRequest('userIds array is required');
  if (userIds.length > 500) throw badRequest('userIds is limited to 500 recipients per request');
  const fields = notificationFields(b);
  const jsonb = notificationJsonb(b);
  // All-or-nothing: validate every recipient up front, insert atomically.
  const existing = await query(
    `select id from profiles where id = any($1::uuid[]) and organization_id = $2`,
    [userIds, orgId]
  );
  const found = new Set(existing.rows.map(r => r.id));
  const missing = userIds.filter((id: string) => !found.has(id));
  if (missing.length > 0) throw badRequest(`Unknown recipient(s): ${missing.join(', ')}`);

  const inserted: any[] = [];
  // withTransaction() (not a raw pool client) so the statement runs with the
  // request's audit context: each notification INSERT is attributed to the
  // admin/HR user who sent the bulk message.
  await withTransaction(async (client) => {
    for (const userId of userIds) {
      const { rows } = await client.query(
        `insert into notifications (organization_id, user_id, type, title, message, priority,
                                    reference_id, reference_type, action_url, metadata, items)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning ${READABLE}`,
        [orgId, userId, fields.type, fields.title, fields.message, fields.priority,
         fields.reference_id, fields.reference_type, fields.action_url,
         jsonb.metadata, jsonb.items],
      );
      inserted.push(rows[0]);
    }
  });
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
  if (values.is_read !== undefined && typeof values.is_read !== 'boolean') {
    throw badRequest('is_read must be a boolean');
  }
  if (values.priority !== undefined && !PRIORITIES.includes(String(values.priority))) {
    throw badRequest('Invalid priority');
  }
  if (values.title !== undefined) {
    values.title = textField(values.title, 'title', { required: true, max: 200 });
  }
  if (values.message !== undefined) {
    values.message = textField(values.message, 'message', { max: 4000 });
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

/**
 * DELETE /api/notifications — clear notifications.
 *  - EMPLOYEE/MANAGER/…: always only their own rows (?all=1 is ignored).
 *  - ADMIN/HR: ORG-WIDE by default, because the admin console's "Delete All
 *    Notifications" dialog promises "the entire organization"
 *    (src/pages/AdminNotifications.tsx) while its service call sends no query
 *    parameter. ?all=1 is accepted explicitly too; ?mine=1 restores the
 *    caller-only behaviour for an admin who wants to clear just their inbox.
 */
router.delete('/', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const allRequested = req.query.all === '1' || req.query.all === 'true';
  const mineRequested = req.query.mine === '1' || req.query.mine === 'true';
  if (ADMIN_OR_HR.includes(user.role) && (allRequested || !mineRequested)) {
    const { rowCount } = await query('delete from notifications where organization_id = $1', [orgId]);
    return res.json({ success: true, deleted: rowCount, scope: 'organization' });
  }
  const { rowCount } = await query(
    'delete from notifications where organization_id = $1 and user_id = $2',
    [orgId, user.id],
  );
  res.json({ success: true, deleted: rowCount, scope: 'mine' });
}));

export default router;
