'use strict';
/**
 * spec-api.cjs — API contract + security matrix for the notification platform.
 * Source of truth: docs/NOTIFICATIONS.md §4/§7/§8.
 *
 * Run standalone:
 *   NODE_PATH=$HOME/.local/lib/node_modules node reports/e2e/notifications/spec-api.cjs
 * Filter: ONLY=NT-API-0 node ...
 */
const L = require('./lib.cjs');
const F = require('./fixtures.cjs');

const ID = 'api';
const TITLE = 'API contract & security matrix';
const TAG = 'api';

// ── local helpers ────────────────────────────────────────────────────────────
function dtoKeys() {
  return ['id', 'organization_id', 'user_id', 'type', 'title', 'message', 'is_read', 'read_at', 'priority', 'reference_id', 'reference_type', 'action_url', 'metadata', 'created', 'updated'];
}
function assertDto(dto, label) {
  L.assert(dto && typeof dto === 'object', (label || 'DTO') + ' not an object: ' + JSON.stringify(dto).slice(0, 200));
  for (const k of dtoKeys()) L.assert(k in dto, (label || 'DTO') + ' missing field ' + k + ': ' + JSON.stringify(dto).slice(0, 300));
  L.assertMatch(dto.id, /^[0-9a-f-]{36}$/i, 'id uuid');
  L.assertMatch(dto.user_id, /^[0-9a-f-]{36}$/i, 'user_id uuid');
  L.assertMatch(dto.type, /^(ANNOUNCEMENT|LEAVE|ATTENDANCE|REVIEW|SYSTEM|NEW_REGISTRATION|UPGRADE_REQUEST)$/, 'type allowlist');
  L.assertMatch(dto.priority, /^(LOW|NORMAL|HIGH|URGENT)$/, 'priority allowlist');
  L.assert(typeof dto.is_read === 'boolean', 'is_read boolean');
  L.assert(dto.read_at === null || typeof dto.read_at === 'string', 'read_at null|string');
  L.assert(typeof dto.title === 'string' && dto.title.length > 0, 'title string');
  L.assert(typeof dto.created === 'string' && !Number.isNaN(Date.parse(dto.created)), 'created timestamp');
}
function assertPage(page, label) {
  L.assert(page && typeof page === 'object', (label || 'page') + ' missing');
  L.assert('nextCursor' in page, 'page.nextCursor present');
  L.assert(typeof page.hasMore === 'boolean', 'page.hasMore boolean');
  L.assert(typeof page.limit === 'number', 'page.limit number');
  if (page.hasMore) L.assert(typeof page.nextCursor === 'string' && page.nextCursor.length > 0, 'nextCursor present when hasMore');
  else L.assert(page.nextCursor === null, 'nextCursor null when !hasMore');
}
function queryString(params) {
  const parts = Object.entries(params).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
  return parts.length ? '?' + parts.join('&') : '';
}
async function listRaw(user, params) { return L.api('/api/notifications' + queryString(params), { as: user }); }

