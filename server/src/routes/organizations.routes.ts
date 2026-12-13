import { Router } from 'express';
import { query, getOrgId } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR } from '../auth';
import { asyncHandler, badRequest, notFound, textField } from '../util';

const router = Router();
router.use(requireAuth);

const READABLE = `id, name, country, address, logo, timezone, created, updated`;

/**
 * GET /api/organizations/current — the caller's organization row
 * (name, country, address, logo) for the Organization page.
 */
router.get('/current', asyncHandler(async (_req, res) => {
  const orgId = await getOrgId();
  const { rows } = await query(
    `select ${READABLE} from organizations where id = $1 limit 1`,
    [orgId],
  );
  if (rows.length === 0) throw notFound('Organization not found');
  res.json({ data: rows[0] });
}));

/**
 * PATCH /api/organizations/current — update identity fields (ADMIN/HR).
 * Accepts: name, country, address, logo (a /files/... path as returned by
 * POST /api/uploads/logo).
 */
router.patch('/current', requireRole(...ADMIN_OR_HR), asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const b = req.body ?? {};
  const values: Record<string, unknown> = {};
  // Type + length validation: a JSON object or a multi-KB string used to be
  // stored verbatim in the organization row (corrupting every screen that
  // renders the org name). Mirrors the rules used by PATCH /api/employees.
  if (b.name !== undefined) values.name = textField(b.name, 'name', { required: true, max: 120 });
  if (b.country !== undefined) values.country = textField(b.country, 'country', { max: 80 });
  if (b.address !== undefined) values.address = textField(b.address, 'address', { max: 300 });
  if (b.logo !== undefined) values.logo = textField(b.logo, 'logo', { max: 500 });
  // The Organization settings page edited settings.app_config.timezone, but every
  // server-side date decision reads organizations.timezone (cron, LATE
  // derivation, leave dates, notifications) — so the control was a no-op that
  // silently reverted on the next /auth/me. Accept it here as the one writer.
  if (b.timezone !== undefined) {
    const tz = textField(b.timezone, 'timezone', { required: true, max: 64 })!;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
    } catch {
      throw badRequest('timezone must be a valid IANA timezone');
    }
    values.timezone = tz;
  }
  const keys = Object.keys(values);
  if (keys.length === 0) throw badRequest('No fields to update');

  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  const { rows } = await query(
    `update organizations set ${sets} where id = $1 returning ${READABLE}`,
    [orgId, ...keys.map(k => values[k])],
  );
  if (rows.length === 0) throw notFound('Organization not found');
  res.json({ data: rows[0] });
}));

export default router;
