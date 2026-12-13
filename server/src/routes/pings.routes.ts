import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { query, getOrgId, runWithAuditContext } from '../db';
import {
  requireAuth,
  ADMIN_OR_HR,
  signPingToken,
  verifyPingToken,
  type AuthUser,
} from '../auth';
import { asyncHandler, badRequest, logJson } from '../util';
import { hydratePingAddresses, shouldUpgradeAddress, PROVIDER_ATTRIBUTION } from '../geocode';
import type { ProviderId } from '../geocode';

export interface NormalizedPing {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  captured_at: string | null;
}

const SESSION_WINDOW_GRACE_MS = 60_000;

/**
 * Keep only pings inside the attendance session window and deduplicate exact
 * captured_at repeats within a batch. Returns the dropped count and whether
 * the attendance session is already closed so the native worker can stop
 * polling a closed/auto-closed session instead of silently discarding fixes.
 */
export function filterAndDedupePings(
  pings: NormalizedPing[],
  sessionStartMs: number | null,
  sessionEndMs: number | null,
  nowMs = Date.now(),
): { accepted: NormalizedPing[]; dropped: number; sessionClosed: boolean } {
  const sessionClosed = sessionEndMs !== null;
  const seenCapturedAt = new Set<string>();
  const accepted: NormalizedPing[] = [];
  let dropped = 0;

  for (const ping of pings) {
    if (sessionStartMs !== null) {
      const at = ping.captured_at ? Date.parse(ping.captured_at) : nowMs;
      const notBefore = at >= sessionStartMs - SESSION_WINDOW_GRACE_MS;
      const notAfter = sessionEndMs === null || at <= sessionEndMs + SESSION_WINDOW_GRACE_MS;
      if (!notBefore || !notAfter) {
        dropped += 1;
        continue;
      }
    }
    if (ping.captured_at) {
      if (seenCapturedAt.has(ping.captured_at)) continue;
      seenCapturedAt.add(ping.captured_at);
    }
    accepted.push(ping);
  }

  return { accepted, dropped, sessionClosed };
}

const router = Router();

/**
 * POST /api/pings/token — mint a session-scoped token for the native duty
 * location worker. It can only POST pings for this one attendance row, so the
 * worker keeps logging every 15 minutes after the WebView (and its 15-minute
 * access token) is gone.
 */
router.post('/token', requireAuth, asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const { rows } = await query<{ id: string }>(
    `select id from attendance
     where organization_id = $1 and profile_id = $2
       and check_out is null and check_in is not null
     order by check_in desc limit 1`,
    [orgId, user.id],
  );
  if (!rows[0]) throw badRequest('No open duty session — ping token not issued');
  const signed = signPingToken(user.id, orgId, rows[0].id);
  res.json({
    token: signed.token,
    expiresAt: signed.expiresAt,
    attendanceId: rows[0].id,
    intervalSeconds: 900,
  });
}));

/**
 * Accepts either a normal access token or a ping token. For a ping token the
 * request is run inside an audit context with the employee as actor, and the
 * attendance id is carried on req.pingAttendanceId.
 */
const requirePingAuth = (req: Request, res: Response, next: NextFunction): void => {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    const ping = verifyPingToken(header.slice(7));
    if (ping) {
      const user: AuthUser = {
        id: ping.sub,
        email: null,
        name: null,
        role: 'EMPLOYEE',
        status: 'ACTIVE',
        verified: true,
        organizationId: ping.org,
        teamId: null,
        shiftId: null,
        lineManagerId: null,
        employeeId: null,
        designation: null,
        department: null,
        avatar: null,
      };
      req.user = user;
      (req as Request & { pingAttendanceId?: string }).pingAttendanceId = ping.attendance;
      runWithAuditContext(
        {
          actorId: ping.sub,
          actorEmail: null,
          actorRole: 'EMPLOYEE',
          organizationId: ping.org,
          requestId:
            (req as Request & { requestId?: string; id?: string }).requestId ??
            (req as Request & { id?: string }).id ??
            null,
          ip: req.ip ?? null,
          userAgent: typeof req.headers['user-agent'] === 'string'
            ? req.headers['user-agent'].slice(0, 500)
            : null,
        },
        () => next(),
      );
      return;
    }
  }
  requireAuth(req, res, next).catch(next);
};

