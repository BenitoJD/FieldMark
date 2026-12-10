import { Router } from 'express';
import { query, getOrgId } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR } from '../auth';
import {
  asyncHandler, badRequest, forbidden, jsonbField, notFound, parseIntegerQuery, textField,
} from '../util';
import {
  NOTIFICATION_LIST_COLUMNS,
  attachNotificationStream,
  createNotificationBatch,
  getNotificationStats,
  getOrgNotificationConfig,
  getUserPreferences,
  getVisibleCounts,
  getVisibleUnreadCount,
  publishCleared,
  publishRemoved,
  publishUnreadCount,
  publishUnreadForUser,
  saveUserPreferences,
} from '../notifications';
import {
  decodeCursor,
  encodeCursorTimestamp,
  escapeLikePattern,
  isNotificationType,
  isUuid,
  validateActionUrl,
  validatePreferences,
  validatePriority,
  validateSearchQuery,
  validateType,
  type ValidationResult,
} from '../notificationRules';

const router = Router();
router.use(requireAuth);

/** Unwrap a rules result, converting a validation failure into a clean 400. */
function requireOk<T>(result: ValidationResult<T>): T {
  if (!result.ok) throw badRequest(result.error);
  return result.value;
}

const TRUTHY = new Set(['1', 'true', 'yes']);
const isTruthy = (value: unknown): boolean => typeof value === 'string' && TRUTHY.has(value);

/** Shared scalar validation for admin single/bulk create. */
function notificationFields(body: Record<string, unknown>) {
  const title = textField(body.title, 'title', { required: true, max: 200 })!;
  const type = requireOk(validateType(body.type));
  const message = textField(body.message, 'message', { max: 4000 });
  const priority = requireOk(validatePriority(body.priority));
  const actionUrl = requireOk(validateActionUrl(body.action_url));
  const referenceId = textField(body.reference_id, 'reference_id', { max: 200 });
  const referenceType = textField(body.reference_type, 'reference_type', { max: 100 });
  const metadataRaw = jsonbField(body.metadata, 'metadata', 'object');
  const metadata = metadataRaw ? JSON.parse(metadataRaw) as Record<string, unknown> : null;
  return { title, type, message, priority, actionUrl, referenceId, referenceType, metadata };
}

// ── reads ───────────────────────────────────────────────────────────────────
/**
 * GET /api/notifications
 * Default: the caller's inbox (muted types hidden).
 * ?all=1 (ADMIN/HR): organization-wide admin log with recipient identity.
 * Filters: limit, cursor, type, unread=1, q, include_muted=1, recipientId.
 */
router.get('/', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const all = isTruthy(req.query.all);
  if (all && !ADMIN_OR_HR.includes(user.role)) throw forbidden('Requires ADMIN or HR');

  const limit = parseIntegerQuery(req.query.limit, 'limit', 20, 1, 100);
  const typeFilter = req.query.type === undefined || req.query.type === ''
    ? null
    : requireOk(validateType(req.query.type));
  const search = requireOk(validateSearchQuery(req.query.q));
  const unreadOnly = isTruthy(req.query.unread);
  const includeMuted = isTruthy(req.query.include_muted);
  let cursor: { createdAt: string; id: string } | null = null;
  if (req.query.cursor !== undefined && req.query.cursor !== '') {
    cursor = decodeCursor(req.query.cursor);
    if (!cursor) throw badRequest('Invalid cursor');
  }

  // Build the WHERE clause once; the count query reuses it without the cursor.
  const params: unknown[] = [orgId];
  const parts: string[] = ['n.organization_id = $1'];

  if (all) {
    if (req.query.recipientId !== undefined && req.query.recipientId !== '') {
      if (!isUuid(req.query.recipientId)) throw badRequest('recipientId must be a valid id');
      params.push(req.query.recipientId);
      parts.push('n.user_id = $' + params.length);
    }
  } else {
    params.push(user.id);
    parts.push('n.user_id = $' + params.length);
    if (!includeMuted) {
      const prefs = await getUserPreferences(orgId, user.id);
      if (prefs.mutedTypes.length > 0) {
        params.push(prefs.mutedTypes);
        parts.push('not (n.type = any($' + params.length + '::text[]))');
      }
    }
  }
  if (unreadOnly) parts.push('n.is_read = false');
  if (typeFilter) {
    params.push(typeFilter);
    parts.push('n.type = $' + params.length);
  }
  if (search) {
    params.push('%' + escapeLikePattern(search) + '%');
    parts.push(`(n.title ilike $${params.length} or coalesce(n.message, '') ilike $${params.length})`);
  }

  const baseWhere = parts.join(' and ');
  const baseParams = [...params];
  const countParams = [...params];
  const cursorIndex = params.length;
  if (cursor) {
    params.push(cursor.createdAt, cursor.id);
    parts.push(`(n.created, n.id) < ($${cursorIndex + 1}::timestamptz, $${cursorIndex + 2}::uuid)`);
  }
  params.push(limit + 1);

  // created_cursor keeps PostgreSQL's microsecond precision for pagination;
  // a JS Date would round to milliseconds and skip burst-created rows.
  const createdCursorExpr = "to_char(n.created at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') as created_cursor";
  const selectColumns = all
    ? NOTIFICATION_LIST_COLUMNS + ', p.name as recipient_name, p.email as recipient_email, p.role as recipient_role, ' + createdCursorExpr
    : NOTIFICATION_LIST_COLUMNS + ', ' + createdCursorExpr;
  const join = all ? ' left join profiles p on p.id = n.user_id' : '';
  const { rows } = await query(
    `select ${selectColumns} from notifications n${join}
      where ${parts.join(' and ')}
      order by n.created desc, n.id desc
      limit $${params.length}`,
    params,
  );
  const { rows: countRows } = await query<{ count: number }>(
    `select count(*)::int as count from notifications n where ${baseWhere}`,
    countParams,
  );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1] as Record<string, unknown> | undefined;
  const nextCursor = hasMore && last
    ? encodeCursorTimestamp(String(last.created_cursor), String(last.id))
    : null;
  const unreadCount = await getVisibleUnreadCount(orgId, user.id);
  // The cursor helper column is internal; never leak it to API consumers.
  const data = pageRows.map((row) => {
    const copy = { ...(row as Record<string, unknown>) };
    delete copy.created_cursor;
    return copy;
  });

  res.json({
    data,
    page: { nextCursor, hasMore, limit },
    unreadCount,
    total: countRows[0]?.count ?? 0,
  });
}));

