/**
 * Lead verification for the notification write path: dedupe + org gating.
 * Run from the repo root:
 *   cd server && DATABASE_URL=postgres://gracewood:gracewood@localhost:5432/fieldmark_e2e npx tsx ../reports/notifications-platform/verify-write-path.mts
 */
import { query } from '../../server/src/db';
import { createNotificationBatch, getOrgNotificationConfig } from '../../server/src/notifications';
import { buildDedupeKey } from '../../server/src/notificationRules';

const PREFIX = 'LEAD-WP-' + Date.now();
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

const orgId = (await query<{ id: string }>('select id from organizations order by created limit 1')).rows[0].id;
const employee = (await query<{ id: string }>(
  "select id from profiles where organization_id = $1 and status = 'ACTIVE' and role = 'EMPLOYEE' order by email limit 1",
  [orgId],
)).rows[0].id;
const dedupeKey = buildDedupeKey(PREFIX, 'dedupe')!;

await check('WP-01', 'Batch insert with the same dedupe key inserts once', async () => {
  const first = await createNotificationBatch({
    orgId, userIds: [employee], type: 'SYSTEM', title: PREFIX + ' dedupe', dedupeKey,
  });
  assert(first.rows.length === 1, 'first insert count ' + first.rows.length);
  const second = await createNotificationBatch({
    orgId, userIds: [employee], type: 'SYSTEM', title: PREFIX + ' dedupe', dedupeKey,
  });
  assert(second.rows.length === 0, 'second insert must be deduped, got ' + second.rows.length);
  const count = (await query<{ count: number }>(
    'select count(*)::int as count from notifications where user_id = $1 and dedupe_key = $2',
    [employee, dedupeKey],
  )).rows[0].count;
  assert(count === 1, 'db count ' + count);
  return 'rows=1 after 2 calls';
});

await check('WP-02', 'A different dedupe key inserts a second row', async () => {
  const result = await createNotificationBatch({
    orgId, userIds: [employee], type: 'SYSTEM', title: PREFIX + ' dedupe-2',
    dedupeKey: buildDedupeKey(PREFIX, 'dedupe-2'),
  });
  assert(result.rows.length === 1, 'insert count');
  return 'inserted';
});

await check('WP-03', 'No dedupe key means intentional duplicate sends are allowed', async () => {
  const a = await createNotificationBatch({ orgId, userIds: [employee], type: 'SYSTEM', title: PREFIX + ' nodedupe' });
  const b = await createNotificationBatch({ orgId, userIds: [employee], type: 'SYSTEM', title: PREFIX + ' nodedupe' });
  assert(a.rows.length === 1 && b.rows.length === 1, 'both inserted');
  return 'two rows';
});

await check('WP-04', 'Org enabledTypes gates automatic notifications', async () => {
  const original = await getOrgNotificationConfig(orgId);
  await query(
    "insert into settings (organization_id, key, value) values ($1, 'notification_config', $2) on conflict (organization_id, key) do update set value = excluded.value",
    [orgId, JSON.stringify({ enabledTypes: [], quietHours: null })],
  );
  const skipped = await createNotificationBatch({
    orgId, userIds: [employee], type: 'ANNOUNCEMENT', title: PREFIX + ' gated',
  });
  assert(skipped.rows.length === 0 && skipped.skippedByConfig, 'expected gating');
  // Admin sends deliberately bypass the org toggles.
  const adminSend = await createNotificationBatch({
    orgId, userIds: [employee], type: 'ANNOUNCEMENT', title: PREFIX + ' gated-admin', respectOrgConfig: false,
  });
  assert(adminSend.rows.length === 1, 'admin send bypass');
  await query(
    "update settings set value = $2 where organization_id = $1 and key = 'notification_config'",
    [orgId, JSON.stringify(original)],
  );
  return 'automatic skipped, explicit delivered';
});

await check('WP-05', 'Dedupe is scoped per recipient', async () => {
  const two = (await query<{ id: string }>(
    "select id from profiles where organization_id = $1 and status = 'ACTIVE' and role = 'EMPLOYEE' order by email limit 2",
    [orgId],
  )).rows;
  assert(two.length === 2, 'need two employees');
  const key = buildDedupeKey(PREFIX, 'multi');
  const result = await createNotificationBatch({
    orgId, userIds: two.map((r) => r.id), type: 'SYSTEM', title: PREFIX + ' multi', dedupeKey: key,
  });
  assert(result.rows.length === 2, 'one row per recipient, got ' + result.rows.length);
  return 'two recipients, one row each';
});

// cleanup
await query("delete from notifications where title like $1", [PREFIX + '%']);
await query("delete from notifications where title = any($1::text[])", [[PREFIX + ' dedupe', PREFIX + ' dedupe-2', PREFIX + ' nodedupe', PREFIX + ' gated', PREFIX + ' gated-admin', PREFIX + ' multi']]);
console.log('\n== write-path verification: ' + (rows.length - failures) + '/' + rows.length + ' passed, ' + failures + ' failed ==');
const fs = await import('fs');
fs.mkdirSync('reports/notifications-platform', { recursive: true });
fs.writeFileSync('reports/notifications-platform/results-write-path.json', JSON.stringify({ counts: { total: rows.length, pass: rows.length - failures, fail: failures }, results: rows }, null, 1));
process.exit(failures === 0 ? 0 : 1);