/**
 * POST /api/pings — record one or many duty-period location pings.
 *
 * Body:
 *   { latitude, longitude, accuracy?, capturedAt? }       (legacy single ping)
 *   { pings: [{ latitude, longitude, accuracy?, capturedAt? }, ...] }  (batch)
 *
 * The native worker batches its local queue here. A ping token remains usable
 * after check-out so the worker can flush pings captured before check-out;
 * those pings are constrained to the session window. A normal access token
 * still requires an open session.
 */
router.post('/', requirePingAuth, asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = user.organizationId || (await getOrgId());
  const b = req.body ?? {};
  const isBatch = Array.isArray(b.pings);
  const raw: any[] = isBatch ? b.pings : [b];
  if (raw.length < 1 || raw.length > 200) {
    throw badRequest('pings must contain between 1 and 200 entries');
  }

  let normalized: NormalizedPing[] = raw.map((p: any) => {
    const latitude = Number(p?.latitude);
    const longitude = Number(p?.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      throw badRequest('latitude and longitude numbers are required for every ping');
    }
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      throw badRequest('latitude must be within ±90 and longitude within ±180');
    }
    let captured_at: string | null = null;
    if (p?.capturedAt !== undefined && p?.capturedAt !== null && p?.capturedAt !== '') {
      const parsed = Date.parse(String(p.capturedAt));
      if (!Number.isFinite(parsed)) throw badRequest('capturedAt must be a valid timestamp');
      // Client clocks can be ahead; never store a future capture time.
      captured_at = new Date(Math.min(parsed, Date.now())).toISOString();
    }
    const accuracyRaw = Number(p?.accuracy);
    const accuracy = Number.isFinite(accuracyRaw) && accuracyRaw >= 0 ? accuracyRaw : null;
    return { latitude, longitude, accuracy, captured_at };
  });

  const pingAttendanceId = (req as Request & { pingAttendanceId?: string }).pingAttendanceId;
  let attendanceId: string;
  let sessionStartMs: number | null = null;
  let sessionEndMs: number | null = null;

  if (pingAttendanceId) {
    // The ping token is valid for 48 h and deliberately bypasses requireAuth,
    // so re-check the account state here: an offboarded or unverified employee
    // must stop writing location data immediately, not two days later.
    const { rows: actorRows } = await query<{ status: string; verified: boolean }>(
      'select status, verified from profiles where id = $1 limit 1',
      [user.id],
    );
    if (!actorRows[0] || actorRows[0].status === 'INACTIVE' || !actorRows[0].verified) {
      throw badRequest('Duty session ended — account is no longer active');
    }
    // A ping token is bound to one attendance row. Accept it while the session
    // is open, and after check-out only for pings captured inside the session
    // (the worker's final offline flush).
    const { rows } = await query<{ id: string; check_in: Date | null; check_out: Date | null }>(
      `select id, check_in, check_out from attendance
       where id = $1 and organization_id = $2 and profile_id = $3 limit 1`,
      [pingAttendanceId, orgId, user.id],
    );
    if (!rows[0]) throw badRequest('Ping session not found');
    attendanceId = rows[0].id;
    sessionStartMs = rows[0].check_in ? new Date(rows[0].check_in).getTime() : null;
    sessionEndMs = rows[0].check_out ? new Date(rows[0].check_out).getTime() : null;
  } else {
    // Legacy/foreground path: the caller must have an open session.
    const { rows } = await query<{ id: string; check_in: Date | null }>(
      `select id, check_in from attendance
       where organization_id = $1 and profile_id = $2
         and check_out is null and check_in is not null
       order by check_in desc limit 1`,
      [orgId, user.id],
    );
    if (!rows[0]) throw badRequest('No open duty session — ping rejected');
    attendanceId = rows[0].id;
    sessionStartMs = rows[0].check_in ? new Date(rows[0].check_in).getTime() : null;
  }

  const { accepted, dropped, sessionClosed } = filterAndDedupePings(
    normalized,
    sessionStartMs,
    sessionEndMs,
  );
  normalized = accepted;

  if (dropped > 0) {
    logJson({
      level: 'warn',
      event: 'pings_dropped',
      reason: sessionClosed ? 'session_closed' : 'outside_session_window',
      attendance_id: attendanceId,
      profile_id: user.id,
      dropped,
      accepted: normalized.length,
      session_closed: sessionClosed,
      auth_mode: pingAttendanceId ? 'ping_token' : 'access_token',
    });
  }

  if (normalized.length === 0) {
    return res.status(201).json({ inserted: 0, dropped, sessionClosed, data: [] });
  }

  // Deduplicate exact (attendance_id, captured_at) replays so a network drop
  // after commit never inserts duplicate trail rows on retry.
  const { rows } = await query<{
    id: string;
    latitude: number;
    longitude: number;
    accuracy: number | null;
    captured_at: Date;
  }>(
    `insert into location_pings
       (organization_id, profile_id, employee_id, attendance_id, latitude, longitude, accuracy, captured_at)
     select $1, $2, $3, $4,
            r.latitude, r.longitude, r.accuracy, coalesce(r.captured_at, now())
       from jsonb_to_recordset($5::jsonb)
         as r(latitude double precision, longitude double precision,
              accuracy double precision, captured_at timestamptz)
      where r.captured_at is null
         or not exists (
           select 1 from location_pings lp
            where lp.attendance_id = $4
              and lp.captured_at = r.captured_at
         )
     returning id, latitude, longitude, accuracy, captured_at`,
    [
      orgId,
      user.id,
      user.id,
      attendanceId,
      JSON.stringify(normalized.map((p) => ({
        latitude: p.latitude,
        longitude: p.longitude,
        accuracy: p.accuracy,
        captured_at: p.captured_at,
      }))),
    ],
  );

  // Resolve human-readable place names for EVERY inserted ping (single or
  // batch). hydratePingAddresses collapses stationary coordinates onto ~55 m
  // grid cells, checks office geofences + DB neighbors first, and serializes
  // external Nominatim calls at <= 1 req/s so batches never hammer Nominatim.
  if (rows.length > 0) {
    // Resolution continues in the background: the ping response must not wait
    // on third-party geocoders. Each row carries its own GPS accuracy so the
    // cache cell is sized to the fix quality.
    void hydratePingAddresses(
      orgId,
      rows.map((row) => ({
        id: row.id,
        latitude: row.latitude,
        longitude: row.longitude,
        accuracy: row.accuracy,
        address: null,
      })),
      { maxInlineExternal: 0 },
    ).catch(() => {
      /* geocode failure must never affect the ping response */
    });
  }

  const duplicatesSkipped = Math.max(0, normalized.length - rows.length);
  res.status(201).json({
    inserted: rows.length,
    dropped,
    duplicatesSkipped,
    sessionClosed,
    data: rows.map((r) => ({ id: r.id, captured_at: r.captured_at })),
  });
}));

