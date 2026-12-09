import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import { query, getOrgId } from '../db';
import { env } from '../env';
import { requireAuth, requireRole, ADMIN_OR_HR, AuthUser, signFileToken } from '../auth';
import { asyncHandler, badRequest, notFound, conflict, textField } from '../util';

const router = Router();
router.use(requireAuth);

const READABLE = `id, organization_id, profile_id, employee_id, employee_name, to_char(date, 'YYYY-MM-DD') as date, check_in,
                  check_out, status, duty_type, location, latitude, longitude, selfie,
                  context_photo, capture_mode, capture_skew_ms, capture_meta,
                  checkout_selfie, checkout_context_photo,
                  checkout_capture_mode, checkout_capture_skew_ms, checkout_capture_meta,
                  remarks, reconcile, created, updated`;

const minutesOfDay = (value: string | null | undefined): number | null => {
  if (!value) return null;
  const match = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return hour * 60 + minute;
};

/**
 * Authoritative check-in status.
 *
 * The client calculates an optimistic status before the punch is sent, but it
 * can have a stale shift assignment or no config at all (fresh launch, offline
 * queue replay). The server resolves the employee's current shift for the
 * organisation timezone and derives PRESENT/LATE from the real punch time.
 * Manual ABSENT/LEAVE/EARLY_OUT entries are never overwritten here.
 */
async function derivePunchStatus(
  organizationId: string,
  profileId: string,
  checkIn: string,
): Promise<'PRESENT' | 'LATE' | null> {
  const { rows } = await query<{
    local_time: string | null;
    start_time: string | null;
    grace: number | string | null;
  }>(
    `select
       to_char($3::timestamptz at time zone o.timezone, 'HH24:MI') as local_time,
       to_char(coalesce(
         s.start_time,
         (nullif(st.value, '')::jsonb ->> 'officeStartTime')::time
       ), 'HH24:MI') as start_time,
       coalesce(
         s.late_grace_period,
         (nullif(st.value, '')::jsonb ->> 'lateGracePeriod')::int,
         0
       ) as grace
     from organizations o
     join profiles p on p.organization_id = o.id and p.id = $2
     left join shifts s on s.id = coalesce(
       p.shift_id,
       (select d.id from shifts d
        where d.organization_id = o.id and d.is_default = true limit 1)
     )
     left join settings st on st.organization_id = o.id and st.key = 'app_config'
     where o.id = $1
     limit 1`,
    [organizationId, profileId, checkIn],
  );
  const row = rows[0];
  if (!row) return null;
  const punch = minutesOfDay(row.local_time);
  const shiftStart = minutesOfDay(row.start_time);
  if (punch === null || shiftStart === null) return null;
  const grace = Number.isFinite(Number(row.grace)) ? Math.max(0, Math.trunc(Number(row.grace))) : 0;
  return punch > shiftStart + grace ? 'LATE' : 'PRESENT';
}

/**
 * GET /api/attendance?since=&until=&employeeId=&maxRows=&profileId=
 * Scope:
 *  - ADMIN/HR: whole org
 *  - MANAGER: own team members (team_id or line_manager_id)
 *  - everyone else: own records
 */
