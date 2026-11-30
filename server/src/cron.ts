/**
 * Scheduled jobs (node-cron) — ported from the upstream Supabase edge
 * functions (cron-auto-close-sessions, cron-auto-absent,
 * cron-attendance-reminders, cron-review-transitions), minus everything
 * email. All notifications are in-app rows only.
 */
import cron from 'node-cron';
import { query, getOrgId } from './db';

const CLOSED_REMARK = ' [System: Auto-Closed]';
const MAX_TIME_REMARK = ' [System: Max Time Reached]';
const ABSENT_REMARK = '[System: Auto-absent — no check-in recorded]';

function rushHourGuard(): boolean {
  // Skip the window when employees typically check in/out — the client-side
  // reconcile + the next tick handle those rows; this avoids racing live
  // punches (upstream convention).
  const now = new Date();
  const minutes = now.getHours() * 60 + now.getMinutes();
  const inMorningRush = minutes >= 8 * 60 + 45 && minutes <= 9 * 60 + 30;
  const inEveningRush = minutes >= 17 * 60 + 30 && minutes <= 19 * 60;
  return inMorningRush || inEveningRush;
}

function todayYMD(): string {
  return new Date().toISOString().split('T')[0];
}

/**
 * Auto-close open sessions:
 *  - past-date sessions (employee never checked out)
 *  - same-day sessions whose shift's auto-close time has passed
 */
export async function autoCloseSessions(): Promise<void> {
  if (rushHourGuard()) return;
  const orgId = await getOrgId();
  const today = todayYMD();

  // 1. Past-date open sessions
  await query(
    `update attendance a set check_out = (a.date::timestamptz + interval '23 hours 59 minutes'),
        remarks = coalesce(a.remarks, '') || $3
     where a.organization_id = $1 and a.check_out is null and a.date < $2
     returning a.id`,
    [orgId, today, CLOSED_REMARK],
  );

  // 2. Same-day sessions past their auto-close time
  // shift auto_session_close_time > org app_config.officeEndTime-ish default 23:59.
  // Resolve per-record via its employee's shift; simplest correct approach:
  // close those whose effective close time (shift of the profile, fallback
  // default shift, fallback 23:59) is before now.
  await query(
    `update attendance a set check_out = (a.date::timestamptz
        + (extract(hour from coalesce(s.auto_session_close_time, time '23:59')) * 60
           + extract(minute from coalesce(s.auto_session_close_time, time '23:59'))) * interval '1 minute'),
        remarks = coalesce(a.remarks, '') || $3
     from profiles p
     left join shifts s on s.id = coalesce(p.shift_id, (select id from shifts d where d.organization_id = p.organization_id and d.is_default = true limit 1))
     where a.organization_id = $1
       and a.check_out is null
       and a.date = $2
       and a.profile_id = p.id
       and (a.date::timestamptz + (extract(hour from coalesce(s.auto_session_close_time, time '23:59')) * 60
           + extract(minute from coalesce(s.auto_session_close_time, time '23:59'))) * interval '1 minute') < now()
     returning a.id`,
    [orgId, today, MAX_TIME_REMARK],
  );
}

/**
 * Auto-absent: on working days, after the configured auto-absent time, mark
 * employees ABSENT when they have no attendance record for today — unless
 * they are on approved leave or the day is a holiday. ADMIN/HR are skipped
 * (same as upstream).
 */
export async function autoAbsent(): Promise<void> {
  const orgId = await getOrgId();
  const today = todayYMD();

  const cfg = await query(
    `select value from settings where organization_id = $1 and key = 'app_config' limit 1`,
    [orgId],
  );
  let config: any = {};
  try { config = cfg.rows[0]?.value ? JSON.parse(cfg.rows[0].value) : {}; } catch { config = {}; }

  const enabled = await query(
    `select value from settings where organization_id = $1 and key = 'auto_absent_config' limit 1`,
    [orgId],
  );
  const autoAbsentEnabled = enabled.rows[0]?.value ? JSON.parse(enabled.rows[0].value)?.enabled !== false : false;
  if (!autoAbsentEnabled) return;

  const autoAbsentTime = config.autoAbsentTime ?? '10:00';
  const now = new Date();
  const nowHM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  if (nowHM < autoAbsentTime) return;

  // Working day check (org working days, Monday-based names in app_config)
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const todayName = dayNames[now.getDay()];
  const workingDays: string[] = config.workingDays ?? ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  if (!workingDays.includes(todayName)) return;

  // Holiday check
  const holiday = await query(
    `select value from settings where organization_id = $1 and key = 'holidays' limit 1`,
    [orgId],
  );
  if (holiday.rows[0]?.value) {
    try {
      const holidays = JSON.parse(holiday.rows[0].value);
      if (Array.isArray(holidays) && holidays.some((h: any) => h.date === today)) return;
    } catch { /* ignore malformed holiday list */ }
  }

  // Insert ABSENT for employees without a record today and not on approved leave
  await query(
    `insert into attendance (organization_id, profile_id, employee_id, employee_name, date, status, remarks)
     select $1, p.id, p.id, p.name, $2, 'ABSENT', $3
     from profiles p
     where p.organization_id = $1
       and p.status = 'ACTIVE'
       and p.role not in ('ADMIN', 'HR')
       and p.employee_id is not null
       and not exists (select 1 from attendance a where a.organization_id = $1 and a.profile_id = p.id and a.date = $2)
       and not exists (
         select 1 from leaves l
         where l.organization_id = $1 and l.employee_id = p.id::text
           and l.status = 'APPROVED' and l.start_date <= $2 and l.end_date >= $2
       )`,
    [orgId, today, ABSENT_REMARK],
  );
}

