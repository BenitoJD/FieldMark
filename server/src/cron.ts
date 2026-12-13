/**
 * Scheduled jobs (node-cron) — ported from the upstream Supabase edge
 * functions (cron-auto-close-sessions, cron-auto-absent,
 * cron-attendance-reminders, cron-review-transitions), minus everything
 * email. All notifications are in-app rows only.
 *
 * TIMEZONE: every date / weekday / time-of-day decision is made in the
 * ORGANIZATION's timezone (organizations.timezone), never in UTC (which is a
 * day behind for +05:30 orgs between 00:00 and 05:30) and never in the
 * server process's local zone. Compare with SQL using (now() at time zone tz).
 */
import cron, { ScheduledTask } from 'node-cron';
import { query, getOrgId } from './db';
import { env } from './env';
import { AUDITED_TABLES } from './auditTables';
import { cleanupRevokedTokens } from './auth';
import { getOrgTimeZone, orgTimeParts, toDateKeyInTimeZone } from './util';
import { buildDedupeKey, createNotificationBatch, pruneNotifications } from './notifications';
import { backfillPingAddresses } from './geocode';
import { pruneDbCache } from './geocoding/cache';

const CLOSED_REMARK = ' [System: Auto-Closed]';
const MAX_TIME_REMARK = ' [System: Max Time Reached]';
const ABSENT_REMARK = '[System: Auto-absent — no check-in recorded]';

function rushHourGuard(orgMinutes: number): boolean {
  // Skip the window when employees typically check in/out — the client-side
  // reconcile + the next tick handle those rows; this avoids racing live
  // punches (upstream convention). Minutes are ORG-LOCAL minutes since midnight.
  const inMorningRush = orgMinutes >= 8 * 60 + 45 && orgMinutes <= 9 * 60 + 30;
  const inEveningRush = orgMinutes >= 17 * 60 + 30 && orgMinutes <= 19 * 60;
  return inMorningRush || inEveningRush;
}

/**
 * Auto-close open sessions:
 *  - past-date sessions (employee never checked out)
 *  - same-day sessions whose shift's auto-close time has passed
 */