router.get('/', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const params: unknown[] = [orgId];
  let where = 'a.organization_id = $1';

  if (ADMIN_OR_HR.includes(user.role)) {
    // whole org
  } else if (user.role === 'MANAGER') {
    params.push(user.id);
    where += ` and (a.profile_id = $${params.length}
      or a.profile_id in (select id from profiles where (team_id = (select team_id from profiles where id = $${params.length}) or line_manager_id = $${params.length})))`;
  } else {
    params.push(user.id);
    where += ` and a.profile_id = $${params.length}`;
  }

  if (req.query.employeeId) {
    // Accept a profile id (UUID, what the app uses) or a GW employee code.
    params.push(req.query.employeeId);
    const n = params.length;
    where += ` and (a.employee_id = $${n} or a.profile_id::text = $${n}
      or a.profile_id in (select id from profiles where employee_id = $${n}))`;
  }
  if (req.query.profileId) {
    params.push(req.query.profileId);
    where += ` and a.profile_id = $${params.length}`;
  }
  if (req.query.since) {
    params.push(req.query.since);
    where += ` and a.date >= $${params.length}`;
  }
  if (req.query.until) {
    params.push(req.query.until);
    where += ` and a.date <= $${params.length}`;
  }
  const maxRows = Math.max(1, Math.min(parseInt(String(req.query.maxRows ?? '5000'), 10) || 5000, 20000));
  params.push(maxRows);

  const { rows } = await query(
    `select ${READABLE} from attendance a where ${where}
     order by a.date desc, a.created desc limit $${params.length}`,
    params,
  );

  // Mint tokenized photo URLs in one pass: front + rear for check-in and for
  // check-out. The client never has to guess which photos exist.
  if (req.query.selfieUrls === '1') {
    const origin = `${req.protocol}://${req.get('host')}`;
    for (const row of rows) {
      const token = signFileToken(row.id);
      const base = `${origin}/api/uploads/photo/${row.id}`;
      if (row.selfie) row.selfie_url = `${base}/checkin/selfie?token=${token}`;
      if (row.context_photo) row.context_photo_url = `${base}/checkin/context?token=${token}`;
      if (row.checkout_selfie) row.checkout_selfie_url = `${base}/checkout/selfie?token=${token}`;
      if (row.checkout_context_photo) {
        row.checkout_context_photo_url = `${base}/checkout/context?token=${token}`;
      }
    }
  }
  res.json({ data: rows });
}));

/**
 * GET /api/attendance/open?profileId= — open sessions (check_out null).
 * Employees may only query their own; privileged roles may query anyone's.
 */
router.get('/open', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const targetProfileId = (req.query.profileId as string) || user.id;
  const isPrivileged = ADMIN_OR_HR.includes(user.role) || user.role === 'MANAGER';
  if (!isPrivileged && targetProfileId !== user.id) {
    return res.json({ data: [] });
  }
  const { rows } = await query(
    `select ${READABLE} from attendance a
     where organization_id = $1 and profile_id = $2 and check_out is null
     order by check_in desc limit 50`,
    [orgId, targetProfileId],
  );
  res.json({ data: rows });
}));

/**
 * GET /api/attendance/active — the caller's open session (check_out null).
 */
router.get('/active', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const { rows } = await query(
    `select ${READABLE} from attendance a
     where organization_id = $1 and profile_id = $2 and check_out is null
       and reconcile = false
     order by check_in desc limit 1`,
    [orgId, req.user!.id],
  );
  res.json({ data: rows[0] ?? null });
}));

/**
 * POST /api/attendance — create a punch record (check-in).
 * Server stamps organization_id, profile_id, employee identity.
 * ADMIN/HR may create records on behalf of an employee (manual absent /
 * audit corrections) by passing employee_id.
 * Late check-ins notify the employee's line manager (in-app only, gated on
 * the org notification config).
 */
