import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import { query, getOrgId } from '../db';
import { env } from '../env';
import { requireAuth, requireRole, ADMIN_OR_HR, AuthUser, signFileToken } from '../auth';
import { asyncHandler, badRequest, notFound, conflict, textField } from '../util';
import { computeOvertimeMinutes, formatOvertimeMinutes, resolveOvertimePolicy } from '../overtime';
import { buildDedupeKey, createNotificationBatch } from '../notifications';
import { formatNotificationDate } from '../notificationRules';

const router = Router();
router.use(requireAuth);

/**
 * How many days an employee-created check-in may be back-dated. Covers a punch
 * captured offline just before midnight and replayed after (a factory with no
 * signal), while staying far too small to fabricate a month of attendance.
 */
const OFFLINE_CHECKIN_BACKFILL_DAYS = 2;

const READABLE = `id, organization_id, profile_id, employee_id, employee_name, to_char(date, 'YYYY-MM-DD') as date, check_in,
                  check_out, status, duty_type, location, latitude, longitude, selfie,
                  context_photo, capture_mode, capture_skew_ms, capture_meta,
                  checkout_selfie, checkout_context_photo,
                  checkout_capture_mode, checkout_capture_skew_ms, checkout_capture_meta,
                  overtime_status, overtime_approved_minutes, overtime_decided_by,
                  overtime_decided_at, overtime_note,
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
 * Shift length for one employee, in minutes, using the same resolution as the
 * attendance reads: assigned shift → organisation default shift → app_config
 * office hours → 09:00–18:00. Used when a check-out creates overtime that
 * needs an approval notification.
 */
async function loadShiftMinutes(orgId: string, profileId: string | null): Promise<number | null> {
  if (!profileId) return null;
  const { rows } = await query<{ shift_minutes: string | number | null }>(
    `select greatest(0, (
       (extract(epoch from (
          coalesce(s.end_time, (nullif(st.value, '')::jsonb ->> 'officeEndTime')::time, time '18:00')
          - coalesce(s.start_time, (nullif(st.value, '')::jsonb ->> 'officeStartTime')::time, time '09:00')
       ))::numeric + 86400) % 86400
     ) / 60) as shift_minutes
       from profiles p
       left join shifts s on s.id = coalesce(
         p.shift_id,
         (select d.id from shifts d where d.organization_id = p.organization_id and d.is_default = true limit 1)
       )
       left join settings st on st.organization_id = p.organization_id and st.key = 'app_config'
      where p.id = $1 and p.organization_id = $2
      limit 1`,
    [profileId, orgId],
  );
  const raw = rows[0]?.shift_minutes;
  if (raw == null) return null;
  const minutes = Number(raw);
  return Number.isFinite(minutes) ? minutes : null;
}

async function loadOvertimePolicy(orgId: string) {
  const { rows } = await query<{ value: string | null }>(
    'select value from settings where organization_id = $1 and key = $2 limit 1',
    [orgId, 'app_config'],
  );
  return resolveOvertimePolicy(rows[0]?.value ?? null);
}


/**
 * Tell every active ADMIN/HR (except the employee themselves) that a completed
 * session has overtime waiting for a decision. Fire-and-forget: a notification
 * failure must never fail the check-out.
 */
async function notifyOvertimePending(params: {
  orgId: string;
  record: {
    id: string;
    profile_id: string | null;
    employee_name: string | null;
    date: string;
  };
  minutes: number;
  /** The person who performed the check-out — no self-notification. */
  actorId?: string | null;
}): Promise<void> {
  try {
    const { rows: recipients } = await query<{ id: string }>(
      `select p.id from profiles p
        where p.organization_id = $1
          and p.role in ('ADMIN','HR')
          and p.status = 'ACTIVE'
          and ($2::uuid is null or p.id <> $2::uuid)
          and ($3::uuid is null or p.id <> $3::uuid)`,
      [params.orgId, params.record.profile_id, params.actorId ?? null],
    );
    if (recipients.length === 0) return;
    const employee = params.record.employee_name || 'An employee';
    const date = formatNotificationDate(params.record.date);
    const amount = formatOvertimeMinutes(params.minutes);
    await createNotificationBatch({
      orgId: params.orgId,
      userIds: recipients.map((row) => row.id),
      type: 'ATTENDANCE',
      title: 'Overtime needs approval',
      message: `${employee} · ${date} · ${amount} overtime awaiting your decision.`,
      priority: 'NORMAL',
      referenceType: 'attendance',
      referenceId: String(params.record.id),
      actionUrl: 'overtime',
      metadata: {
        kind: 'OVERTIME_PENDING',
        overtimeMinutes: params.minutes,
        employeeName: employee,
        date: params.record.date,
      },
      dedupeKey: buildDedupeKey('overtime-pending', params.record.id),
    });
  } catch (e) {
    console.warn('[attendance] overtime pending notification failed:', e);
  }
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
    `select ${READABLE}, ot.shift_minutes, od.overtime_decided_by_name
       from attendance a
       left join lateral (
         select greatest(0, (
           (extract(epoch from (
              coalesce(s.end_time, (nullif(st.value, '')::jsonb ->> 'officeEndTime')::time, time '18:00')
              - coalesce(s.start_time, (nullif(st.value, '')::jsonb ->> 'officeStartTime')::time, time '09:00')
           ))::numeric + 86400) % 86400
         ) / 60) as shift_minutes
           from profiles p
           left join shifts s on s.id = coalesce(
             p.shift_id,
             (select d.id from shifts d where d.organization_id = p.organization_id and d.is_default = true limit 1)
           )
           left join settings st on st.organization_id = p.organization_id and st.key = 'app_config'
          where p.id = a.profile_id and p.organization_id = a.organization_id
       ) ot on true
       left join lateral (
         select d.name as overtime_decided_by_name
           from profiles d
          where d.id = a.overtime_decided_by
       ) od on true
      where ${where}
      order by a.date desc, a.created desc limit $${params.length}`,
    params,
  );

  // Overtime is derived, not stored: every read uses the employee's current
  // shift and the organisation's current policy, so corrections and policy
  // changes show up immediately and no backfill migration is needed.
  // Auto-closed sessions are excluded inside computeOvertimeMinutes().
  const { rows: overtimeConfigRows } = await query<{ value: string | null }>(
    'select value from settings where organization_id = $1 and key = $2 limit 1',
    [orgId, 'app_config'],
  );
  const overtimePolicy = resolveOvertimePolicy(overtimeConfigRows[0]?.value ?? null);
  for (const row of rows) {
    row.overtime_minutes = computeOvertimeMinutes({
      checkIn: row.check_in,
      checkOut: row.check_out,
      shiftMinutes: row.shift_minutes,
      remarks: row.remarks,
      policy: overtimePolicy,
    });
    delete row.shift_minutes;
  }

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
    // Only a real, still-open work session counts. A manual/auto ABSENT (or an
    // unexplained) row also has check_out NULL, and returning it made the app
    // show "Check Out" and write a check-out onto HR's ABSENT record.
    `select ${READABLE} from attendance a
     where organization_id = $1 and profile_id = $2 and check_out is null
       and check_in is not null
       and status in ('PRESENT', 'LATE')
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
       and check_in is not null
       and status in ('PRESENT', 'LATE')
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
  const privileged = ADMIN_OR_HR.includes(user.role);
  if (!privileged) {
    // "Today" in both the organisation's timezone and UTC: the client stamps
    // dates in UTC, so an early-morning IST punch (before 05:30) still carries
    // the previous UTC date and must not be rejected.
    const tzRow = await query('select timezone from organizations where id = $1', [orgId]);
    const tz = tzRow.rows[0]?.timezone || 'UTC';
    const orgTodayRow = await query<{ today: string; earliest: string }>(
      `select (now() at time zone $1)::date::text as today,
              ((now() at time zone $1)::date - $2::int)::text as earliest`,
      [tz, OFFLINE_CHECKIN_BACKFILL_DAYS],
    );
    // A punch captured offline at 23:55 and replayed after midnight must still
    // land. Allow the current UTC date, the organization's today, and a short
    // bounded back-window (offline replay) — never an arbitrary past date.
    const allowedDates = new Set([
      new Date().toISOString().slice(0, 10),
      orgTodayRow.rows[0]?.today,
      orgTodayRow.rows[0]?.earliest,
    ].filter(Boolean) as string[]);
    if (!allowedDates.has(String(b.date))) {
      throw badRequest(
        'Employees can only record attendance for today (or a punch queued offline in the last ' +
          OFFLINE_CHECKIN_BACKFILL_DAYS +
          ' days)',
      );
    }
    // Employees create CHECK-INS only. The endpoint used to accept a bare
    // check_out, a self-assigned ABSENT/HOLIDAY status and reconcile=true from
    // any client, which let an employee fabricate attendance without the
    // camera/check-in flow. Check-out is a PATCH of the open session, and
    // manual statuses/corrections are ADMIN/HR-only.
    if (!b.check_in) throw badRequest('check_in is required for a check-in');
    if (b.check_out) throw badRequest('check_out is not allowed when creating a punch');
    if (b.reconcile !== undefined && b.reconcile !== false) throw badRequest('reconcile is admin-only');
    if (b.status !== undefined && !['PRESENT', 'LATE'].includes(String(b.status))) {
      throw badRequest('Employees can only create PRESENT or LATE check-ins');
    }
    const checkInMs = new Date(String(b.check_in)).getTime();
    if (!Number.isFinite(checkInMs)) throw badRequest('check_in must be a valid date/time');
    if (checkInMs > Date.now() + 5 * 60 * 1000) throw badRequest('check_in cannot be in the future');
    // The punch instant must fall on the record's own calendar date in the
    // organization timezone. Without this an employee could file "today" with a
    // check_in from any past day and mint fabricated multi-day overtime rows.
    const { rows: dateCheck } = await query<{ d: string }>(
      `select to_char($1::timestamptz at time zone $2, 'YYYY-MM-DD') as d`,
      [String(b.check_in), tz],
    );
    if (dateCheck[0]?.d !== String(b.date)) {
      throw badRequest('check_in must fall on the attendance date');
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
      await createNotificationBatch({
        orgId,
        userIds: [subject.lineManagerId],
        type: 'ATTENDANCE',
        title: `${subject.name} checked in late`,
        message: `Checked in at ${b.check_in ?? '—'} on ${b.date}`,
        priority: 'NORMAL',
        referenceType: 'attendance',
        referenceId: String(record.id),
        actionUrl: 'attendance-audit',
        dedupeKey: buildDedupeKey('attendance-late', record.id),
      });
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

  // A CHANGED punch window invalidates a previous overtime decision: the
  // approved amount no longer describes the session that was approved.
  // Remarks-only edits — and re-saving the unchanged times the edit dialog
  // always submits — must leave an approval intact.
  const toMs = (value: unknown): number | null => {
    if (value == null || value === '') return null;
    const ms = value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
    return Number.isFinite(ms) ? ms : null;
  };
  const parseStamp = (value: unknown, field: string): number | null => {
    if (value === null || value === undefined || value === '') return null;
    const ms = toMs(value);
    if (ms === null) throw badRequest(field + ' must be a valid date/time');
    return ms;
  };

  // The endpoint used to let an employee rewrite check_out on ANY of their own
  // records — including already-closed sessions and values before check-in or
  // arbitrarily far in the future (inflating overtime / corrupting history).
  // Employees may only close their current OPEN session; the server still
  // validates the timestamp and ordering for every caller.
  if (!isPrivileged) {
    if (before.check_out != null) throw conflict('This attendance session is already closed');
    if (values.check_out == null) throw badRequest('check_out is required');
  }
  if (values.date !== undefined && values.date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(values.date))) {
    throw badRequest('date must be formatted YYYY-MM-DD');
  }
  const checkInMs = values.check_in !== undefined ? parseStamp(values.check_in, 'check_in') : toMs(before.check_in);
  const checkOutMs = values.check_out !== undefined ? parseStamp(values.check_out, 'check_out') : toMs(before.check_out);
  if (checkInMs !== null && checkOutMs !== null && checkOutMs < checkInMs) {
    throw badRequest('check_out cannot be before check_in');
  }
  if (!isPrivileged && checkOutMs !== null && checkOutMs > Date.now() + 5 * 60 * 1000) {
    throw badRequest('check_out cannot be in the future');
  }
  // The correction UI edits minutes, not seconds, and always re-submits both
  // times. Compare minute buckets so merely saving an unchanged record does
  // not clear an approval.
  const sameMinute = (left: unknown, right: unknown): boolean => {
    const a = toMs(left);
    const bTime = toMs(right);
    if (a == null && bTime == null) return true;
    return a != null && bTime != null && Math.floor(a / 60000) === Math.floor(bTime / 60000);
  };
  const punchWindowChanged =
    (values.date !== undefined && String(values.date) !== String(before.date)) ||
    (values.check_in !== undefined && !sameMinute(values.check_in, before.check_in)) ||
    (values.check_out !== undefined && !sameMinute(values.check_out, before.check_out));

  if (punchWindowChanged) {
    values.overtime_status = 'PENDING';
    values.overtime_approved_minutes = null;
    values.overtime_decided_by = null;
    values.overtime_decided_at = null;
    values.overtime_note = null;
  }
  const finalKeys = Object.keys(values);

  // Params: $1 id, $2 org, [$3 profile when non-privileged], values after.
  const valStart = isPrivileged ? 3 : 4;
  const setSql = finalKeys.map((k, i) => `${k} = $${valStart + i}`).join(', ');
  const ownClause = isPrivileged ? '' : ' and profile_id = $3';
  const sql = `update attendance set ${setSql} where id = $1 and organization_id = $2${ownClause} returning ${READABLE}`;
  const { rows } = await query(sql, [
    req.params.id, orgId,
    ...(isPrivileged ? [] : [user.id]),
    ...finalKeys.map(k => values[k]),
  ]);
  if (rows.length === 0) throw notFound('Record not found or not yours');
  const updated = rows[0];

  // A check-out that completes a session may create overtime. Tell the
  // approvers once, at the moment it becomes pending. Editing an already
  // closed session does not re-notify.
  if (before.check_out == null && updated.check_out != null) {
    try {
      const shiftMinutes = await loadShiftMinutes(orgId, updated.profile_id);
      const policy = await loadOvertimePolicy(orgId);
      const minutes = computeOvertimeMinutes({
        checkIn: updated.check_in,
        checkOut: updated.check_out,
        shiftMinutes,
        remarks: updated.remarks,
        policy,
      });
      if (minutes > 0) {
        await notifyOvertimePending({
          orgId,
          record: {
            id: String(updated.id),
            profile_id: updated.profile_id ?? null,
            employee_name: updated.employee_name ?? null,
            date: String(updated.date),
          },
          minutes,
          actorId: req.user!.id,
        });
      }
    } catch (e) {
      console.warn('[attendance] overtime approval notification failed:', e);
    }
  }

  res.json({ data: updated });
}));