export async function autoCloseSessions(): Promise<void> {
  const orgId = await getOrgId();
  const tz = await getOrgTimeZone(orgId);
  const { minutes } = await orgTimeParts(orgId);
  if (rushHourGuard(minutes)) return;
  const today = toDateKeyInTimeZone(new Date(), tz);

  // 1. Past-date open sessions — close them at 23:59 org-local time.
  await query(
    `update attendance a
        set check_out = ((a.date::timestamp + interval '23 hours 59 minutes') at time zone $3),
            remarks = coalesce(a.remarks, '') || $4
      where a.organization_id = $1 and a.check_out is null and a.check_in is not null
        and a.date < $2
      returning a.id`,
    [orgId, today, tz, CLOSED_REMARK],
  );

  // 2. Same-day sessions past their auto-close time (org-local wall clock).
  // shift auto_session_close_time > org default 23:59.
  await query(
    `update attendance a
        set check_out = ((a.date::timestamp + coalesce(s.auto_session_close_time, time '23:59')) at time zone $3),
            remarks = coalesce(a.remarks, '') || $4
       from profiles p
       left join shifts s on s.id = coalesce(p.shift_id, (select id from shifts d where d.organization_id = p.organization_id and d.is_default = true limit 1))
      where a.organization_id = $1
        and a.check_out is null
        and a.check_in is not null
        and a.date = $2
        and a.profile_id = p.id
        and coalesce(s.auto_session_close_time, time '23:59') <= (now() at time zone $3)::time
      returning a.id`,
    [orgId, today, tz, MAX_TIME_REMARK],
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
  const tz = await getOrgTimeZone(orgId);
  const nowParts = await orgTimeParts(orgId);
  const today = toDateKeyInTimeZone(new Date(), tz);

  const cfg = await query(
    `select value from settings where organization_id = $1 and key = 'app_config' limit 1`,
    [orgId],
  );
  let config: any = {};
  try { config = cfg.rows[0]?.value ? JSON.parse(cfg.rows[0].value) : {}; } catch { config = {}; }

  // The Organization settings page writes app_config.autoAbsentEnabled; the old
  // auto_absent_config key was never created by the seed or any route, so the
  // whole job silently no-oped while the toggle looked active.
  const autoAbsentEnabled = config?.autoAbsentEnabled === true;
  if (!autoAbsentEnabled) return;

  const autoAbsentTime = config.autoAbsentTime ?? '10:00';
  // nowParts.hm is the org-local HH:mm — the server's local clock is irrelevant.
  if (nowParts.hm < autoAbsentTime) return;

  // Working day check (org working days, Monday-based names in app_config)
  const workingDays: string[] = config.workingDays ?? ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  if (!workingDays.includes(nowParts.weekday)) return;
  // Per-shift schedules are first-class: an employee on a Mon-Fri shift must
  // not be marked ABSENT on a Saturday the org-level config treats as working.
  const weekdayAbbrev = nowParts.weekday.slice(0, 3).toUpperCase();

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
       )
       and coalesce(
         (select s.working_days from shifts s
           where s.id = coalesce(
             p.shift_id,
             (select d.id from shifts d where d.organization_id = p.organization_id and d.is_default = true limit 1)
           )
           limit 1),
         '{}'::text[]
       ) = '{}'::text[]
       or $4 = any(coalesce(
         (select s.working_days from shifts s
           where s.id = coalesce(
             p.shift_id,
             (select d.id from shifts d where d.organization_id = p.organization_id and d.is_default = true limit 1)
           )
           limit 1),
         '{}'::text[]
       ))`,
    [orgId, today, ABSENT_REMARK, weekdayAbbrev],
  );
}

/**
 * Checkout reminders: in-app nudge for employees still checked out-less
 * within the hour before their shift end on a working day.
 */
export async function attendanceReminders(): Promise<void> {
  const orgId = await getOrgId();
  const tz = await getOrgTimeZone(orgId);
  const today = toDateKeyInTimeZone(new Date(), tz);

  const { rows } = await query(
    `select p.id as profile_id, p.name, s.end_time
     from attendance a
     join profiles p on p.id = a.profile_id
     left join shifts s on s.id = coalesce(p.shift_id, (select id from shifts d where d.organization_id = p.organization_id and d.is_default = true limit 1))
     where a.organization_id = $1 and a.date = $2 and a.check_in is not null and a.check_out is null
       and s.end_time is not null
       and s.end_time - interval '60 minutes' <= (now() at time zone $3)::time
       and s.end_time >= (now() at time zone $3)::time`,
    [orgId, today, tz],
  );

  for (const r of rows) {
    // The dedupe key makes "one reminder per person per day" an atomic
    // guarantee, even when two cron ticks overlap.
    await createNotificationBatch({
      orgId,
      userIds: [r.profile_id],
      type: 'ATTENDANCE',
      title: 'Checkout reminder',
      message: `Hi ${r.name ?? 'there'} — your shift ends at ${String(r.end_time).slice(0, 5)}. Don't forget to check out.`,
      priority: 'NORMAL',
      actionUrl: 'attendance',
      dedupeKey: buildDedupeKey('attendance-reminder', r.profile_id, today),
    });
  }
}

/**
 * Resolve duty-trail places that are still missing a usable address (a provider
 * was down when the ping arrived, or the row predates the geocoder). Small,
 * bounded batches keep the free providers polite; the next tick continues.
 */
export async function backfillPingPlaces(): Promise<void> {
  const orgId = await getOrgId();
  const resolved = await backfillPingAddresses(orgId, 20);
  if (resolved > 0) console.log('[cron] geocode: resolved ' + resolved + ' duty-trail place(s)');
}

/**
 * Review cycle transitions: open cycles whose start_date has arrived, close
 * cycles past their end_date. Notify employees on open.
 */
export async function reviewTransitions(): Promise<void> {
  const orgId = await getOrgId();
  const tz = await getOrgTimeZone(orgId);
  const today = toDateKeyInTimeZone(new Date(), tz);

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
    const { rows: recipients } = await query<{ id: string }>(
      `select id from profiles where organization_id = $1 and status = 'ACTIVE' and role <> 'ADMIN'`,
      [orgId],
    );
    if (recipients.length > 0) {
      await createNotificationBatch({
        orgId,
        userIds: recipients.map((row) => row.id),
        type: 'REVIEW',
        title: `Review cycle open: ${cycle.name}`,
        message: `The review cycle "${cycle.name}" is now open. Submit your self-assessment${cycle.review_end_date ? ` by ${cycle.review_end_date}` : ''}.`,
        priority: 'NORMAL',
        actionUrl: 'performance-review',
        referenceType: 'review_cycle',
        referenceId: String(cycle.id),
        dedupeKey: buildDedupeKey('review-open', cycle.id),
      });
    }
  }

  // Close cycles past their end
  await query(
    `update review_cycles set is_active = false
     where organization_id = $1 and is_active = true and end_date is not null and end_date < $2`,
    [orgId, today],
  );
}