router.post('/', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const b = req.body ?? {};
  if (!b.date) throw badRequest('date is required');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date))) {
    throw badRequest('date must be formatted YYYY-MM-DD');
  }
  const remarks = textField(b.remarks, 'remarks', { max: 1000 });

  // Resolve the subject: self by default; ADMIN/HR may act on behalf of a
  // colleague by passing their profile id (UUID) or their employee code.
  // NOTE: attendance.employee_id stores the PROFILE UUID. The app matches
  // records against user.id / Employee.id; the GW code is a display ID only.
  let subject = { id: user.id, name: user.name ?? '', lineManagerId: user.lineManagerId };
  if (b.employee_id && ADMIN_OR_HR.includes(user.role)) {
    const { rows: subjectRows } = await query(
      `select id, name, line_manager_id from profiles
       where organization_id = $1 and (id::text = $2 or employee_id = $2) limit 1`,
      [orgId, String(b.employee_id)],
    );
    if (!subjectRows[0]) throw badRequest('Employee not found');
    subject = { id: subjectRows[0].id, name: subjectRows[0].name ?? '', lineManagerId: subjectRows[0].line_manager_id };
  }

  let status = b.status ?? 'PRESENT';
  if (!ADMIN_OR_HR.includes(user.role)) {
    // "Today" in both the organisation's timezone and UTC: the client stamps
    // dates in UTC, so an early-morning IST punch (before 05:30) still carries
    // the previous UTC date and must not be rejected.
    const tzRow = await query('select timezone from organizations where id = $1', [orgId]);
    const orgTodayRow = await query('select (now() at time zone $1)::date::text as today', [tzRow.rows[0]?.timezone || 'UTC']);
    const allowedDates = new Set([new Date().toISOString().slice(0, 10), orgTodayRow.rows[0].today]);
    if (!allowedDates.has(String(b.date))) {
      throw badRequest('Employees can only record attendance for today');
    }
  }

  // Replay guard: the offline queue can re-deliver the same punch after it
  // already landed. An exact duplicate (same person, day, check-in time)
  // must not create a second session. (Backstopped by a partial unique index.)
  if (b.check_in) {
    const dup = await query(
      `select id from attendance
       where organization_id = $1 and profile_id = $2 and date = $3::date and check_in = $4::timestamptz
       limit 1`,
      [orgId, subject.id, b.date, b.check_in],
    );
    if (dup.rows[0]) {
      return res.status(409).json({ error: 'Duplicate punch — already recorded' });
    }
  }
  // Open-session guard: a stale tab (or a re-delivered offline punch) must not
  // open a second concurrent session. The replay guard above only catches the
  // exact same check-in instant; a punch one minute later used to create a
  // second row with check_out NULL. Reject a new CHECK-IN while a session is
  // already open for the same workday (completed/correction rows stay allowed).
  if (b.check_in && !b.check_out) {
    // Only real check-in sessions count: a manual ABSENT/LEAVE row also has
    // check_out NULL but is not an open work session and must not block a
    // legitimate check-in later that day.
    const open = await query(
      `select id from attendance
       where organization_id = $1 and profile_id = $2 and date = $3::date
         and check_in is not null and check_out is null
       limit 1`,
      [orgId, subject.id, b.date],
    );
    if (open.rows[0]) {
      throw conflict('An attendance session is already open for this day — check out before checking in again');
    }
  }

  // The server owns late detection for check-ins. This closes the gaps where
  // the client had not loaded its shift/config yet, had a stale shift id, or
  // the punch replayed from the offline queue much later.
  if (b.check_in && (status === 'PRESENT' || status === 'LATE')) {
    const derived = await derivePunchStatus(orgId, subject.id, String(b.check_in));
    if (derived) status = derived;
  }

  const { rows } = await query(
    `insert into attendance
       (organization_id, profile_id, employee_id, employee_name, date, check_in, check_out,
        status, duty_type, location, latitude, longitude, selfie, remarks, reconcile)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     returning ${READABLE}`,
    [
      orgId, subject.id, subject.id, subject.name,
      b.date, b.check_in ?? null, b.check_out ?? null,
      status, b.duty_type ?? null, b.location ?? null,
      b.latitude ?? null, b.longitude ?? null, b.selfie ?? null,
      remarks ?? null, b.reconcile ?? false,
    ],
  );
  const record = rows[0];

  // Late check-in → notify the line manager (fire-and-forget semantics).
  if (status === 'LATE' && subject.lineManagerId) {
    try {
      const cfg = await query(
        `select value from settings where organization_id = $1 and key = 'notification_config' limit 1`,
        [orgId],
      );
      const enabled: string[] = cfg.rows[0]?.value ? (JSON.parse(cfg.rows[0].value).enabledTypes ?? []) : [];
      if (enabled.length === 0 || enabled.includes('ATTENDANCE')) {
        await query(
          `insert into notifications (organization_id, user_id, type, title, message, priority, reference_type, reference_id)
           values ($1, $2, 'ATTENDANCE', $3, $4, 'NORMAL', 'attendance', $5)`,
          [orgId, subject.lineManagerId,
           `${subject.name} checked in late`,
           `Checked in at ${b.check_in ?? '—'} on ${b.date}`,
           String(record.id)],
        );
      }
    } catch (e) {
      console.warn('[attendance] late notification failed:', e);
    }
  }

  res.status(201).json({ data: record });
}));