/**
 * PATCH /api/attendance/:id/overtime — approve, reject or reopen overtime.
 * ADMIN/HR only.
 *
 * Overtime minutes are always calculated by the server; an approver never
 * supplies the calculated amount. They may approve a smaller payable amount
 * (for example a policy exception), but not more than was worked. Approving
 * freezes overtime_approved_minutes so later shift/policy edits cannot silently
 * change an already-approved figure.
 */
router.patch('/:id/overtime', requireRole(...ADMIN_OR_HR), asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const b = req.body ?? {};
  const status = String(b.status ?? '').toUpperCase();
  if (!['PENDING', 'APPROVED', 'REJECTED'].includes(status)) {
    throw badRequest('status must be PENDING, APPROVED or REJECTED');
  }

  const { rows } = await query(
    `select ${READABLE}, ot.shift_minutes
       from attendance a
       left join lateral (
         select greatest(0, (
           (extract(epoch from (
              coalesce(s.end_time, (nullif(st.value, '')::jsonb ->> 'officeEndTime')::time, time '18:00')
              - coalesce(s.start_time, (nullif(st.value, '')::jsonb ->> 'officeStartTime')::time, time '09:00')
           ))::numeric + 86400) % 86400
         ) / 60) as shift_minutes
           from profiles p
           left join shifts s on s.id = coalesce(
             p.shift_id,
             (select d.id from shifts d where d.organization_id = p.organization_id and d.is_default = true limit 1)
           )
           left join settings st on st.organization_id = p.organization_id and st.key = 'app_config'
          where p.id = a.profile_id and p.organization_id = a.organization_id
       ) ot on true
      where a.id = $1 and a.organization_id = $2
      limit 1`,
    [req.params.id, orgId],
  );
  const record = rows[0];
  if (!record) throw notFound('Attendance record not found');

  const { rows: configRows } = await query<{ value: string | null }>(
    'select value from settings where organization_id = $1 and key = $2 limit 1',
    [orgId, 'app_config'],
  );
  const policy = resolveOvertimePolicy(configRows[0]?.value ?? null);
  const calculated = computeOvertimeMinutes({
    checkIn: record.check_in,
    checkOut: record.check_out,
    shiftMinutes: record.shift_minutes,
    remarks: record.remarks,
    policy,
  });

  let approvedMinutes: number | null = null;
  if (status === 'APPROVED') {
    if (calculated <= 0) throw badRequest('This session has no calculated overtime to approve');
    const requested = b.approvedMinutes === undefined || b.approvedMinutes === null || b.approvedMinutes === ''
      ? calculated
      : Math.trunc(Number(b.approvedMinutes));
    if (!Number.isFinite(requested) || requested < 1 || requested > calculated) {
      throw badRequest(`Approved minutes must be between 1 and ${calculated}`);
    }
    approvedMinutes = requested;
  } else if (status === 'REJECTED') {
    approvedMinutes = 0;
  }

  const note = textField(b.note, 'note', { max: 500 });
  const decided = status !== 'PENDING';
  const { rows: updated } = await query(
    `update attendance
        set overtime_status = $1,
            overtime_approved_minutes = $2,
            overtime_decided_by = $3,
            overtime_decided_at = $4,
            overtime_note = $5
      where id = $6 and organization_id = $7
      returning ${READABLE}`,
    [
      status,
      approvedMinutes,
      decided ? req.user!.id : null,
      decided ? new Date() : null,
      status === 'PENDING' ? null : (note ?? null),
      req.params.id,
      orgId,
    ],
  );

  if (!updated[0]) throw notFound('Attendance record not found');

  // Tell the employee about the decision (in-app only). Reopening is internal
  // and sends nothing.
  if (decided && record.profile_id && record.profile_id !== req.user!.id) {
    try {
      const date = formatNotificationDate(record.date);
      const calculatedAmount = formatOvertimeMinutes(calculated);
      const approvedAmount = formatOvertimeMinutes(approvedMinutes ?? calculated);
      const approver = req.user!.name || 'ADMIN/HR';
      const title = status === 'APPROVED' ? 'Overtime approved' : 'Overtime rejected';
      const message = status === 'APPROVED'
        ? approvedMinutes !== null && approvedMinutes < calculated
          ? `Your overtime for ${date} was approved for ${approvedAmount} (calculated ${calculatedAmount}) by ${approver}.`
          : `Your overtime for ${date} (${approvedAmount}) was approved by ${approver}.`
        : `Your overtime for ${date} (${calculatedAmount}) was not approved by ${approver}.`;
      await createNotificationBatch({
        orgId,
        userIds: [record.profile_id],
        type: 'ATTENDANCE',
        title,
        message,
        priority: 'NORMAL',
        referenceType: 'attendance',
        referenceId: String(record.id),
        actionUrl: 'overtime',
        metadata: {
          kind: status === 'APPROVED' ? 'OVERTIME_APPROVED' : 'OVERTIME_REJECTED',
          overtimeMinutes: calculated,
          approvedMinutes: status === 'APPROVED' ? (approvedMinutes ?? calculated) : 0,
          date: record.date,
        },
        dedupeKey: buildDedupeKey(
          'overtime-decision', record.id, status,
          status === 'APPROVED' ? (approvedMinutes ?? calculated) : 0,
        ),
      });
    } catch (e) {
      console.warn('[attendance] overtime decision notification failed:', e);
    }
  }

  res.json({
    data: {
      ...updated[0],
      overtime_minutes: calculated,
      overtime_decided_by_name: decided ? (req.user!.name ?? null) : null,
    },
  });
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
