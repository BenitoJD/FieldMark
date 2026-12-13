import { Router } from 'express';
import { query, getOrgId } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR } from '../auth';
import { asyncHandler, badRequest, notFound, forbidden } from '../util';
import { getUserPreferences, saveUserPreferences } from '../notifications';
import { validatePreferences } from '../notificationRules';

const router = Router();
router.use(requireAuth);

/**
 * Org-level settings key-value store. Values are JSON strings (the frontend
 * stores objects exactly like it did via PostgREST upserts).
 *
 * GET  /api/settings/:key          — read one (any user, but only the keys the
 *                                    employee UI needs; ADMIN/HR may read all)
 * GET  /api/settings               — read all keys (ADMIN/HR)
 * PUT  /api/settings/:key          — upsert one (ADMIN/HR)
 * DELETE /api/settings/:key        — remove one (ADMIN/HR)
 */

// Keys a plain authenticated user (EMPLOYEE/MANAGER/...) may read. These are
// the only settings the employee-facing UI consumes (leave forms, dashboards,
// directory filters, guides, onboarding checklist). Administrative
// configuration (review_config, notification_config, auto_absent_config,
// user_notif_prefs_*, …) stays restricted to ADMIN/HR.
const EMPLOYEE_READABLE_SETTINGS = new Set([
  'app_config',
  'leave_types',
  'leave_policy',
  'workflows',
  'holidays',
  'guide_help_links',
  'departments',
  'designations',
  'onboarding_status',
  // Non-sensitive org config required by the employee/manager Performance pages
  // (competencies + rating scale). Previously 403, which made the review forms
  // silently fall back to the default competency set and corrupt ratings.
  'review_config',
  // Temporary shift overrides: every employee's leave-day calculation and the
  // attendance page resolve their effective shift from this list, so a plain
  // employee must be able to read it (writing stays ADMIN/HR-only).
  'shift_overrides',
]);

router.get('/:key', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const key = req.params.key;
  const isPrivileged = ADMIN_OR_HR.includes(req.user!.role);
  if (!isPrivileged) {
    // Per-user notification preferences are namespaced by profile id: a user
    // may only read their own row.
    if (key.startsWith('user_notif_prefs_')) {
      if (key !== 'user_notif_prefs_' + req.user!.id) throw forbidden('Not your preferences');
    } else if (!EMPLOYEE_READABLE_SETTINGS.has(key)) {
      throw forbidden('Requires role: ADMIN or HR');
    }
  }
  const { rows } = await query(
    'select key, value, updated from settings where organization_id = $1 and key = $2 limit 1',
    [orgId, key],
  );
  if (rows.length === 0) return res.json({ key, value: null, updated: null });
  res.json({ key: rows[0].key, value: rows[0].value, updated: rows[0].updated });
}));

router.get('/', requireRole(...ADMIN_OR_HR), asyncHandler(async (_req, res) => {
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
 * Per-user notification preferences — compatibility alias for the canonical
 * /api/notifications/preferences endpoints (the notification center and bell
 * use the canonical path). Stored as settings rows namespaced by user id.
 */
router.get('/user-prefs/notification', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const prefs = await getUserPreferences(orgId, req.user!.id);
  res.json({ value: prefs });
}));

router.put('/user-prefs/notification', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const { prefs, errors } = validatePreferences(req.body ?? {}, { strict: true });
  if (errors.length > 0) throw badRequest(errors[0]);
  const saved = await saveUserPreferences(orgId, req.user!.id, prefs);
  res.json({ success: true, value: saved });
}));

export default router;