/** GET /api/notifications/unread-count — visible (unmuted) unread only. */
router.get('/unread-count', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const count = await getVisibleUnreadCount(orgId, req.user!.id);
  const counts = await getVisibleCounts(orgId, req.user!.id);
  res.json({ count, byType: counts.unreadByType });
}));

/** GET /api/notifications/counts — tab/filter counters for the notification center. */
router.get('/counts', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const counts = await getVisibleCounts(orgId, req.user!.id);
  res.json(counts);
}));

/** GET /api/notifications/stats — organization-wide aggregates (ADMIN/HR). */
router.get('/stats', requireRole(...ADMIN_OR_HR), asyncHandler(async (_req, res) => {
  const orgId = await getOrgId();
  res.json(await getNotificationStats(orgId));
}));

/** GET /api/notifications/preferences — the caller's prefs + org defaults. */
router.get('/preferences', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const prefs = await getUserPreferences(orgId, req.user!.id);
  const org = await getOrgNotificationConfig(orgId);
  res.json({
    prefs,
    org: { quietHours: org.quietHours, enabledTypes: org.enabledTypes },
  });
}));

/** PUT /api/notifications/preferences — strict full-object update. */
router.put('/preferences', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const { prefs, errors } = validatePreferences(req.body ?? {}, { strict: true });
  if (errors.length > 0) throw badRequest(errors[0]);
  const saved = await saveUserPreferences(orgId, req.user!.id, prefs);
  const org = await getOrgNotificationConfig(orgId);
  res.json({ prefs: saved, org: { quietHours: org.quietHours, enabledTypes: org.enabledTypes } });
}));

/**
 * GET /api/notifications/stream — authenticated server-sent events.
 * The client opens this with fetch() so the Authorization header is sent;
 * EventSource (which cannot send headers) is deliberately not used.
 */
router.get('/stream', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const userId = req.user!.id;
  attachNotificationStream(userId, res);
  const unreadCount = await getVisibleUnreadCount(orgId, userId);
  res.write('event: ready\ndata: ' + JSON.stringify({ unreadCount }) + '\n\n');
}));

// ── writes ──────────────────────────────────────────────────────────────────
/** POST /api/notifications — single explicit admin notification. */
router.post('/', requireRole(...ADMIN_OR_HR), asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const body = (req.body ?? {}) as Record<string, unknown>;
  const userId = textField(body.user_id, 'user_id', { required: true, max: 64 })!;
  if (!isUuid(userId)) throw badRequest('user_id must be a valid id');
  const fields = notificationFields(body);

  const target = await query<{ id: string }>(
    'select id from profiles where id = $1 and organization_id = $2 limit 1',
    [userId, orgId],
  );
  if (target.rows.length === 0) throw badRequest('Target user not found');

  const result = await createNotificationBatch({
    orgId,
    userIds: [userId],
    ...fields,
    respectOrgConfig: false,
  });
  res.status(201).json({ data: result.rows[0] ?? null, delivered: result.rows.length });
}));