// ── spec body ────────────────────────────────────────────────────────────────
async function runPart1({ suite }) {
  // ═══════════════════════════════════════════════════════════════════════
  // 1. AUTH MATRIX — every endpoint requires a bearer token
  // ═══════════════════════════════════════════════════════════════════════
  await suite.t('NT-API-01', 'All notification endpoints reject unauthenticated requests with 401', async (t) => {
    const probes = [
      ['GET', '/api/notifications'], ['GET', '/api/notifications/unread-count'],
      ['GET', '/api/notifications/counts'], ['GET', '/api/notifications/stats'],
      ['GET', '/api/notifications/preferences'], ['PUT', '/api/notifications/preferences'],
      ['POST', '/api/notifications'], ['POST', '/api/notifications/bulk'],
      ['POST', '/api/notifications/read-all'],
      ['PATCH', '/api/notifications/00000000-0000-4000-8000-000000000000'],
      ['DELETE', '/api/notifications/00000000-0000-4000-8000-000000000000'],
      ['DELETE', '/api/notifications?scope=mine'],
      ['GET', '/api/notifications/stream'],
      ['GET', '/api/settings/user-prefs/notification'],
    ];
    const bad = [];
    for (const [method, path] of probes) {
      const res = await L.api(path, { method, body: method === 'GET' || method === 'DELETE' ? undefined : {} });
      if (res.status !== 401) bad.push(method + ' ' + path + ' -> ' + res.status);
    }
    t.evidence.push(JSON.stringify(bad));
    L.assertEq(bad.length, 0, 'expected all 401; deviations: ' + bad.join('; '));
    const forged = await L.api('/api/notifications', { headers: { Authorization: 'Bearer not-a-real-token' } });
    L.assertEq(forged.status, 401, 'forged token -> 401');
    const basic = await L.api('/api/notifications', { headers: { Authorization: 'Basic YWRtaW46YWRtaW4=' } });
    L.assertEq(basic.status, 401, 'basic auth -> 401');
  });

  await suite.t('NT-API-02', 'Admin/HR endpoints are role-guarded (stats, all=1, send, bulk, scope=all)', async (t) => {
    for (const role of ['EMPLOYEE', 'MANAGER']) {
      L.assertEq((await F.stats(role)).status, 403, role + ' GET stats -> 403');
      L.assertEq((await listRaw(role, { all: 1 })).status, 403, role + ' ?all=1 -> 403');
      L.assertEq((await F.makeNotification({ as: role, to: 'EMPLOYEE', title: F.title('guard-' + role) })).status, 403, role + ' POST send -> 403');
      L.assertEq((await F.bulkNotification([L.userId('EMPLOYEE')], { as: role, title: F.title('guard-bulk-' + role) })).status, 403, role + ' POST bulk -> 403');
      L.assertEq((await L.api('/api/notifications?scope=all', { method: 'DELETE', as: role })).status, 403, role + ' DELETE scope=all -> 403');
      L.assertEq((await L.api('/api/notifications?all=1', { method: 'DELETE', as: role })).status, 403, role + ' legacy DELETE ?all=1 -> 403');
    }
    L.assertNotEq((await F.stats('HR')).status, 403, 'HR stats not forbidden');
    L.assertNotEq((await listRaw('HR', { all: 1 })).status, 403, 'HR all=1 not forbidden');
    const hrSend = await F.makeNotification({ as: 'HR', to: 'EMPLOYEE', title: F.title('hr-send') });
    L.assertEq(hrSend.status, 201, 'HR can send notifications');
  });

  // ═══════════════════════════════════════════════════════════════════════
  // 2. DTO SHAPE + LIST CONTRACT
  // ═══════════════════════════════════════════════════════════════════════
  await suite.t('NT-API-03', 'GET /notifications returns documented envelope and complete DTO', async (t) => {
    const created = await F.makeNotification({ to: 'EMPLOYEE', title: F.title('dto-shape'), message: 'dto message', priority: 'HIGH', type: 'SYSTEM' });
    L.assertEq(created.status, 201, 'fixture create');
    const res = await F.list('EMPLOYEE', { q: F.title('dto-shape') });
    L.assertEq(res.status, 200, 'GET list');
    L.assertArray(res.body.data, 'data array');
    L.assertEq(res.body.data.length, 1, 'exactly our fixture matches q');
    assertPage(res.body.page, 'page');
    L.assertNumber(res.body.unreadCount, 'unreadCount number');
    L.assertNumber(res.body.total, 'total number');
    assertDto(res.body.data[0], 'row');
    L.assertEq(res.body.data[0].priority, 'HIGH', 'priority round-trip');
    L.assertEq(res.body.data[0].message, 'dto message', 'message round-trip');
    L.assertEq(res.body.data[0].is_read, false, 'new notification unread');
    L.assertEq(res.body.data[0].read_at, null, 'new notification read_at null');
  });

  await suite.t('NT-API-04', 'GET /notifications default limit is 20 and page.limit echoes it', async (t) => {
    await F.seedInbox('EMPLOYEE2', 3, 'limit-default');
    const res = await F.list('EMPLOYEE2', { q: F.title('limit-default') });
    L.assertEq(res.status, 200, 'status');
    L.assertEq(res.body.page.limit, 20, 'default limit 20');
    L.assert(res.body.data.length <= 20, 'rows <= 20');
    assertPage(res.body.page, 'page');
  });

  // ═══════════════════════════════════════════════════════════════════════
  // 3. PAGINATION / CURSOR
  // ═══════════════════════════════════════════════════════════════════════
  await suite.t('NT-API-05', 'Cursor pagination: 25 rows over 3 pages, ordered, no overlap, terminal page', async (t) => {
    const tag = F.title('page-' + Math.random().toString(36).slice(2, 6));
    const created = [];
    for (let i = 0; i < 25; i++) {
      const r = await F.makeNotification({ to: 'EMPLOYEE', title: tag + '-' + String(i).padStart(3, '0'), type: 'SYSTEM' });
      L.assertEq(r.status, 201, 'seed ' + i);
      created.push(r.body.data.id);
      await L.sleep(6);
    }
    const seen = [];
    let cursor = null; let pages = 0; let lastCreated = null;
    do {
      const res = await listRaw('EMPLOYEE', { q: tag, limit: 10, cursor: cursor || undefined });
      L.assertEq(res.status, 200, 'page ' + pages + ' status');
      assertPage(res.body.page, 'page ' + pages);
      L.assertEq(res.body.page.limit, 10, 'page.limit 10');
      for (const row of res.body.data) {
        seen.push(row.id);
        L.assert(!lastCreated || row.created <= lastCreated, 'created desc ordering (prev ' + lastCreated + ' new ' + row.created + ')');
        lastCreated = row.created;
      }
      L.assertEq(res.body.total, 25, 'total = filter count');
      cursor = res.body.page.nextCursor;
      pages++;
      L.assert(pages <= 4, 'pagination terminates');
    } while (cursor);
    L.assertEq(pages, 3, '3 pages of 10/10/5');
    L.assertEq(seen.length, 25, '25 rows across pages');
    L.assertEq(new Set(seen).size, 25, 'no duplicate ids across pages');
    L.assertDeepEq([...seen].sort(), [...created].sort(), 'all created rows returned exactly once');
  });

  await suite.t('NT-API-06', 'Cursor pagination terminal page has hasMore=false and nextCursor=null', async (t) => {
    const tag = F.title('page-term');
    for (let i = 0; i < 3; i++) await F.makeNotification({ to: 'EMPLOYEE2', title: tag + '-' + i });
    const first = await listRaw('EMPLOYEE2', { q: tag, limit: 2 });
    L.assertEq(first.body.page.hasMore, true, 'first page hasMore');
    const second = await listRaw('EMPLOYEE2', { q: tag, limit: 2, cursor: first.body.page.nextCursor });
    L.assertEq(second.status, 200, 'second page status');
    L.assertEq(second.body.data.length, 1, 'remaining row');
    L.assertEq(second.body.page.hasMore, false, 'terminal hasMore false');
    L.assertEq(second.body.page.nextCursor, null, 'terminal nextCursor null');
  });

  await suite.t('NT-API-07', 'Invalid cursors are rejected with 400 (garbage, malformed, bad date, bad uuid)', async (t) => {
    const bad = [
      'not-a-cursor',
      '!!!',
      Buffer.from('garbage').toString('base64url'),
      Buffer.from('no-separator').toString('base64url'),
      Buffer.from('2026-01-01T00:00:00.000Z|not-a-uuid').toString('base64url'),
      Buffer.from('not-a-date|' + L.userId('EMPLOYEE')).toString('base64url'),
    ];
    for (const cursor of bad) {
      const res = await listRaw('EMPLOYEE', { cursor });
      L.assertEq(res.status, 400, 'cursor ' + JSON.stringify(cursor) + ' -> 400 (got ' + res.status + ')');
    }
  });

  await suite.t('NT-API-08', 'limit validation: 0 and non-numeric rejected; >100 rejected or clamped; 1/100 accepted', async (t) => {
    L.assertEq((await listRaw('EMPLOYEE', { limit: 0 })).status, 400, 'limit=0 -> 400');
    const over = await listRaw('EMPLOYEE', { limit: 101 });
    // Contract says "limit 1..100"; implementation may reject or clamp. Both are
    // acceptable; a silent cross-user expansion would not be. Record behaviour.
    const clampOk = over.status === 400 || (over.status === 200 && over.body.page && over.body.page.limit === 100);
    L.assert(clampOk, 'limit=101 -> 400 or clamped to 100 (got ' + over.status + ' ' + JSON.stringify(over.body && over.body.page) + ')');
    t.note = 'limit=101 -> ' + over.status + (over.body && over.body.page ? ' page.limit=' + over.body.page.limit : '');
    L.assertEq((await listRaw('EMPLOYEE', { limit: 'abc' })).status, 400, 'limit=abc -> 400');
    L.assertEq((await listRaw('EMPLOYEE', { limit: 1 })).status, 200, 'limit=1 accepted');
    L.assertEq((await listRaw('EMPLOYEE', { limit: 100 })).status, 200, 'limit=100 accepted');
  });

  // ═══════════════════════════════════════════════════════════════════════
  // 4. FILTERS
  // ═══════════════════════════════════════════════════════════════════════
  await suite.t('NT-API-09', 'type filter returns only the requested allowlisted type; bad type -> 400', async (t) => {
    const tag = F.title('type-filter');
    await F.makeNotification({ to: 'EMPLOYEE', title: tag + '-leave', type: 'LEAVE' });
    await F.makeNotification({ to: 'EMPLOYEE', title: tag + '-system', type: 'SYSTEM' });
    const leave = await listRaw('EMPLOYEE', { q: tag, type: 'LEAVE' });
    L.assertEq(leave.status, 200, 'type=LEAVE status');
    L.assertEq(leave.body.data.length, 1, 'one LEAVE row');
    L.assertEq(leave.body.data[0].type, 'LEAVE', 'type matches');
    const system = await listRaw('EMPLOYEE', { q: tag, type: 'SYSTEM' });
    L.assertEq(system.body.data.length, 1, 'one SYSTEM row');
    L.assertEq(system.body.data[0].type, 'SYSTEM', 'type matches');
    L.assertEq((await listRaw('EMPLOYEE', { type: 'BOGUS' })).status, 400, 'invalid type -> 400');
    L.assertEq((await listRaw('EMPLOYEE', { type: 'leave' })).status, 400, 'lowercase type -> 400');
  });

  await suite.t('NT-API-10', 'unread=1 filter excludes read rows and respects q', async (t) => {
    const tag = F.title('unread-filter');
    const a = await F.makeNotification({ to: 'EMPLOYEE2', title: tag + '-a', type: 'SYSTEM' });
    await F.makeNotification({ to: 'EMPLOYEE2', title: tag + '-b', type: 'SYSTEM' });
    await F.makeNotification({ to: 'EMPLOYEE2', title: tag + '-c', type: 'SYSTEM' });
    L.assertEq((await F.markRead('EMPLOYEE2', a.body.data.id, true)).status, 200, 'mark a read');
    const unread = await listRaw('EMPLOYEE2', { q: tag, unread: 1 });
    L.assertEq(unread.status, 200, 'unread=1 status');
    L.assertEq(unread.body.data.length, 2, '2 unread rows of 3');
    L.assert(unread.body.data.every((n) => n.is_read === false), 'all rows unread');
    L.assertEq(unread.body.total, 2, 'total reflects unread filter');
    const all = await listRaw('EMPLOYEE2', { q: tag });
    L.assertEq(all.body.data.length, 3, 'unfiltered 3 rows');
  });

  await suite.t('NT-API-11', 'q search is case-insensitive over title and message', async (t) => {
    const uniqToken = 'MiXeD' + Math.random().toString(36).slice(2, 8).toUpperCase();
    const tag = F.title('q-search');
    await F.makeNotification({ to: 'EMPLOYEE', title: tag + ' ' + uniqToken + ' in title' });
    await F.makeNotification({ to: 'EMPLOYEE', title: tag + '-msg', message: 'contains ' + uniqToken.toLowerCase() + ' in message' });
    await F.makeNotification({ to: 'EMPLOYEE', title: tag + '-other' });
    const byTitle = await listRaw('EMPLOYEE', { q: uniqToken });
    L.assertEq((byTitle.body.data || []).length, 2, 'title + message rows matched case-insensitively (got ' + (byTitle.body.data || []).length + ')');
    L.assertEq((await listRaw('EMPLOYEE', { q: 'x'.repeat(101) })).status, 400, 'q > 100 chars -> 400');
  });

  await suite.t('NT-API-12', 'q escapes LIKE wildcards % and _ (no wildcard leakage)', async (t) => {
    const uniqSuffix = Math.random().toString(36).slice(2, 8).toUpperCase();
    const tag = F.title('like-escape');
    await F.makeNotification({ to: 'EMPLOYEE', title: tag + ' PCT%' + uniqSuffix });
    await F.makeNotification({ to: 'EMPLOYEE', title: tag + ' PCTq' + uniqSuffix });
    const pct = await listRaw('EMPLOYEE', { q: 'PCT%' + uniqSuffix });
    L.assertEq(pct.status, 200, 'percent query status');
    L.assertEq((pct.body.data || []).length, 1, 'percent is literal in q: expected 1 row, got ' + (pct.body.data || []).length);
    L.assertIncludes(pct.body.data[0].title, 'PCT%', 'matched literal percent row');
    await F.makeNotification({ to: 'EMPLOYEE', title: tag + ' UND_' + uniqSuffix });
    await F.makeNotification({ to: 'EMPLOYEE', title: tag + ' UNDa' + uniqSuffix });
    const und = await listRaw('EMPLOYEE', { q: 'UND_' + uniqSuffix });
    L.assertEq(und.status, 200, 'underscore query status');
    L.assertEq((und.body.data || []).length, 1, 'underscore is literal in q: expected 1 row, got ' + (und.body.data || []).length);
  });

  await suite.t('NT-API-13', 'unread-count shape/count consistency and excludes read rows', async (t) => {
    const res = await F.unreadCount('EMPLOYEE');
    L.assertEq(res.status, 200, 'status');
    L.assertNumber(res.body.count, 'count number');
    L.assert(res.body.byType && typeof res.body.byType === 'object' && !Array.isArray(res.body.byType), 'byType object');
    const sum = Object.values(res.body.byType).reduce((a, b) => a + Number(b || 0), 0);
    L.assertEq(sum, res.body.count, 'byType sums to count');
    for (const v of Object.values(res.body.byType)) L.assertNumber(v, 'byType value number');
    await F.readAll('EMPLOYEE2');
    L.assertEq((await F.unreadCount('EMPLOYEE2')).body.count, 0, 'count 0 after read-all');
    await F.makeNotification({ to: 'EMPLOYEE2', title: F.title('count-bump'), type: 'SYSTEM' });
    L.assertEq((await F.unreadCount('EMPLOYEE2')).body.count, 1, 'count 1 after one new row');
  });

  await suite.t('NT-API-14', 'counts endpoint shape and internal consistency', async (t) => {
    const res = await F.counts('EMPLOYEE');
    L.assertEq(res.status, 200, 'status');
    L.assertNumber(res.body.total, 'total number');
    L.assertNumber(res.body.unread, 'unread number');
    L.assert(res.body.byType && typeof res.body.byType === 'object', 'byType object');
    L.assert(res.body.unreadByType && typeof res.body.unreadByType === 'object', 'unreadByType object');
    const byTypeSum = Object.values(res.body.byType).reduce((a, b) => a + Number(b || 0), 0);
    const unreadByTypeSum = Object.values(res.body.unreadByType).reduce((a, b) => a + Number(b || 0), 0);
    L.assertEq(byTypeSum, res.body.total, 'byType sums to total');
    L.assertEq(unreadByTypeSum, res.body.unread, 'unreadByType sums to unread');
    L.assert(res.body.unread <= res.body.total, 'unread <= total');
    const unread = await F.unreadCount('EMPLOYEE');
    L.assertEq(unread.body.count, res.body.unread, 'counts.unread equals unread-count.count');
  });

  await suite.t('NT-API-15', 'stats endpoint shape: total/unread/today/last7d/byType/recipients', async (t) => {
    const res = await F.stats('ADMIN');
    L.assertEq(res.status, 200, 'status');
    const b = res.body;
    L.assertNumber(b.total, 'total');
    L.assertNumber(b.unread, 'unread');
    L.assertNumber(b.today, 'today');
    L.assertArray(b.last7d, 'last7d array');
    L.assertEq(b.last7d.length, 7, 'last7d has 7 entries');
    for (const d of b.last7d) {
      L.assert(typeof d.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date), 'last7d date format: ' + JSON.stringify(d));
      L.assertNumber(d.count, 'last7d count');
    }
    L.assert(b.byType && typeof b.byType === 'object', 'byType object');
    L.assertNumber(b.recipients, 'recipients');
    L.assert(b.recipients >= 1, 'at least one recipient in org');
    L.assert(b.today >= 1, 'today >= 1 because fixtures were created today');
    L.assert(b.today <= b.total, 'today <= total');
  });
}