// ── scheduling ──────────────────────────────────────────────────────────────
/**
 * SINGLE-INSTANCE ASSUMPTION: node-cron keeps in-process timers, so these jobs
 * must run on exactly ONE app instance. Running two replicas would duplicate
 * every write and notification. If the deployment ever scales horizontally,
 * move the schedule to an external scheduler (or elect a leader / take a
 * PostgreSQL advisory lock) before enabling cron on extra replicas.
 *
 * Every job is also wrapped with:
 *  - a per-job running flag: an overlapping tick is skipped, never queued
 *  - node-cron's own noOverlap guard (belt and braces)
 *  - jitter, so processes/ticks do not hammer the database in lockstep
 *  - try/catch + logging: one failing job never takes the process down
 */
interface CronJob {
  name: string;
  pattern: string;
  jitterMs: number;
  run: () => Promise<unknown>;
}

const tasks: ScheduledTask[] = [];
const runningJobs = new Set<string>();

function cronErrorMessage(err: unknown): string {
  return err instanceof Error ? (err.stack ?? err.message) : String(err);
}

/** Run one job unless its previous tick is still running (never overlap). */
async function runGuarded(name: string, run: () => Promise<unknown>): Promise<void> {
  if (runningJobs.has(name)) {
    console.warn('[cron] ' + name + ': previous run still in progress — skipping this tick');
    return;
  }
  runningJobs.add(name);
  const startedAt = Date.now();
  try {
    await run();
    const durationMs = Date.now() - startedAt;
    // Only log slow runs — routine ticks would otherwise spam production logs.
    if (durationMs > 10_000) console.log('[cron] ' + name + ' took ' + durationMs + 'ms');
  } catch (err) {
    console.error('[cron] ' + name + ' failed: ' + cronErrorMessage(err));
  } finally {
    runningJobs.delete(name);
  }
}

function withJitter(name: string, jitterMs: number, run: () => Promise<unknown>): () => void {
  return () => {
    const delay = jitterMs > 0 ? Math.floor(Math.random() * jitterMs) : 0;
    if (delay === 0) {
      void runGuarded(name, run);
      return;
    }
    const timer = setTimeout(() => void runGuarded(name, run), delay);
    timer.unref?.();
  };
}

/**
 * Data retention: bound the two highest-volume history tables.
 *  - audit_logs:      AUDIT_RETENTION_DAYS (default 730 days = 2 years; 0 disables)
 *  - location_pings:  PING_RETENTION_DAYS (default 365 days = 1 year; 0 disables)
 * Deletes are batched (LIMIT) so a large backlog can never take a long table
 * lock; the next daily run continues where this one stopped.
 */
const RETENTION_BATCH_SIZE = 100_000;