/**
 * PATCH /api/attendance/:id — corrections.
 * ADMIN/HR may edit anything; employees may only check themselves out of
 * their own open session.
 */
router.patch('/:id', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const b = req.body ?? {};

  const writable = ADMIN_OR_HR.includes(user.role)
    ? ['date', 'check_in', 'check_out', 'status', 'duty_type', 'location', 'latitude',
       'longitude', 'selfie', 'remarks', 'reconcile', 'employee_id', 'employee_name']
    : ['check_out', 'remarks'];

  const values: Record<string, unknown> = {};
  for (const col of writable) {
    if (b[col] !== undefined) values[col] = b[col];
  }
  if (values.remarks !== undefined) {
    values.remarks = textField(values.remarks, 'remarks', { max: 1000 });
  }
  const keys = Object.keys(values);
  if (keys.length === 0) throw badRequest('Empty payload');

  const isPrivileged = ADMIN_OR_HR.includes(user.role);
  // Existence/ownership check. The profiles/attendance AFTER trigger records
  // the change (old + new values) using the current request's actor context.
  const { rows: beforeRows } = await query(
    `select ${READABLE} from attendance a where a.id = $1 and a.organization_id = $2 limit 1`,
    [req.params.id, orgId],
  );
  const before = beforeRows[0];
  if (!before) throw notFound('Record not found or not yours');
  if (!isPrivileged && before.profile_id !== user.id) throw notFound('Record not found or not yours');

  // Params: $1 id, $2 org, [$3 profile when non-privileged], values after.
  const valStart = isPrivileged ? 3 : 4;
  const setSql = keys.map((k, i) => `${k} = $${valStart + i}`).join(', ');
  const ownClause = isPrivileged ? '' : ' and profile_id = $3';
  const sql = `update attendance set ${setSql} where id = $1 and organization_id = $2${ownClause} returning ${READABLE}`;
  const { rows } = await query(sql, [
    req.params.id, orgId,
    ...(isPrivileged ? [] : [user.id]),
    ...keys.map(k => values[k]),
  ]);
  if (rows.length === 0) throw notFound('Record not found or not yours');
  res.json({ data: rows[0] });
}));

/**
 * DELETE /api/attendance/:id — ADMIN/HR only.
 */
router.delete('/:id', requireRole(...ADMIN_OR_HR), asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const { rows: beforeRows } = await query(
    `select ${READABLE} from attendance a where a.id = $1 and a.organization_id = $2 limit 1`,
    [req.params.id, orgId],
  );
  const before = beforeRows[0];
  if (!before) throw notFound('Record not found');
  const { rowCount } = await query(
    'delete from attendance where id = $1 and organization_id = $2',
    [req.params.id, orgId],
  );
  if (rowCount === 0) throw notFound('Record not found');

  // Remove the private photo folder too. The DB row is gone, so any remaining
  // files would be unreachable but still on disk — a privacy leak for front,
  // rear and check-out captures. Best effort: never fail the API on filesystem
  // errors, and only touch a UUID-shaped directory inside selfies/.
  const recordId = String(req.params.id);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recordId)) {
    const selfieRoot = path.resolve(env.dataDir, 'selfies');
    const recordDir = path.resolve(selfieRoot, recordId);
    if (recordDir.startsWith(selfieRoot + path.sep)) {
      try {
        await fs.promises.rm(recordDir, { recursive: true, force: true });
      } catch (err: any) {
        console.warn('[attendance] could not remove photo folder ' + recordId + ': ' + err?.message);
      }
    }
  }
  res.json({ success: true });
}));

export default router;
