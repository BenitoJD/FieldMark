/**
 * Lead verification for cron-driven notifications: checkout reminders respect
 * org type toggles and never duplicate across overlapping ticks.
 * Run from repo root:
 *   DATABASE_URL=postgres://gracewood:gracewood@localhost:5432/fieldmark_e2e ./server/node_modules/.bin/tsx reports/notifications-platform/verify-cron.mts
 */
import { query, getOrgId } from '../../server/src/db';
import { attendanceReminders } from '../../server/src/cron';
import { getOrgNotificationConfig } from '../../server/src/notifications';

const rows: Array<{ id: string; status: string; detail?: string; error?: string }> = [];
let failures = 0;
async function check(id: string, title: string, fn: () => Promise<string | void>) {
  try {
    const detail = await fn();
    rows.push({ id, status: 'PASS', detail: detail || undefined });
    console.log('PASS ' + id + ' ' + title + (detail ? ' — ' + detail : ''));
  } catch (e) {
    failures++;
    rows.push({ id, status: 'FAIL', error: e instanceof Error ? e.message : String(e) });
    console.log('FAIL ' + id + ' ' + title + ' :: ' + (e instanceof Error ? e.message : e));
  }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }

const orgId = await getOrgId();
const tz = ((await query<{ timezone: string | null }>('select timezone from organizations where id = $1', [orgId])).rows[0]?.timezone) || 'UTC';
const employee = (await query<{ id: string; shift_id: string | null }>(
  "select id, shift_id from profiles where organization_id = $1 and email like 'zzot-%' order by email limit 1",
  [orgId],
)).rows[0];
const originalShiftId = employee?.shift_id ?? null;
const today = (await query<{ today: string }>(
  `select to_char(now() at time zone $1, 'YYYY-MM-DD') as today`,
  [tz],
)).rows[0].today;
const endTime = (await query<{ end: string }>(
  `select to_char((now() at time zone $1) + interval '30 minutes', 'HH24:MI') as end`,
  [tz],
)).rows[0].end;
const shiftId = (await query<{ id: string }>(
  `insert into shifts (organization_id, name, start_time, end_time, is_default, working_days)
   values ($1, 'LEAD-CRON-VERIFY', '00:00', $2, false, array['MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY','SUNDAY'])
   returning id`,
  [orgId, endTime],
)).rows[0].id;
const attendanceId = (await query<{ id: string }>(
  `insert into attendance (organization_id, profile_id, employee_id, employee_name, date, check_in, status)
   values ($1, $2::uuid, $3::text, 'Cron Verify', $4::date, now() - interval '2 hours', 'PRESENT') returning id`,
  [orgId, employee.id, employee.id, today],
)).rows[0].id;

const originalConfig = await getOrgNotificationConfig(orgId);
const countReminders = async () => Number((await query<{ count: number }>(
  "select count(*)::int as count from notifications where user_id = $1 and title = 'Checkout reminder' and created > now() - interval '5 minutes'",
  [employee.id],
)).rows[0].count);

try {
  await query('update profiles set shift_id = $2 where id = $1', [employee.id, shiftId]);

  await check('CR-01', 'Checkout reminder creates exactly one notification for the employee', async () => {
    await query("delete from notifications where user_id = $1 and title = 'Checkout reminder'", [employee.id]);
    await attendanceReminders();
    const count = await countReminders();
    assert(count === 1, 'expected 1 reminder, got ' + count);
    const dedupe = (await query<{ dedupe_key: string; action_url: string }>(
      "select dedupe_key, action_url from notifications where user_id = $1 and title = 'Checkout reminder' limit 1",
      [employee.id],
    )).rows[0];
    assert(dedupe.dedupe_key && dedupe.dedupe_key.startsWith('attendance-reminder:'), 'dedupe key: ' + dedupe.dedupe_key);
    assert(dedupe.action_url === 'attendance', 'action url: ' + dedupe.action_url);
    return dedupe.dedupe_key;
  });

  await check('CR-02', 'Repeated cron tick does not duplicate the reminder', async () => {
    await attendanceReminders();
    await attendanceReminders();
    const count = await countReminders();
    assert(count === 1, 'expected 1 reminder after 3 ticks, got ' + count);
    return 'still 1';
  });

  await check('CR-03', 'Org ATTENDANCE type toggle suppresses the reminder', async () => {
    await query(
      "update settings set value = $2 where organization_id = $1 and key = 'notification_config'",
      [orgId, JSON.stringify({ enabledTypes: ['SYSTEM'], quietHours: null })],
    );
    await query("delete from notifications where user_id = $1 and title = 'Checkout reminder'", [employee.id]);
    await attendanceReminders();
    const count = await countReminders();
    assert(count === 0, 'expected 0 reminders when ATTENDANCE disabled, got ' + count);
    await query(
      "update settings set value = $2 where organization_id = $1 and key = 'notification_config'",
      [orgId, JSON.stringify(originalConfig)],
    );
    return 'gated off';
  });
} finally {
  await query("delete from notifications where user_id = $1 and title = 'Checkout reminder'", [employee.id]);
  await query('delete from attendance where id = $1', [attendanceId]);
  await query('update profiles set shift_id = $2 where id = $1', [employee.id, originalShiftId]);
  await query('delete from shifts where id = $1', [shiftId]);
  await query(
    "update settings set value = $2 where organization_id = $1 and key = 'notification_config'",
    [orgId, JSON.stringify(originalConfig)],
  );
}

console.log('\n== cron notification verification: ' + (rows.length - failures) + '/' + rows.length + ' passed, ' + failures + ' failed ==');
const fs = await import('fs');
fs.mkdirSync('reports/notifications-platform', { recursive: true });
fs.writeFileSync('reports/notifications-platform/results-cron.json', JSON.stringify({ counts: { total: rows.length, pass: rows.length - failures, fail: failures }, results: rows }, null, 1));
process.exit(failures === 0 ? 0 : 1);