// ═══════════════════════════════════════════════════════════════════════════
// 5. ADMIN ORG LOG (all=1)
// ═══════════════════════════════════════════════════════════════════════════
async function runPart2({ suite }) {
  await suite.t('NT-API-16', 'all=1 exposes recipient identity and recipientId filters the org log', async (t) => {
    const tag = F.title('orglog');
    const empFixture = await F.makeNotification({ to: 'EMPLOYEE', title: tag + '-emp' });
    const hrFixture = await F.makeNotification({ to: 'HR', title: tag + '-hr' });
    L.assertEq(empFixture.status, 201, 'emp fixture');
    L.assertEq(hrFixture.status, 201, 'hr fixture');
    const all = await listRaw('ADMIN', { all: 1, q: tag });
    L.assertEq(all.status, 200, 'all=1 status');
    L.assertEq(all.body.data.length, 2, 'both org rows visible');
    for (const row of all.body.data) {
      L.assert(typeof row.recipient_name === 'string' || row.recipient_name === null, 'recipient_name key');
      L.assert('recipient_email' in row, 'recipient_email key');
      L.assert('recipient_role' in row, 'recipient_role key');
    }
    const empRow = all.body.data.find((r) => r.user_id === L.userId('EMPLOYEE'));
    L.assert(empRow, 'employee row present');
    L.assertEq(empRow.recipient_email, L.ROLES.EMPLOYEE, 'recipient_email matches');
    L.assertEq(empRow.recipient_role, 'EMPLOYEE', 'recipient_role matches');
    const filtered = await listRaw('ADMIN', { all: 1, recipientId: L.userId('HR'), q: tag });
    L.assertEq(filtered.status, 200, 'recipientId status');
    L.assertEq(filtered.body.data.length, 1, 'recipientId narrows to HR');
    L.assertEq(filtered.body.data[0].user_id, L.userId('HR'), 'recipientId row user');
    L.assertEq((await listRaw('ADMIN', { all: 1, recipientId: 'not-a-uuid' })).status, 400, 'invalid recipientId -> 400');
    const unknown = await listRaw('ADMIN', { all: 1, recipientId: '00000000-0000-4000-8000-000000000000', q: tag });
    L.assertEq(unknown.status, 200, 'unknown recipientId -> 200');
    L.assertEq(unknown.body.data.length, 0, 'unknown recipientId -> empty');
  });

  await suite.t('NT-API-17', 'all=1 unreadCount is the caller\'s own visible unread count', async (t) => {
    const own = await F.unreadCount('ADMIN');
    const all = await listRaw('ADMIN', { all: 1, limit: 5 });
    L.assertEq(all.status, 200, 'all=1 status');
    L.assertEq(all.body.unreadCount, own.body.count, 'unreadCount while all=1 equals own unread-count');
  });

  await suite.t('NT-API-18', 'Non-admin list never leaks recipient identity fields', async (t) => {
    const res = await F.list('EMPLOYEE');
    L.assertEq(res.status, 200, 'status');
    for (const row of res.body.data) {
      L.assert(!('recipient_name' in row), 'no recipient_name leak');
      L.assert(!('recipient_email' in row), 'no recipient_email leak');
      L.assert(!('recipient_role' in row), 'no recipient_role leak');
      L.assertEq(row.user_id, L.userId('EMPLOYEE'), 'every row belongs to caller');
    }
  });

  // ═══════════════════════════════════════════════════════════════════════
  // 6. SINGLE SEND
  // ═══════════════════════════════════════════════════════════════════════
  await suite.t('NT-API-19', 'POST single send: 201 {data, delivered:1}, DB row with read_at null', async (t) => {
    const title = F.title('send-single');
    const res = await F.makeNotification({ to: 'EMPLOYEE', title, message: 'single body', priority: 'HIGH', type: 'SYSTEM' });
    L.assertEq(res.status, 201, 'status');
    L.assertEq(res.body.delivered, 1, 'delivered 1');
    assertDto(res.body.data, 'created dto');
    L.assertEq(res.body.data.title, title, 'title round-trip');
    L.assertEq(res.body.data.priority, 'HIGH', 'priority round-trip');
    L.assertEq(res.body.data.is_read, false, 'unread');
    L.assertEq(res.body.data.read_at, null, 'read_at null');
    const rows = F.dbByTitle('send-single');
    L.assertEq(rows.length, 1, 'one DB row');
    L.assertEq(rows[0][1], L.userId('EMPLOYEE'), 'DB user_id');
    L.assertEq(rows[0][4], 'f', 'DB is_read false');
    L.assertEq(rows[0][5], '', 'DB read_at null');
  });

  await suite.t('NT-API-20', 'POST single send validation matrix (recipient/type/priority/title/message/json)', async (t) => {
    const uid = L.userId('EMPLOYEE');
    const bad = [
      ['unknown recipient', { user_id: '00000000-0000-4000-8000-000000000000', type: 'SYSTEM', title: F.title('v-unknown') }],
      ['invalid recipient uuid', { user_id: 'abc', type: 'SYSTEM', title: F.title('v-baduuid') }],
      ['missing recipient', { type: 'SYSTEM', title: F.title('v-norecipient') }],
      ['bad type', { user_id: uid, type: 'BOGUS', title: F.title('v-badtype') }],
      ['bad priority', { user_id: uid, type: 'SYSTEM', priority: 'CRITICAL', title: F.title('v-badprio') }],
      ['missing title', { user_id: uid, type: 'SYSTEM' }],
      ['title too long', { user_id: uid, type: 'SYSTEM', title: 'T'.repeat(201) }],
      ['message too long', { user_id: uid, type: 'SYSTEM', title: F.title('v-longmsg'), message: 'm'.repeat(4001) }],
    ];
    for (const [label, body] of bad) {
      const res = await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body });
      L.assertEq(res.status, 400, label + ' -> 400 (got ' + res.status + ' ' + JSON.stringify(res.body).slice(0, 120) + ')');
    }
    const malformed = await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: '{not json' });
    L.assertEq(malformed.status, 400, 'malformed JSON -> 400');
    const leftovers = F.dbCountTitle('v-');
    L.assertEq(leftovers, 0, 'no rows created by rejected sends');
  });

  await suite.t('NT-API-21', 'action_url allowlist: internal routes accepted, unsafe URLs rejected', async (t) => {
    const accepted = ['dashboard', 'notifications', '/dashboard', '#/notifications', 'admin-notifications', 'profile'];
    for (const url of accepted) {
      const res = await F.makeNotification({ to: 'EMPLOYEE', title: F.title('url-ok-' + Math.random().toString(36).slice(2, 6)), action_url: url });
      L.assertEq(res.status, 201, 'accepted action_url ' + JSON.stringify(url));
      L.assert(res.body.data.action_url !== undefined, 'action_url in DTO');
    }
    const rejected = ['javascript:alert(1)', 'https://evil.example/x', '//evil.example', '../etc/passwd', 'not-real-page', 'a'.repeat(201), 'JAVASCRIPT:alert(1)'];
    for (const url of rejected) {
      const res = await F.makeNotification({ to: 'EMPLOYEE', title: F.title('url-bad-' + Math.random().toString(36).slice(2, 6)), action_url: url });
      L.assertEq(res.status, 400, 'rejected action_url ' + JSON.stringify(url) + ' (got ' + res.status + ')');
    }
    const longUrl = await F.makeNotification({ to: 'EMPLOYEE', title: F.title('url-long'), action_url: 'a'.repeat(201) });
    L.assertEq(longUrl.status, 400, 'action_url >200 chars rejected');
  });

  // ═══════════════════════════════════════════════════════════════════════
  // 7. BULK SEND
  // ═══════════════════════════════════════════════════════════════════════
  await suite.t('NT-API-22', 'POST bulk send: 201 delivered n, one DB row per recipient', async (t) => {
    const userIds = [L.userId('EMPLOYEE'), L.userId('EMPLOYEE2'), L.userId('MANAGER')];
    const title = F.title('bulk-ok');
    const res = await F.bulkNotification(userIds, { title, type: 'SYSTEM', priority: 'NORMAL' });
    L.assertEq(res.status, 201, 'status');
    L.assertEq(res.body.delivered, 3, 'delivered 3');
    L.assertArray(res.body.data, 'data array');
    L.assertEq(res.body.data.length, 3, '3 DTOs');
    const rows = F.dbByTitle('bulk-ok');
    L.assertEq(rows.length, 3, '3 DB rows');
    L.assertDeepEq(rows.map((r) => r[1]).sort(), [...userIds].sort(), 'one row per requested user');
    for (const row of res.body.data) assertDto(row, 'bulk dto');
  });

  await suite.t('NT-API-23', 'Bulk validation: unknown recipient atomic 400, empty list, >500 cap, invalid id', async (t) => {
    const uid = L.userId('EMPLOYEE');
    const unknownTitle = F.title('bulk-unknown');
    const unknown = await F.bulkNotification([uid, '00000000-0000-4000-8000-000000000000'], { title: unknownTitle });
    L.assertEq(unknown.status, 400, 'unknown recipient -> 400');
    L.assertIncludes(JSON.stringify(unknown.body), '00000000-0000-4000-8000-000000000000', 'error names the unknown recipient');
    L.assertEq(F.dbCountTitle('bulk-unknown'), 0, 'atomic: no rows inserted for unknown-recipient request');
    L.assertEq((await F.bulkNotification([], { title: F.title('bulk-empty') })).status, 400, 'empty userIds -> 400');
    L.assertEq((await F.bulkNotification(Array(501).fill(uid), { title: F.title('bulk-501') })).status, 400, '501 recipients -> 400');
    L.assertEq((await F.bulkNotification(['abc'], { title: F.title('bulk-badid') })).status, 400, 'non-uuid recipient -> 400');
    L.assertEq(F.dbCountTitle('bulk-501'), 0, 'no rows from >500 request');
  });

  await suite.t('NT-API-24', 'Bulk send dedupes duplicate user ids (one row per user)', async (t) => {
    const uid = L.userId('EMPLOYEE');
    const title = F.title('bulk-dupe');
    const res = await F.bulkNotification([uid, uid, uid], { title });
    L.assertEq(res.status, 201, 'status');
    const rows = F.dbByTitle('bulk-dupe');
    L.assertEq(rows.length, 1, 'one row despite three duplicate ids; delivered=' + res.body.delivered);
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// 8. PATCH READ / UNREAD
// ═══════════════════════════════════════════════════════════════════════════
async function runPart3({ suite }) {
  await suite.t('NT-API-25', 'PATCH read: read_at set, unreadCount returned, unread-count drops', async (t) => {
    const title = F.title('patch-read');
    const created = await F.makeNotification({ to: 'EMPLOYEE', title });
    const id = created.body.data.id;
    const before = (await F.unreadCount('EMPLOYEE')).body.count;
    const res = await F.markRead('EMPLOYEE', id, true);
    L.assertEq(res.status, 200, 'status');
    L.assertEq(res.body.data.is_read, true, 'is_read true');
    L.assert(typeof res.body.data.read_at === 'string', 'read_at timestamp returned');
    L.assertNumber(res.body.unreadCount, 'unreadCount number');
    const after = (await F.unreadCount('EMPLOYEE')).body.count;
    L.assertEq(after, before - 1, 'unread count decreased by one');
    const row = F.dbByTitle('patch-read')[0];
    L.assertEq(row[4], 't', 'DB is_read true');
    L.assert(row[5] && row[5].length > 10, 'DB read_at set: ' + row[5]);
    L.assertEq((await F.markRead('EMPLOYEE', id, false)).status, 200, 'mark unread status');
    const row2 = F.dbByTitle('patch-read')[0];
    L.assertEq(row2[4], 'f', 'DB is_read false after unread');
    L.assertEq(row2[5], '', 'DB read_at cleared');
  });

  await suite.t('NT-API-26', 'PATCH validation: empty body, non-boolean, unknown id, invalid uuid', async (t) => {
    const created = await F.makeNotification({ to: 'EMPLOYEE', title: F.title('patch-val') });
    const id = created.body.data.id;
    L.assertEq((await L.api('/api/notifications/' + id, { method: 'PATCH', as: 'EMPLOYEE', body: {} })).status, 400, 'empty body -> 400');
    L.assertEq((await L.api('/api/notifications/' + id, { method: 'PATCH', as: 'EMPLOYEE', body: { is_read: 'yes' } })).status, 400, 'string is_read -> 400');
    L.assertEq((await L.api('/api/notifications/' + id, { method: 'PATCH', as: 'EMPLOYEE', body: { is_read: 1 } })).status, 400, 'numeric is_read -> 400');
    L.assertEq((await F.markRead('EMPLOYEE', '00000000-0000-4000-8000-000000000000', true)).status, 404, 'unknown id -> 404');
    L.assertEq((await L.api('/api/notifications/not-a-uuid', { method: 'PATCH', as: 'EMPLOYEE', body: { is_read: true } })).status, 400, 'invalid uuid -> 400');
    // malformed JSON
    L.assertEq((await L.api('/api/notifications/' + id, { method: 'PATCH', as: 'EMPLOYEE', body: '{bad' })).status, 400, 'malformed JSON -> 400');
  });

  await suite.t('NT-API-27', 'PATCH authorization: non-owner EMPLOYEE/MANAGER blocked (404), HR/ADMIN allowed', async (t) => {
    const created = await F.makeNotification({ to: 'EMPLOYEE', title: F.title('patch-auth') });
    const id = created.body.data.id;
    for (const role of ['EMPLOYEE2', 'MANAGER']) {
      const res = await F.markRead(role, id, true);
      L.assert([403, 404].includes(res.status), role + ' patching other user -> 403/404 (got ' + res.status + ')');
    }
    L.assertEq(F.dbByTitle('patch-auth')[0][4], 'f', 'row still unread after blocked attempts');
    L.assertEq((await F.markRead('HR', id, true)).status, 200, 'HR may manage org rows');
    L.assertEq((await F.markRead('ADMIN', id, false)).status, 200, 'ADMIN may manage org rows');
  });

  await suite.t('NT-API-28', 'POST read-all marks only caller rows read and returns updated count', async (t) => {
    const other = await F.makeNotification({ to: 'EMPLOYEE2', title: F.title('readall-other') });
    L.assertEq(other.status, 201, 'other fixture');
    await F.makeNotification({ to: 'EMPLOYEE', title: F.title('readall-mine-1') });
    await F.makeNotification({ to: 'EMPLOYEE', title: F.title('readall-mine-2') });
    const unreadBefore = (await F.unreadCount('EMPLOYEE')).body.count;
    L.assert(unreadBefore >= 2, 'precondition unread >= 2');
    const res = await F.readAll('EMPLOYEE');
    L.assertEq(res.status, 200, 'status');
    L.assertEq(res.body.success, true, 'success true');
    L.assertNumber(res.body.updated, 'updated number');
    L.assert(res.body.updated >= 2, 'updated >= our two rows');
    L.assertEq(res.body.unreadCount, 0, 'unreadCount 0');
    L.assertEq((await F.unreadCount('EMPLOYEE')).body.count, 0, 'API unread 0 after read-all');
    L.assertEq(F.dbCount('notifications', 'user_id = ' + L.q(L.userId('EMPLOYEE')) + ' and is_read = false'), 0, 'DB: all caller rows read');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(other.body.data.id) + ' and is_read = false'), 1, 'other user row untouched');
  });

  // ═══════════════════════════════════════════════════════════════════════
  // 9. DELETE SINGLE + BULK SCOPE SAFETY
  // ═══════════════════════════════════════════════════════════════════════
  await suite.t('NT-API-29', 'DELETE single: owner delete removes row; repeat 404; non-owner blocked; admin allowed', async (t) => {
    const own = await F.makeNotification({ to: 'EMPLOYEE', title: F.title('del-own') });
    L.assertEq((await F.del('EMPLOYEE', own.body.data.id)).status, 200, 'owner delete 200');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(own.body.data.id)), 0, 'row gone from DB');
    L.assertEq((await F.del('EMPLOYEE', own.body.data.id)).status, 404, 'second delete 404');
    const other = await F.makeNotification({ to: 'EMPLOYEE2', title: F.title('del-other') });
    L.assertEq((await F.del('EMPLOYEE', other.body.data.id)).status, 404, 'non-owner delete 404');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(other.body.data.id)), 1, 'row survives non-owner delete');
    L.assertEq((await F.del('ADMIN', other.body.data.id)).status, 200, 'admin delete allowed');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(other.body.data.id)), 0, 'admin delete removed row');
    L.assertEq((await F.del('EMPLOYEE', 'not-a-uuid')).status, 400, 'invalid uuid -> 400');
  });

  await suite.t('NT-API-30', 'SAFETY: DELETE with no params deletes only caller rows (scope mine), not org', async (t) => {
    const adminOwn = await F.makeNotification({ to: 'ADMIN', title: F.title('scope-admin-own') });
    const empKeep = await F.makeNotification({ to: 'EMPLOYEE2', title: F.title('scope-keep-emp') });
    const mgrKeep = await F.makeNotification({ to: 'MANAGER', title: F.title('scope-keep-mgr') });
    L.assertEq(adminOwn.status, 201, 'admin fixture');
    L.assertEq(empKeep.status, 201, 'employee fixture');
    L.assertEq(mgrKeep.status, 201, 'manager fixture');
    const res = await L.api('/api/notifications', { method: 'DELETE', as: 'ADMIN' });
    L.assertEq(res.status, 200, 'delete no-params status');
    L.assertEq(res.body.success, true, 'success');
    L.assertEq(res.body.scope, 'mine', 'scope is mine');
    L.assertNumber(res.body.deleted, 'deleted number');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(adminOwn.body.data.id)), 0, 'admin own fixture deleted');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(empKeep.body.data.id)), 1, 'SAFETY: employee fixture survives admin no-param delete');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(mgrKeep.body.data.id)), 1, 'SAFETY: manager fixture survives admin no-param delete');
  });

  await suite.t('NT-API-31', 'DELETE scope=mine and legacy ?mine=1 remove only caller rows; invalid scope 400', async (t) => {
    const a = await F.makeNotification({ to: 'MANAGER', title: F.title('mine-a') });
    await F.makeNotification({ to: 'MANAGER', title: F.title('mine-b') });
    const keep = await F.makeNotification({ to: 'EMPLOYEE', title: F.title('mine-keep') });
    const res = await L.api('/api/notifications?scope=mine', { method: 'DELETE', as: 'MANAGER' });
    L.assertEq(res.status, 200, 'scope=mine status');
    L.assertEq(res.body.scope, 'mine', 'scope mine');
    L.assert(res.body.deleted >= 2, 'deleted >= 2');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(a.body.data.id)), 0, 'manager row deleted');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(keep.body.data.id)), 1, 'employee row kept by manager scope=mine');
    // legacy ?mine=1
    const legacyOwn = await F.makeNotification({ to: 'MANAGER', title: F.title('mine-legacy') });
    const legacyKeep = await F.makeNotification({ to: 'EMPLOYEE2', title: F.title('mine-legacy-keep') });
    const legacy = await L.api('/api/notifications?mine=1', { method: 'DELETE', as: 'MANAGER' });
    L.assertEq(legacy.status, 200, 'legacy ?mine=1 status');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(legacyOwn.body.data.id)), 0, 'legacy ?mine=1 deletes own');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(legacyKeep.body.data.id)), 1, 'legacy ?mine=1 keeps others');
    L.assertEq((await L.api('/api/notifications?scope=bogus', { method: 'DELETE', as: 'ADMIN' })).status, 400, 'invalid scope -> 400');
  });

  await suite.t('NT-API-32', 'DELETE scope=all: ADMIN/HR only, deletes whole org and reports scope organization', async (t) => {
    const emp = await F.makeNotification({ to: 'EMPLOYEE', title: F.title('all-emp') });
    const mgr = await F.makeNotification({ to: 'MANAGER', title: F.title('all-mgr') });
    const hr = await F.makeNotification({ to: 'HR', title: F.title('all-hr') });
    for (const r of [emp, mgr, hr]) L.assertEq(r.status, 201, 'fixture created');
    const res = await L.api('/api/notifications?scope=all', { method: 'DELETE', as: 'HR' });
    L.assertEq(res.status, 200, 'scope=all status');
    L.assertEq(res.body.scope, 'organization', 'scope organization');
    L.assert(res.body.deleted >= 3, 'deleted >= 3');
    for (const [id, label] of [[emp.body.data.id, 'employee'], [mgr.body.data.id, 'manager'], [hr.body.data.id, 'hr']]) {
      L.assertEq(F.dbCount('notifications', 'id = ' + L.q(id)), 0, 'org row deleted: ' + label);
    }
    L.assertEq(F.dbCount('notifications', 'organization_id is not null and title like ' + L.q(F.P + '%')), 0, 'no run fixtures left after org clear');
    // legacy ?all=1 maps to scope=all (ADMIN)
    const legacy = await F.makeNotification({ to: 'EMPLOYEE2', title: F.title('legacy-all') });
    L.assertEq(legacy.status, 201, 'legacy fixture');
    const legacyRes = await L.api('/api/notifications?all=1', { method: 'DELETE', as: 'ADMIN' });
    L.assertEq(legacyRes.status, 200, 'legacy ?all=1 status');
    L.assertEq(legacyRes.body.scope, 'organization', 'legacy ?all=1 scope organization');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(legacy.body.data.id)), 0, 'legacy ?all=1 deleted org rows');
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// 10. PREFERENCES
// ═══════════════════════════════════════════════════════════════════════════
function prefsRow(user) { return L.dbVal('select value::text from settings where key = ' + L.q('user_notif_prefs_' + L.userId(user))); }
async function withPrefs(user, prefs, fn) {
  const before = await F.getPrefs(user);
  try { return await fn(); } finally { await F.putPrefs(user, before.body.prefs || F.DEFAULT_PREFS); }
}
async function withOrgConfig(mutate, fn) {
  const key = 'notification_config';
  const raw = L.dbVal('select value::text from settings where key = ' + L.q(key) + ' limit 1');
  const original = JSON.parse(raw);
  try {
    const next = mutate(JSON.parse(JSON.stringify(original)));
    L.psql('update settings set value = ' + L.q(JSON.stringify(next)) + '::jsonb where key = ' + L.q(key));
    return await fn(original);
  } finally {
    L.psql('update settings set value = ' + L.q(JSON.stringify(original)) + '::jsonb where key = ' + L.q(key));
  }
}
async function createAnnouncement(body) {
  return L.api('/api/announcements', { method: 'POST', as: 'ADMIN', body });
}

