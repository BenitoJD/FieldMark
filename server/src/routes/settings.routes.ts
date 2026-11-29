import { Router } from 'express';
import { query, getOrgId } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR } from '../auth';
import { asyncHandler, badRequest, notFound, forbidden } from '../util';

const router = Router();
router.use(requireAuth);

/**
 * Org-level settings key-value store. Values are JSON strings (the frontend
 * stores objects exactly like it did via PostgREST upserts).
 *
 * GET  /api/settings/:key          — read one (any authenticated user)
 * GET  /api/settings               — read all keys
 * PUT  /api/settings/:key          — upsert one (ADMIN/HR)
 * DELETE /api/settings/:key        — remove one (ADMIN/HR)
 */
router.get('/:key', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  if (req.params.key.startsWith('user_notif_prefs_') &&
      req.params.key !== `user_notif_prefs_${req.user!.id}` && !ADMIN_OR_HR.includes(req.user!.role)) {
    throw forbidden('Not your preferences');
  }
  const { rows } = await query(
    'select key, value, updated from settings where organization_id = $1 and key = $2 limit 1',
    [orgId, req.params.key],
  );
  if (rows.length === 0) return res.json({ key: req.params.key, value: null, updated: null });
  res.json({ key: rows[0].key, value: rows[0].value, updated: rows[0].updated });
}));

router.get('/', asyncHandler(async (_req, res) => {
  const orgId = await getOrgId();
  const { rows } = await query(
    'select key, value, updated from settings where organization_id = $1 order by key',
    [orgId],
  );
  res.json({ data: rows });
}));

router.put('/:key', requireRole(...ADMIN_OR_HR), asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  if (typeof req.body?.value === 'undefined') throw badRequest('value is required');
  const valueStr = typeof req.body.value === 'string' ? req.body.value : JSON.stringify(req.body.value);
  // The frontend JSON.parses stored values — reject anything unparseable so a
  // typo'd save can't silently reset the whole app config to defaults.
  try { JSON.parse(valueStr); } catch { throw badRequest('value must be valid JSON'); }
  const { rows } = await query(
    `insert into settings (organization_id, key, value)
     values ($1, $2, $3)
     on conflict (organization_id, key) do update set value = excluded.value
     returning key, value, updated`,
    [orgId, req.params.key, valueStr],
  );
  res.json({ key: rows[0].key, value: rows[0].value, updated: rows[0].updated });
}));

router.delete('/:key', requireRole(...ADMIN_OR_HR), asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const { rowCount } = await query(
    'delete from settings where organization_id = $1 and key = $2',
    [orgId, req.params.key],
  );
  if (rowCount === 0) throw notFound('Setting not found');
  res.json({ success: true });
}));

/**
 * Per-user notification preferences (stored as settings rows namespaced by
 * user id). GET/PUT /api/user-prefs/notification — self-service.
 */
router.get('/user-prefs/notification', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const key = `user_notif_prefs_${req.user!.id}`;
  const { rows } = await query(
    'select value from settings where organization_id = $1 and key = $2 limit 1',
    [orgId, key],
  );
  res.json({ value: rows[0]?.value ? JSON.parse(rows[0].value) : { mutedTypes: [] } });
}));

router.put('/user-prefs/notification', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const key = `user_notif_prefs_${req.user!.id}`;
  await query(
    `insert into settings (organization_id, key, value)
     values ($1, $2, $3)
     on conflict (organization_id, key) do update set value = excluded.value`,
    [orgId, key, JSON.stringify(req.body ?? { mutedTypes: [] })],
  );
  res.json({ success: true });
}));

export default router;