/**
 * Checkout reminders: in-app nudge for employees still checked out-less
 * within the hour before their shift end on a working day.
 */
export async function attendanceReminders(): Promise<void> {
  const orgId = await getOrgId();
  const today = todayYMD();

  const { rows } = await query(
    `select p.id as profile_id, p.name, s.end_time
     from attendance a
     join profiles p on p.id = a.profile_id
     left join shifts s on s.id = coalesce(p.shift_id, (select id from shifts d where d.organization_id = p.organization_id and d.is_default = true limit 1))
     where a.organization_id = $1 and a.date = $2 and a.check_in is not null and a.check_out is null
       and s.end_time is not null
       and s.end_time - interval '60 minutes' <= now()::time
       and s.end_time >= now()::time`,
    [orgId, today],
  );

  for (const r of rows) {
    // One reminder per person per day: skip if one exists already
    const existing = await query(
      `select 1 from notifications
       where organization_id = $1 and user_id = $2 and type = 'ATTENDANCE'
         and title like 'Checkout reminder%' and created::date = $3::date limit 1`,
      [orgId, r.profile_id, today],
    );
    if (existing.rows.length > 0) continue;
    await query(
      `insert into notifications (organization_id, user_id, type, title, message, priority)
       values ($1, $2, 'ATTENDANCE', $3, $4, 'NORMAL')`,
      [orgId, r.profile_id,
       'Checkout reminder',
       `Hi ${r.name ?? 'there'} — your shift ends at ${String(r.end_time).slice(0, 5)}. Don't forget to check out.`],
    );
  }
}

/**
 * Review cycle transitions: open cycles whose start_date has arrived, close
 * cycles past their end_date. Notify employees on open.
 */
export async function reviewTransitions(): Promise<void> {
  const orgId = await getOrgId();
  const today = todayYMD();

  // Open cycles
  const { rows: toOpen } = await query(
    `select id, name, review_end_date from review_cycles
     where organization_id = $1 and is_active = false
       and start_date is not null and start_date <= $2
       and (end_date is null or end_date >= $2)`,
    [orgId, today],
  );
  for (const cycle of toOpen) {
    await query('update review_cycles set is_active = true where id = $1', [cycle.id]);
    await query(
      `insert into notifications (organization_id, user_id, type, title, message, priority)
       select organization_id, id, 'REVIEW', $3, $4, 'NORMAL' from profiles
       where organization_id = $1 and status = 'ACTIVE' and role <> 'ADMIN'`,
      [orgId, cycle.id, `Review cycle open: ${cycle.name}`,
       `The review cycle "${cycle.name}" is now open. Submit your self-assessment${cycle.review_end_date ? ` by ${cycle.review_end_date}` : ''}.`],
    );
  }

  // Close cycles past their end
  await query(
    `update review_cycles set is_active = false
     where organization_id = $1 and is_active = true and end_date is not null and end_date < $2`,
    [orgId, today],
  );
}

export function startCron(): void {
  // Every 5 minutes, at minute 3 offset like upstream (avoid exact :00)
  cron.schedule('3-59/5 * * * *', () => {
    autoCloseSessions().catch(e => console.error('[cron] autoCloseSessions:', e));
    attendanceReminders().catch(e => console.error('[cron] attendanceReminders:', e));
  });

  // Every minute (cheap; the job self-gates on config + time + working day)
  cron.schedule('* * * * *', () => {
    autoAbsent().catch(e => console.error('[cron] autoAbsent:', e));
  });

  // Daily at 00:05
  cron.schedule('5 0 * * *', () => {
    reviewTransitions().catch(e => console.error('[cron] reviewTransitions:', e));
  });

  console.log('[cron] scheduled: auto-close+reminders (5min), auto-absent (1min), review transitions (daily)');
}