/**
 * GET /api/pings?employeeId=GW-1001&date=2026-11-29 — the day's trail.
 * Employees see only their own; MANAGER also directs; ADMIN/HR anyone.
 */
router.get('/', requireAuth, asyncHandler(async (req, res) => {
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
  const { rows } = await query<{
    id: string;
    employee_id: string;
    attendance_id: string | null;
    latitude: number;
    longitude: number;
    accuracy: number | null;
    address: string | null;
    address_provider: string | null;
    address_score: number | null;
    captured_at: Date;
  }>(
    `select id, employee_id, attendance_id, latitude, longitude, accuracy, address,
            address_provider, address_score, captured_at
       from location_pings where ${where} order by captured_at asc limit $${params.length}`,
    params,
  );

  // Lazily resolve any pings still missing a human-readable address (e.g.
  // historical batch rows or transient Nominatim hiccups), caching and saving
  // them back to PostgreSQL so subsequent reads are instant.
  const needsHydration =
    rows.some((r) => !r.address) ||
    rows.some((r) => shouldUpgradeAddress(r.address, r.address_score));
  if (needsHydration) {
    const hydrated = await hydratePingAddresses(
      orgId,
      rows.map((row) => ({
        id: row.id,
        latitude: row.latitude,
        longitude: row.longitude,
        accuracy: row.accuracy,
        address: row.address,
        addressScore: row.address_score,
      })),
      // Two inline lookups keep the trail page under ~2.5 s; the 10-minute
      // backfill job resolves everything else in the background.
      { maxInlineExternal: 2, inlineTimeoutMs: 3500, upgradeCoarse: true },
    ).catch(() => new Map<string, string>());
    for (const row of rows) {
      if (hydrated.has(row.id)) row.address = hydrated.get(row.id)!;
    }
  }

  res.json({
    data: rows.map((row) => ({
      ...row,
      // Attribution for whichever source produced the free-text label.
      address_attribution: row.address
        ? PROVIDER_ATTRIBUTION[(row.address_provider ?? 'nominatim') as ProviderId] ?? null
        : null,
    })),
  });
}));

export default router;
