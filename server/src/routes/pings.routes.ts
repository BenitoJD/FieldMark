import { Router } from 'express';
import { query, getOrgId } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR } from '../auth';
import { asyncHandler, badRequest } from '../util';

/** Reverse geocode coordinates to a human-readable place (OpenStreetMap Nominatim). */
async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&zoom=18&addressdetails=1`,
      { headers: { 'Accept-Language': 'en', 'User-Agent': 'GraceWood-HR/1.0 (attendance verification)' }, signal: ctrl.signal }
    );
    clearTimeout(timer);
    if (!res.ok) return null;
    const data: any = await res.json();
    if (data?.display_name) return String(data.display_name).slice(0, 300);
    return null;
  } catch {
    return null; // geocode failure must never reject the ping itself
  }
}

const router = Router();
router.use(requireAuth);

/** POST /api/pings — record a duty-period location ping (caller = the employee). */
router.post('/', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const b = req.body ?? {};
  if (typeof b.latitude !== 'number' || typeof b.longitude !== 'number') {
    throw badRequest('latitude and longitude numbers are required');
  }
  if (b.latitude < -90 || b.latitude > 90 || b.longitude < -180 || b.longitude > 180) {
    throw badRequest('latitude must be within ±90 and longitude within ±180');
  }
  // Ping must belong to an OPEN attendance session of the caller.
  const { rows: open } = await query(
    `select id from attendance
     where organization_id = $1 and profile_id = $2 and check_out is null
     order by check_in desc limit 1`,
    [orgId, user.id],
  );
  if (open.length === 0) throw badRequest('No open duty session — ping rejected');
  const { rows } = await query(
    `insert into location_pings
       (organization_id, profile_id, employee_id, attendance_id, latitude, longitude, accuracy)
     values ($1,$2,$3,$4,$5,$6,$7) returning id, captured_at`,
    // employee_id = profile UUID (same convention as attendance).
    [orgId, user.id, user.id, open[0].id, b.latitude, b.longitude, b.accuracy ?? null],
  );
  // Resolve the place name in the background so the trail shows real
  // locations; Nominatim throttling delays the address, never the ping.
  void reverseGeocode(b.latitude, b.longitude).then((address) => {
    if (address) {
      query('update location_pings set address = $1 where id = $2', [address, rows[0].id])
        .catch(() => { /* address stays null; coordinates remain the fallback */ });
    }
  });
  res.status(201).json({ data: rows[0] });
}));

/**
 * GET /api/pings?employeeId=GW-1001&date=2026-11-29 — the day's trail.
 * Employees see only their own; MANAGER also directs; ADMIN/HR anyone.
 */
router.get('/', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const params: unknown[] = [orgId];
  let where = 'organization_id = $1';
  if (!ADMIN_OR_HR.includes(user.role)) {
    params.push(user.id);
    const me = params.length;
    if (['MANAGER', 'TEAM_LEAD', 'MANAGEMENT'].includes(user.role)) {
      where += ` and (employee_id = $${me}::text or employee_id in (select id::text from profiles where line_manager_id = $${me}::uuid
        or team_id = (select team_id from profiles where id = $${me}::uuid)))`;
    } else {
      where += ` and employee_id = $${me}`;
    }
  }
  if (req.query.employeeId) {
    // Accept a profile id (UUID, what the app uses) or a GW employee code.
    params.push(req.query.employeeId);
    const n = params.length;
    where += ` and (employee_id = $${n} or profile_id::text = $${n}
      or profile_id in (select id from profiles where employee_id = $${n}))`;
  }
  if (req.query.date) {
    const tzRow = await query('select timezone from organizations where id = $1', [orgId]);
    const tz = tzRow.rows[0]?.timezone || 'UTC';
    params.push(String(tz), req.query.date);
    where += ` and (captured_at AT TIME ZONE $${params.length - 1})::date = $${params.length}::date`;
  }
  params.push(2000);
  const { rows } = await query(
    `select id, employee_id, attendance_id, latitude, longitude, accuracy, address, captured_at
     from location_pings where ${where} order by captured_at asc limit $${params.length}`,
    params,
  );
  res.json({ data: rows });
}));

export default router;