async function runPart4({ suite }) {
  await suite.t('NT-API-33', 'Preferences GET returns v2 defaults and org config', async (t) => {
    await withPrefs('EMPLOYEE', null, async () => {
      // reset to documented defaults first
      const put = await F.putPrefs('EMPLOYEE', { mutedTypes: [], quietHours: null, toasts: true });
      L.assertEq(put.status, 200, 'reset prefs');
      const res = await F.getPrefs('EMPLOYEE');
      L.assertEq(res.status, 200, 'GET prefs status');
      L.assertDeepEq(res.body.prefs, { mutedTypes: [], quietHours: null, toasts: true }, 'default prefs');
      L.assert(res.body.org && typeof res.body.org === 'object', 'org key present');
      L.assertArray(res.body.org.enabledTypes, 'org.enabledTypes array');
      L.assert(res.body.org.quietHours === null || res.body.org.quietHours === false || typeof res.body.org.quietHours === 'object', 'org.quietHours null|false|object');
    });
  });

  await suite.t('NT-API-34', 'Preferences PUT round-trips and persists in settings store', async (t) => {
    await withPrefs('EMPLOYEE', null, async () => {
      const prefs = { mutedTypes: ['REVIEW', 'ANNOUNCEMENT'], quietHours: { start: '22:00', end: '06:30' }, toasts: false };
      const put = await F.putPrefs('EMPLOYEE', prefs);
      L.assertEq(put.status, 200, 'PUT status');
      L.assertDeepEq(put.body.prefs, prefs, 'PUT response prefs');
      const get = await F.getPrefs('EMPLOYEE');
      L.assertDeepEq(get.body.prefs, prefs, 'GET round-trip');
      const stored = prefsRow('EMPLOYEE');
      L.assert(stored, 'settings row exists for user');
      const parsed = JSON.parse(stored);
      L.assertDeepEq(parsed.mutedTypes, prefs.mutedTypes, 'stored mutedTypes');
      L.assertDeepEq(parsed.quietHours, prefs.quietHours, 'stored quietHours');
      L.assertEq(parsed.toasts, false, 'stored toasts');
    });
  });

  await suite.t('NT-API-35', 'Preferences PUT validation: bad type, bad HH:MM, bad shapes, bad toasts', async (t) => {
    const cases = [
      ['invalid muted type', { mutedTypes: ['BOGUS'], quietHours: null, toasts: true }],
      ['bad start hour', { mutedTypes: [], quietHours: { start: '25:00', end: '06:00' }, toasts: true }],
      ['bad start format', { mutedTypes: [], quietHours: { start: '9:5', end: '06:00' }, toasts: true }],
      ['bad end format', { mutedTypes: [], quietHours: { start: '22:00', end: 'xx' }, toasts: true }],
      ['quietHours string', { mutedTypes: [], quietHours: 'inherit', toasts: true }],
      ['quietHours number', { mutedTypes: [], quietHours: 5, toasts: true }],
      ['toasts string', { mutedTypes: [], quietHours: null, toasts: 'yes' }],
      ['mutedTypes not array', { mutedTypes: 'LEAVE', quietHours: null, toasts: true }],
    ];
    for (const [label, body] of cases) {
      const res = await F.putPrefs('EMPLOYEE', body);
      L.assertEq(res.status, 400, label + ' -> 400 (got ' + res.status + ')');
    }
    // prefs stayed at a valid documented shape
    const get = await F.getPrefs('EMPLOYEE');
    L.assertEq(get.status, 200, 'prefs still readable after rejected puts');
    L.assertArray(get.body.prefs.mutedTypes, 'mutedTypes still an array');
  });

  await suite.t('NT-API-36', 'Preferences quietHours accepts null, false, cross-midnight and start===end', async (t) => {
    await withPrefs('EMPLOYEE', null, async () => {
      for (const [label, qh] of [['null inherit', null], ['false off', false], ['cross-midnight', { start: '22:00', end: '06:00' }], ['start===end disabled', { start: '09:00', end: '09:00' }]]) {
        const res = await F.putPrefs('EMPLOYEE', { mutedTypes: [], quietHours: qh, toasts: true });
        L.assertEq(res.status, 200, 'accept quietHours ' + label + ' (got ' + res.status + ' ' + JSON.stringify(res.body).slice(0, 120) + ')');
        L.assertDeepEq(res.body.prefs.quietHours, qh, 'quietHours round-trip ' + label);
      }
    });
  });

  await suite.t('NT-API-37', 'Legacy prefs alias shares the store; emailDigestFrequency ignored and dropped', async (t) => {
    await withPrefs('EMPLOYEE', null, async () => {
      const put = await L.api('/api/settings/user-prefs/notification', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: ['LEAVE'], quietHours: null, toasts: true, emailDigestFrequency: 'DAILY' } });
      L.assertEq(put.status, 200, 'legacy PUT status');
      const viaNew = await F.getPrefs('EMPLOYEE');
      L.assertDeepEq(viaNew.body.prefs, { mutedTypes: ['LEAVE'], quietHours: null, toasts: true }, 'new endpoint sees alias write, digest dropped');
      const viaAlias = await L.api('/api/settings/user-prefs/notification', { as: 'EMPLOYEE' });
      L.assertEq(viaAlias.status, 200, 'legacy GET status');
      L.assert(viaAlias.body && 'value' in viaAlias.body, 'legacy GET shape {value}');
      L.assertDeepEq(viaAlias.body.value, { mutedTypes: ['LEAVE'], quietHours: null, toasts: true }, 'alias value matches new store');
      L.assert(!('emailDigestFrequency' in viaAlias.body.value), 'emailDigestFrequency dropped on read');
      const stored = prefsRow('EMPLOYEE');
      L.assert(!String(stored).includes('emailDigestFrequency'), 'digest key not persisted in store');
      // new-endpoint write visible through alias
      await F.putPrefs('EMPLOYEE', { mutedTypes: ['REVIEW'], quietHours: false, toasts: false });
      const aliasAfter = await L.api('/api/settings/user-prefs/notification', { as: 'EMPLOYEE' });
      L.assertDeepEq(aliasAfter.body.value, { mutedTypes: ['REVIEW'], quietHours: false, toasts: false }, 'alias reflects new-endpoint write');
    });
  });

  await suite.t('NT-API-38', 'Muted types are hidden from list/unread/counts but rows remain; include_muted shows them', async (t) => {
    await withPrefs('EMPLOYEE2', null, async () => {
      const tag = F.title('mute-vis');
      const leave = await F.makeNotification({ to: 'EMPLOYEE2', title: tag + '-leave', type: 'LEAVE' });
      const sys = await F.makeNotification({ to: 'EMPLOYEE2', title: tag + '-system', type: 'SYSTEM' });
      L.assertEq(leave.status, 201, 'leave fixture');
      L.assertEq(sys.status, 201, 'system fixture');
      const before = await listRaw('EMPLOYEE2', { q: tag });
      L.assertEq(before.body.data.length, 2, 'both visible before muting');
      L.assertEq((await F.putPrefs('EMPLOYEE2', { mutedTypes: ['LEAVE'], quietHours: null, toasts: true })).status, 200, 'mute LEAVE');
      const visible = await listRaw('EMPLOYEE2', { q: tag });
      L.assertEq(visible.status, 200, 'list while muted (regression: used to 400)');
      L.assertEq(visible.body.data.length, 1, 'muted LEAVE hidden');
      L.assertEq(visible.body.data[0].type, 'SYSTEM', 'only SYSTEM visible');
      L.assertEq(visible.body.total, 1, 'total excludes muted');
      const included = await listRaw('EMPLOYEE2', { q: tag, include_muted: 1 });
      L.assertEq(included.status, 200, 'include_muted status');
      L.assertEq(included.body.data.length, 2, 'include_muted shows both');
      const unread = await F.unreadCount('EMPLOYEE2');
      L.assertEq(unread.status, 200, 'unread-count while muted');
      L.assert(!(unread.body.byType && unread.body.byType.LEAVE > 0), 'muted LEAVE absent from unread byType');
      const counts = await F.counts('EMPLOYEE2');
      L.assertEq(counts.status, 200, 'counts while muted');
      L.assert(!(counts.body.byType && counts.body.byType.LEAVE > 0), 'muted LEAVE absent from counts byType');
      L.assertEq(F.dbCount('notifications', 'title like ' + L.q(tag + '%')), 2, 'DB: muted rows still stored');
      L.assertEq(F.dbCount('notifications', 'id = ' + L.q(leave.body.data.id) + ' and is_read = false'), 1, 'DB: muted row still unread');
    });
  });

  await suite.t('NT-API-39', 'Preferences are per-user isolated (muting does not leak to other users)', async (t) => {
    await withPrefs('EMPLOYEE2', null, async () => {
      const tag = F.title('mute-isolation');
      await F.makeNotification({ to: 'EMPLOYEE2', title: tag, type: 'LEAVE' });
      await F.makeNotification({ to: 'EMPLOYEE', title: tag, type: 'LEAVE' });
      await F.putPrefs('EMPLOYEE2', { mutedTypes: ['LEAVE'], quietHours: null, toasts: true });
      L.assertEq((await listRaw('EMPLOYEE2', { q: tag })).body.data.length, 0, 'muted user sees no LEAVE');
      L.assertEq((await listRaw('EMPLOYEE', { q: tag })).body.data.length, 1, 'other user unaffected');
      const otherPrefs = await F.getPrefs('EMPLOYEE');
      L.assertDeepEq(otherPrefs.body.prefs.mutedTypes, [], 'other user prefs untouched');
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // 11. ORG CONFIG GATING + ANNOUNCEMENT FAN-OUT + DEDUPE
  // ═══════════════════════════════════════════════════════════════════════
  await suite.t('NT-API-40', 'Org enabledTypes gates automatic fan-out but never explicit admin sends', async (t) => {
    const tag = F.title('orgcfg');
    await withOrgConfig((cfg) => Object.assign(cfg, { enabledTypes: [] }), async () => {
      // Empty enabledTypes = NONE enabled for automatic events.
      const ann = await createAnnouncement({ title: tag + '-ann', content: 'gated announcement', priority: 'NORMAL' });
      L.assertEq(ann.status, 201, 'announcement create status');
      const annId = ann.body.data.id;
      const fanout = L.dbCount('notifications', "dedupe_key = 'announcement:" + annId + "'");
      L.assertEq(fanout, 0, 'empty enabledTypes: announcement fan-out suppressed (rows=' + fanout + ')');
      // Explicit admin send is not gated by org config.
      const send = await F.makeNotification({ to: 'EMPLOYEE', title: tag + '-explicit', type: 'LEAVE' });
      L.assertEq(send.status, 201, 'explicit admin send still delivered with empty enabledTypes');
    });
    // ANNOUNCEMENT disabled but others enabled
    await withOrgConfig((cfg) => Object.assign(cfg, { enabledTypes: ['LEAVE', 'ATTENDANCE', 'REVIEW', 'SYSTEM'] }), async () => {
      const ann = await createAnnouncement({ title: tag + '-ann2', content: 'gated announcement 2' });
      L.assertEq(ann.status, 201, 'announcement 2 status');
      const annId = ann.body.data.id;
      L.assertEq(L.dbCount('notifications', "dedupe_key = 'announcement:" + annId + "'"), 0, 'ANNOUNCEMENT disabled: no fan-out');
    });
  });

  await suite.t('NT-API-41', 'Announcement create fans out server-side to targeted roles, excluding author', async (t) => {
    const tag = F.title('ann-fanout');
    const ann = await createAnnouncement({ title: tag, content: 'Fanout body content that employees receive', priority: 'HIGH', target_roles: ['EMPLOYEE'], author_id: L.userId('ADMIN'), author_name: 'Admin User' });
    L.assertEq(ann.status, 201, 'announcement status');
    const annId = ann.body.data.id;
    try {
      const rows = L.dbRows("select user_id, type, title, priority, coalesce(reference_id::text,''), coalesce(reference_type,''), coalesce(action_url,''), coalesce(message,''), coalesce(dedupe_key,'') from notifications where dedupe_key = 'announcement:" + annId + "'");
      L.assert(rows.length >= 1, 'fan-out rows created, got ' + rows.length);
      const expectedRecipients = L.dbCount('profiles', "role = 'EMPLOYEE' and status = 'ACTIVE'");
      L.assertEq(rows.length, expectedRecipients, 'one row per active EMPLOYEE');
      const users = rows.map((r) => r[0]);
      L.assert(!users.includes(L.userId('ADMIN')), 'author excluded');
      L.assertEq(L.dbCount('notifications', "dedupe_key = 'announcement:" + annId + "' and user_id in (select id from profiles where role <> 'EMPLOYEE')"), 0, 'no non-EMPLOYEE recipients for targeted announcement');
      for (const r of rows) {
        L.assertEq(r[1], 'ANNOUNCEMENT', 'type ANNOUNCEMENT');
        L.assertEq(r[2], tag, 'title is announcement title');
        L.assertEq(r[3], 'HIGH', 'priority fan-out');
        L.assertEq(r[4], annId, 'reference_id is announcement id');
        L.assertEq(r[5], 'announcements', 'reference_type');
        L.assertEq(r[6], 'announcements', 'action_url announcements');
        L.assertIncludes(r[7], 'Fanout body', 'message contains announcement content');
        L.assertEq(r[8], 'announcement:' + annId, 'dedupe_key announcement:<id>');
      }
      // dedupe unique index blocks a duplicate manual insert of the same key
      const dupUser = rows[0][0];
      let dupBlocked = false;
      try {
        L.psql("insert into notifications (organization_id, user_id, type, title, dedupe_key) select organization_id, user_id, 'ANNOUNCEMENT', 'dup', 'announcement:" + annId + "' from notifications where dedupe_key = 'announcement:" + annId + "' limit 1");
      } catch (e) { dupBlocked = /duplicate key|unique/i.test(String(e.message || e)); }
      L.assertEq(dupBlocked, true, 'unique index blocks duplicate dedupe_key');
    } finally {
      L.psql("delete from notifications where dedupe_key = 'announcement:" + annId + "'");
      L.psql('delete from announcements where id = ' + L.q(annId));
    }
  });

  await suite.t('NT-API-42', 'Explicit admin sends use no dedupe key (identical sends create separate rows)', async (t) => {
    const title = F.title('no-dedupe');
    const a = await F.makeNotification({ to: 'EMPLOYEE', title });
    const b = await F.makeNotification({ to: 'EMPLOYEE', title });
    L.assertEq(a.status, 201, 'first send');
    L.assertEq(b.status, 201, 'second send');
    L.assertNotEq(a.body.data.id, b.body.data.id, 'distinct ids');
    L.assertEq(F.dbCount('notifications', 'title = ' + L.q(title)), 2, 'two rows stored');
    L.assertEq(F.dbCount('notifications', 'title = ' + L.q(title) + ' and dedupe_key is not null'), 0, 'admin sends have no dedupe key');
  });

  await suite.t('NT-API-43', 'DB schema: read_at + dedupe_key columns and documented indexes exist', async (t) => {
    const cols = L.dbRows("select column_name from information_schema.columns where table_name = 'notifications' and column_name in ('read_at','dedupe_key')");
    L.assertDeepEq(cols.map((c) => c[0]).sort(), ['dedupe_key', 'read_at'], 'new columns exist');
    const indexes = L.psql("select indexname from pg_indexes where tablename = 'notifications'");
    for (const expected of ['uq_notifications_org_user_dedupe', 'idx_notifications_user_created', 'idx_notifications_org_created', 'idx_notifications_user_type_created']) {
      L.assert(indexes.includes(expected), 'index exists: ' + expected + ' (have: ' + indexes.join(',') + ')');
    }
    // unique index must be partial: dedupe_key is not null
    const def = L.dbVal("select indexdef from pg_indexes where indexname = 'uq_notifications_org_user_dedupe'");
    L.assertMatch(def, /unique/i, 'dedupe index unique');
    L.assertMatch(def, /where \(dedupe_key is not null\)/i, 'dedupe index partial');
  });

  // ═══════════════════════════════════════════════════════════════════════
  // 12. SSE HANDSHAKE (contract smoke; deep realtime tests live in spec-realtime)
  // ═══════════════════════════════════════════════════════════════════════
  await suite.t('NT-API-44', 'SSE handshake: 200 text/event-stream, no-cache headers, ready event', async (t) => {
    const tok = await L.token('EMPLOYEE');
    const s = await L.openSSE({ token: tok });
    try {
      L.assertEq(s.status, 200, 'stream status');
      L.assertIncludes(String(s.headers.get('content-type')), 'text/event-stream', 'content-type');
      const cache = String(s.headers.get('cache-control') || '');
      L.assertIncludes(cache, 'no-cache', 'cache-control no-cache');
      L.assertIncludes(cache, 'no-transform', 'cache-control no-transform');
      L.assertEq(String(s.headers.get('x-accel-buffering')), 'no', 'x-accel-buffering no');
      const ready = await s.waitForEvent('ready', { timeout: 8000 });
      L.assertNumber(ready.data.unreadCount, 'ready unreadCount number');
    } finally { s.close(); }
  });

  // ═══════════════════════════════════════════════════════════════════════
  // 13. ROBUSTNESS
  // ═══════════════════════════════════════════════════════════════════════
  await suite.t('NT-API-45', 'Combined filters (q + type + unread + limit) compose correctly', async (t) => {
    const tag = F.title('combo');
    const a = await F.makeNotification({ to: 'EMPLOYEE2', title: tag + '-leave-unread', type: 'LEAVE' });
    await F.makeNotification({ to: 'EMPLOYEE2', title: tag + '-leave-read', type: 'LEAVE' });
    await F.makeNotification({ to: 'EMPLOYEE2', title: tag + '-system', type: 'SYSTEM' });
    L.assertEq((await F.markRead('EMPLOYEE2', a.body.data.id, true)).status, 200, 'mark one read');
    const res = await listRaw('EMPLOYEE2', { q: tag, type: 'LEAVE', unread: 1, limit: 5 });
    L.assertEq(res.status, 200, 'combined status');
    L.assertEq(res.body.data.length, 1, 'exactly one LEAVE+unread row');
    L.assertEq(res.body.data[0].type, 'LEAVE', 'type filter');
    L.assertEq(res.body.data[0].is_read, false, 'unread filter');
    L.assertEq(res.body.total, 1, 'total matches combined filter');
  });

  await suite.t('NT-API-46', 'q/type/cursor injection attempts are rejected or safely parameterised (no 500)', async (t) => {
    const payloads = ["' or 1=1 --", '"; drop table notifications; --', '%_%', '\\', "LEAVE' or '1'='1"];
    for (const payload of payloads) {
      const res = await listRaw('EMPLOYEE', { q: payload });
      L.assert([200, 400].includes(res.status), 'q payload ' + JSON.stringify(payload) + ' -> 200/400 (got ' + res.status + ')');
    }
    const badType = await listRaw('EMPLOYEE', { type: "LEAVE' --" });
    L.assertEq(badType.status, 400, 'injection in type -> 400');
    const badCursor = await listRaw('EMPLOYEE', { cursor: "2026-01-01T00:00:00Z|' or 1=1 --" });
    L.assertEq(badCursor.status, 400, 'injection in cursor -> 400');
    L.assertEq(L.dbVal("select to_regclass('public.notifications')::text"), 'notifications', 'notifications table intact');
  });

  await suite.t('NT-API-47', 'Retention config is present and fresh rows are never pruned by read paths', async (t) => {
    const created = await F.makeNotification({ to: 'EMPLOYEE', title: F.title('retention-fresh') });
    L.assertEq(created.status, 201, 'fixture');
    // Exercise every read path; none may delete fresh rows.
    await F.list('EMPLOYEE'); await F.unreadCount('EMPLOYEE'); await F.counts('EMPLOYEE'); await F.stats('ADMIN');
    L.assertEq(F.dbCount('notifications', 'id = ' + L.q(created.body.data.id)), 1, 'fresh row survives read paths');
    // Column defaults/type sanity for created/read_at.
    const row = L.dbRows('select is_read, read_at is null, created is not null from notifications where id = ' + L.q(created.body.data.id))[0];
    L.assertEq(row[0], 'f', 'is_read default false');
    L.assertEq(row[1], 't', 'read_at null for fresh row');
    L.assertEq(row[2], 't', 'created set');
  });
}

// final assembly of all API phases
async function run({ suite }) {
  await runPart1({ suite });
  await runPart2({ suite });
  await runPart3({ suite });
  await runPart4({ suite });
}

module.exports = { id: ID, title: TITLE, needsBrowser: false, run, TAG };
if (require.main === module) L.runSpecStandalone(module.exports);