export async function pruneOldData(): Promise<void> {
  if (env.auditRetentionDays > 0) {
    // 1. Central semantic-event log.
    const { rowCount } = await query(
      `delete from audit_logs
        where id in (
          select id from audit_logs
          where occurred_at < now() - ($1::int * interval '1 day')
          limit ${RETENTION_BATCH_SIZE}
        )`,
      [env.auditRetentionDays],
    );
    // 2. Every per-table audit mirror, same retention window and batch size.
    //    Table names come from the fixed AUDITED_TABLES allowlist (never user
    //    input); an older/broken mirror table is skipped, never fatal.
    let mirrorsDeleted = 0;
    const perTable: string[] = [];
    for (const def of AUDITED_TABLES) {
      const auditTable = def.table + '_audit';
      try {
        const result = await query(
          `delete from ${auditTable}
            where id in (
              select id from ${auditTable}
              where occurred_at < now() - ($1::int * interval '1 day')
              limit ${RETENTION_BATCH_SIZE}
            )`,
          [env.auditRetentionDays],
        );
        const deleted = result.rowCount ?? 0;
        if (deleted > 0) {
          mirrorsDeleted += deleted;
          perTable.push(auditTable + '=' + deleted);
        }
      } catch (err) {
        console.warn(
          '[cron] retention: could not prune ' + auditTable + ': ' +
          (err instanceof Error ? err.message : String(err)),
        );
      }
    }
    console.log(
      '[cron] retention: deleted ' + (rowCount ?? 0) + ' audit_logs row(s) and ' +
      mirrorsDeleted + ' per-table audit row(s) older than ' +
      env.auditRetentionDays + ' days' +
      (perTable.length > 0 ? ' (' + perTable.join(', ') + ')' : ''),
    );
  }
  if (env.pingRetentionDays > 0) {
    const { rowCount } = await query(
      `delete from location_pings
        where id in (
          select id from location_pings
          where captured_at < now() - ($1::int * interval '1 day')
          limit ${RETENTION_BATCH_SIZE}
        )`,
      [env.pingRetentionDays],
    );
    console.log(
      '[cron] retention: deleted ' + (rowCount ?? 0) + ' location_pings row(s) older than ' +
      env.pingRetentionDays + ' days',
    );
  }
  // Expired reverse-geocode cache rows (7-day grace) keep the table small.
  try {
    const prunedCache = await pruneDbCache();
    if (prunedCache > 0) console.log('[cron] retention: deleted ' + prunedCache + ' geocode_cache row(s)');
  } catch (err) {
    console.warn('[cron] retention: could not prune geocode_cache: ' + String(err));
  }
  // In-app notifications: bounded like the other high-volume history tables.
  try {
    await pruneNotifications();
  } catch (err) {
    console.warn(
      '[cron] retention: could not prune notifications: ' +
      (err instanceof Error ? err.message : String(err)),
    );
  }
}

export function startCron(): void {
  const jobs: CronJob[] = [
    {
      name: 'auto-close+reminders',
      pattern: '3-59/5 * * * *', // every 5 min, minute offset 3 (avoid exact :00)
      jitterMs: 10_000,
      run: async () => {
        const results = await Promise.allSettled([autoCloseSessions(), attendanceReminders()]);
        const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failed) throw failed.reason;
      },
    },
    {
      name: 'auto-absent',
      pattern: '* * * * *', // every minute (self-gates on config + time + working day)
      jitterMs: 2_000,
      run: autoAbsent,
    },
    {
      name: 'review-transitions',
      pattern: '5 0 * * *', // daily at 00:05
      jitterMs: 30_000,
      run: reviewTransitions,
    },
    {
      name: 'geocode-backfill',
      pattern: '*/10 * * * *', // every 10 min: heal missing/coarse duty-trail labels
      jitterMs: 20_000,
      run: backfillPingPlaces,
    },
    {
      name: 'revoked-token-cleanup',
      pattern: '17 * * * *', // hourly: prune revoked-token rows already expired
      jitterMs: 15_000,
      run: cleanupRevokedTokens,
    },
    {
      name: 'data-retention',
      pattern: '30 3 * * *', // daily 03:30: audit_logs + *_audit mirrors + location_pings
      jitterMs: 60_000,
      run: pruneOldData,
    },
  ];

  for (const job of jobs) {
    const task = cron.schedule(job.pattern, withJitter(job.name, job.jitterMs, job.run), {
      name: job.name,
      noOverlap: true,
    });
    tasks.push(task);
  }

  console.log(
    '[cron] scheduled: auto-close+reminders (5min), auto-absent (1min), ' +
    'review transitions (daily), revoked-token cleanup (hourly), data retention (daily: ' +
    'audit_logs + ' + AUDITED_TABLES.length + ' *_audit mirrors + location_pings + notifications)',
  );
}

/** Stop every scheduled job (graceful shutdown). Idempotent. */
export async function stopCron(): Promise<void> {
  const pending = tasks.splice(0);
  for (const task of pending) {
    try {
      await task.stop();
    } catch (err) {
      console.error('[cron] failed to stop task: ' + cronErrorMessage(err));
    }
  }
  if (pending.length > 0) console.log('[cron] stopped ' + pending.length + ' scheduled job(s)');
}