/** POST /api/notifications/bulk — same payload addressed to many users. */
router.post('/bulk', requireRole(...ADMIN_OR_HR), asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawUserIds = body.userIds;
  if (!Array.isArray(rawUserIds) || rawUserIds.length === 0) throw badRequest('userIds array is required');
  if (rawUserIds.length > 500) throw badRequest('userIds is limited to 500 recipients per request');
  const userIds: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawUserIds) {
    if (!isUuid(raw)) throw badRequest('userIds must contain valid ids');
    if (!seen.has(raw)) { seen.add(raw); userIds.push(raw); }
  }
  const fields = notificationFields(body);

  const existing = await query<{ id: string }>(
    'select id from profiles where id = any($1::uuid[]) and organization_id = $2',
    [userIds, orgId],
  );
  const found = new Set(existing.rows.map((row) => row.id));
  const missing = userIds.filter((id) => !found.has(id));
  if (missing.length > 0) throw badRequest('Unknown recipient(s): ' + missing.slice(0, 10).join(', '));

  const result = await createNotificationBatch({
    orgId,
    userIds,
    ...fields,
    respectOrgConfig: false,
  });
  res.status(201).json({ data: result.rows, delivered: result.rows.length });
}));

/** PATCH /api/notifications/:id — mark read/unread (owner or ADMIN/HR). */
router.patch('/:id', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  if (!isUuid(req.params.id)) throw badRequest('Invalid notification id');
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (typeof body.is_read !== 'boolean') throw badRequest('is_read must be a boolean');
  const isRead = body.is_read;
  const privileged = ADMIN_OR_HR.includes(user.role);

  const params: unknown[] = [req.params.id, orgId, isRead];
  let ownClause = '';
  if (!privileged) {
    params.push(user.id);
    ownClause = ' and n.user_id = $4';
  }
  const { rows } = await query(
    `update notifications n
        set is_read = $3, read_at = case when $3 then now() else null end
      where n.id = $1 and n.organization_id = $2${ownClause}
      returning ${NOTIFICATION_LIST_COLUMNS}`,
    params,
  );
  if (rows.length === 0) throw notFound('Notification not found');
  const row = rows[0] as Record<string, unknown>;
  const targetUserId = String(row.user_id);
  const unreadCount = await publishUnreadForUser(orgId, targetUserId);
  res.json({ data: row, unreadCount: targetUserId === user.id ? unreadCount : await getVisibleUnreadCount(orgId, user.id) });
}));

/** POST /api/notifications/read-all — mark all of the caller's rows read. */
router.post('/read-all', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const { rowCount } = await query(
    `update notifications set is_read = true, read_at = now()
      where organization_id = $1 and user_id = $2 and is_read = false`,
    [orgId, req.user!.id],
  );
  publishUnreadCount(req.user!.id, 0);
  res.json({ success: true, updated: rowCount ?? 0, unreadCount: 0 });
}));

/** DELETE /api/notifications/:id — owner or ADMIN/HR. */
router.delete('/:id', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  if (!isUuid(req.params.id)) throw badRequest('Invalid notification id');
  const privileged = ADMIN_OR_HR.includes(user.role);
  const params: unknown[] = [req.params.id, orgId];
  let ownClause = '';
  if (!privileged) {
    params.push(user.id);
    ownClause = ' and user_id = $3';
  }
  const { rows } = await query<{ user_id: string }>(
    `delete from notifications where id = $1 and organization_id = $2${ownClause} returning user_id`,
    params,
  );
  if (rows.length === 0) throw notFound('Notification not found');
  const targetUserId = rows[0].user_id;
  if (targetUserId) {
    publishRemoved(targetUserId, String(req.params.id));
    await publishUnreadForUser(orgId, targetUserId);
  }
  res.json({ success: true });
}));

/**
 * DELETE /api/notifications?scope=mine|all
 * Default (and scope=mine): only the caller's rows.
 * scope=all: ADMIN/HR, whole organization (legacy ?all=1 still maps here).
 * The old default was org-wide for admins — a footgun that could wipe every
 * user's inbox without an explicit scope.
 */
router.delete('/', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const scopeRaw = String(req.query.scope ?? '').toLowerCase();
  const legacyAll = isTruthy(req.query.all);
  const legacyMine = isTruthy(req.query.mine);
  const wantsAll = scopeRaw === 'all' || (legacyAll && !legacyMine);
  if (scopeRaw && !['all', 'mine'].includes(scopeRaw)) throw badRequest('scope must be "mine" or "all"');

  if (wantsAll) {
    if (!ADMIN_OR_HR.includes(user.role)) throw forbidden('Requires ADMIN or HR');
    // Tell every affected online user before their rows disappear so open tabs
    // clear immediately instead of showing phantom rows until the next refresh.
    const { rows: affected } = await query<{ user_id: string }>(
      'select distinct user_id from notifications where organization_id = $1 and user_id is not null',
      [orgId],
    );
    const { rowCount } = await query('delete from notifications where organization_id = $1', [orgId]);
    for (const row of affected) {
      publishCleared(row.user_id, 'organization');
      publishUnreadCount(row.user_id, 0);
    }
    return res.json({ success: true, deleted: rowCount ?? 0, scope: 'organization' });
  }

  const { rowCount } = await query(
    'delete from notifications where organization_id = $1 and user_id = $2',
    [orgId, user.id],
  );
  publishCleared(user.id, 'mine');
  publishUnreadCount(user.id, 0);
  res.json({ success: true, deleted: rowCount ?? 0, scope: 'mine' });
}));

export default router;
