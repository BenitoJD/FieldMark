import { Router } from 'express';
import { query, getOrgId } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR } from '../auth';
import { asyncHandler, badRequest, notFound } from '../util';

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
  for (const col of ['name', 'country', 'address', 'logo'] as const) {
    if (b[col] !== undefined) values[col] = b[col];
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
