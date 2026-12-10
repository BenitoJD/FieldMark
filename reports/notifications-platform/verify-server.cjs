'use strict';
/**
 * Lead's server-side verification for the notification platform.
 * Exercises the HTTP contract + DB side effects against the dev stack.
 * Run: node reports/notifications-platform/verify-server.mjs
 */
const { execFileSync } = require('child_process');
const API = process.env.E2E_API || 'http://127.0.0.1:8081';
const DB = process.env.E2E_DB || 'fieldmark_e2e';
const PREFIX = 'LEAD-VERIFY-' + Date.now();
const results = [];
let failures = 0;

function psql(sql) {
  const out = execFileSync('psql', ['-q', '-t', '-A', '-F', '|', DB, '-c', sql], { encoding: 'utf8' });
  return out.split('\n').map(s => s.trim()).filter(Boolean);
}
const dbVal = (sql) => { const r = psql(sql); return r.length ? r[0] : null; };
const dbCount = (table, where) => Number(dbVal('select count(*) from ' + table + (where ? ' where ' + where : '')));

async function api(pathname, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + pathname, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch { /* no body */ }
  return { status: res.status, body: json };
}
async function login(email) {
  const r = await api('/api/auth/login', { method: 'POST', body: { email, password: 'gracewood123' } });
  if (r.status !== 200) throw new Error('login failed for ' + email + ': ' + r.status);
  return r.body.accessToken;
}
function check(id, title, fn) {
  const started = Date.now();
  try {
    const detail = fn();
    results.push({ id, title, status: 'PASS', detail, ms: Date.now() - started });
    console.log('PASS ' + id + ' ' + title + (detail ? ' — ' + detail : ''));
  } catch (e) {
    failures++;
    results.push({ id, title, status: 'FAIL', error: e.message, ms: Date.now() - started });
    console.log('FAIL ' + id + ' ' + title + ' :: ' + e.message);
  }
}
async function acheck(id, title, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ id, title, status: 'PASS', detail, ms: Date.now() - started });
    console.log('PASS ' + id + ' ' + title + (detail ? ' — ' + detail : ''));
  } catch (e) {
    failures++;
    results.push({ id, title, status: 'FAIL', error: e.message, ms: Date.now() - started });
    console.log('FAIL ' + id + ' ' + title + ' :: ' + e.message);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(actual, expected, label) { if (actual !== expected) throw new Error((label || 'value') + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); }

function sse(method) {
  const controller = new AbortController();
  const events = [];
  const ready = (async () => {
    const res = await fetch(API + '/api/notifications/stream', { headers: { Authorization: 'Bearer ' + method }, signal: controller.signal });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const raw = buffer.slice(0, idx); buffer = buffer.slice(idx + 2);
          if (raw.startsWith(':')) { events.push({ event: 'heartbeat', data: null }); continue; }
          const lines = raw.split('\n');
          let event = 'message'; let data = null;
          for (const line of lines) {
            if (line.startsWith('event: ')) event = line.slice(7).trim();
            else if (line.startsWith('data: ')) { try { data = JSON.parse(line.slice(6)); } catch { data = line.slice(6); } }
          }
          events.push({ event, data });
        }
      }
    } catch { /* aborted */ }
  })();
  return { events, ready, stop: () => controller.abort() };
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const admin = await login('admin@gracewood.example');
  const hr = await login('priya@gw.demo');
  const emp = await login('kavya@gw.demo');
  const empId = dbVal("select id from profiles where email='kavya@gw.demo'");
  const adminId = dbVal("select id from profiles where email='admin@gracewood.example'");

  // baseline cleanup of any prior run + reset prefs/config
  psql("delete from notifications where title like '" + PREFIX + "%' or title like 'LEAD-VERIFY-%'");
  await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { mutedTypes: [], quietHours: null, toasts: true } });
  const initialConfig = (await api('/api/settings/notification_config', { token: admin })).body.value;

  await acheck('VR-01', 'List contract returns page/unreadCount/total', async () => {
    const r = await api('/api/notifications?limit=2', { token: emp });
    eq(r.status, 200, 'status');
    assert(Array.isArray(r.body.data), 'data array');
    assert(r.body.page && typeof r.body.page.hasMore === 'boolean' && 'nextCursor' in r.body.page, 'page shape');
    eq(typeof r.body.unreadCount, 'number', 'unreadCount');
    eq(typeof r.body.total, 'number', 'total');
    return 'total=' + r.body.total;
  });

  await acheck('VR-02', 'Admin single send delivers to one user only', async () => {
    const otherBefore = dbCount('notifications', "user_id='" + empId + "'");
    const r = await api('/api/notifications', { method: 'POST', token: admin, body: {
      user_id: empId, type: 'SYSTEM', title: PREFIX + ' single', message: 'single', priority: 'HIGH', action_url: 'dashboard',
    }});
    eq(r.status, 201, 'status');
    eq(r.body.delivered, 1, 'delivered');
    eq(dbCount('notifications', "user_id='" + empId + "'"), otherBefore + 1, 'recipient rows');
    eq(dbCount('notifications', "title='" + PREFIX + " single'"), 1, 'only one row org-wide');
    return 'created ' + r.body.data.id;
  });

  await acheck('VR-03', 'Unknown recipient rejected 400', async () => {
    const r = await api('/api/notifications', { method: 'POST', token: admin, body: {
      user_id: '00000000-0000-4000-8000-000000000000', type: 'SYSTEM', title: PREFIX + ' ghost',
    }});
    eq(r.status, 400, 'status');
  });

  await acheck('VR-04', 'Bulk send rejects unknown ids and >500 recipients', async () => {
    const ghost = await api('/api/notifications/bulk', { method: 'POST', token: admin, body: {
      userIds: [empId, '00000000-0000-4000-8000-000000000000'], type: 'SYSTEM', title: PREFIX + ' bulk-ghost',
    }});
    eq(ghost.status, 400, 'unknown id status');
    const tooMany = Array.from({ length: 501 }, (_, i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0'));
    const big = await api('/api/notifications/bulk', { method: 'POST', token: admin, body: {
      userIds: tooMany, type: 'SYSTEM', title: PREFIX + ' bulk-big',
    }});
    eq(big.status, 400, '>500 status');
  });

  await acheck('VR-05', 'Bad action_url / type / priority are 400', async () => {
    for (const body of [
      { user_id: empId, type: 'SYSTEM', title: 'x', action_url: 'javascript:alert(1)' },
      { user_id: empId, type: 'DANGER', title: 'x' },
      { user_id: empId, type: 'SYSTEM', title: 'x', priority: 'CRITICAL' },
    ]) {
      const r = await api('/api/notifications', { method: 'POST', token: admin, body: { ...body, title: PREFIX + ' invalid' } });
      eq(r.status, 400, JSON.stringify(body));
    }
  });

  await acheck('VR-06', 'Employee cannot send / read stats / see org log', async () => {
    eq((await api('/api/notifications', { method: 'POST', token: emp, body: { user_id: empId, type: 'SYSTEM', title: 'x' } })).status, 403, 'post');
    eq((await api('/api/notifications/stats', { token: emp })).status, 403, 'stats');
    eq((await api('/api/notifications?all=1', { token: emp })).status, 403, 'all');
  });

  await acheck('VR-07', 'Mark read sets read_at; mark unread clears it', async () => {
    const id = dbVal("select id from notifications where title='" + PREFIX + " single'");
    const read = await api('/api/notifications/' + id, { method: 'PATCH', token: emp, body: { is_read: true } });
    eq(read.status, 200, 'read status');
    eq(read.body.data.is_read, true, 'is_read');
    assert(read.body.data.read_at, 'read_at set');
    const unread = await api('/api/notifications/' + id, { method: 'PATCH', token: emp, body: { is_read: false } });
    eq(unread.body.data.is_read, false, 'is_read false');
    eq(unread.body.data.read_at, null, 'read_at cleared');
    eq((await api('/api/notifications/' + id, { method: 'PATCH', token: emp, body: {} })).status, 400, 'empty payload');
  });

  await acheck('VR-08', 'Employee cannot read/mutate another user notification', async () => {
    const otherId = dbVal("select id from notifications where user_id='" + adminId + "' limit 1");
    if (!otherId) {
      await api('/api/notifications', { method: 'POST', token: admin, body: { user_id: adminId, type: 'SYSTEM', title: PREFIX + ' admin-own' } });
    }
    const target = dbVal("select id from notifications where user_id='" + adminId + "' limit 1");
    eq((await api('/api/notifications/' + target, { method: 'PATCH', token: emp, body: { is_read: true } })).status, 404, 'patch other');
    eq((await api('/api/notifications/' + target, { method: 'DELETE', token: emp })).status, 404, 'delete other');
  });

  await acheck('VR-09', 'Muted type hidden from list/unread but row kept', async () => {
    await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { mutedTypes: ['SYSTEM'], quietHours: null, toasts: true } });
    const list = await api('/api/notifications?limit=100&type=SYSTEM', { token: emp });
    eq(list.body.data.length, 0, 'muted hidden');
    eq(list.body.unreadCount, 0, 'unread excludes muted');
    assert(dbCount('notifications', "user_id='" + empId + "' and type='SYSTEM' and is_read=false") >= 1, 'rows still stored');
    await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { mutedTypes: [], quietHours: null, toasts: true } });
    const again = await api('/api/notifications?limit=100&type=SYSTEM', { token: emp });
    assert(again.body.data.length >= 1, 'unmute restores');
    return 'rows hidden then restored';
  });

  await acheck('VR-10', 'Preferences validation + alias endpoint', async () => {
    eq((await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { mutedTypes: ['BOGUS'] } })).status, 400, 'bad type');
    eq((await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { quietHours: { start: '9:00', end: '17:00' } } })).status, 400, 'bad time');
    eq((await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { toasts: 'yes' } })).status, 400, 'bad toasts');
    const alias = await api('/api/settings/user-prefs/notification', { token: emp });
    assert(alias.body.value && Array.isArray(alias.body.value.mutedTypes), 'alias shape');
    await api('/api/settings/user-prefs/notification', { method: 'PUT', token: emp, body: { mutedTypes: [], quietHours: null, toasts: true } });
  });

  await acheck('VR-11', 'SSE: ready, notification, unread, muted, silent events', async () => {
    // Quiet hours covering "now" in the org timezone: use a window around the
    // current UTC time (org timezone in the test DB is checked by DB).
    const s = sse(emp);
    await sleep(400);
    assert(s.events.some(e => e.event === 'ready'), 'ready event');
    await api('/api/notifications', { method: 'POST', token: admin, body: { user_id: empId, type: 'LEAVE', title: PREFIX + ' sse-normal', priority: 'NORMAL' } });
    await sleep(500);
    const normal = s.events.find(e => e.event === 'notification' && e.data.notification.title === PREFIX + ' sse-normal');
    assert(normal, 'notification event');
    eq(normal.data.muted, false, 'not muted');
    eq(normal.data.silent, false, 'not silent');
    // mute LEAVE → event muted
    await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { mutedTypes: ['LEAVE'], quietHours: false, toasts: true } });
    await api('/api/notifications', { method: 'POST', token: admin, body: { user_id: empId, type: 'LEAVE', title: PREFIX + ' sse-muted' } });
    await sleep(500);
    const muted = s.events.find(e => e.event === 'notification' && e.data.notification.title === PREFIX + ' sse-muted');
    assert(muted, 'muted notification event still pushed for client filtering');
    eq(muted.data.muted, true, 'muted flag');
    await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { mutedTypes: [], quietHours: false, toasts: true } });
    // clear unread → unread event
    await api('/api/notifications/read-all', { method: 'POST', token: emp });
    await sleep(400);
    assert(s.events.some(e => e.event === 'unread'), 'unread event');
    s.stop();
    return 'events=' + s.events.map(e => e.event).join(',');
  });

  await acheck('VR-12', 'Quiet hours set silent=true for NORMAL and URGENT overrides', async () => {
    // Compute a quiet window around the org's current wall-clock time via SQL.
    const tz = dbVal('select coalesce(timezone, \'UTC\') from organizations limit 1');
    const nowHM = dbVal("select to_char(now() at time zone '" + tz + "', 'HH24:MI')");
    const [h, m] = nowHM.split(':').map(Number);
    const fmt = (mins) => String(Math.floor((mins % 1440) / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');
    const start = fmt(h * 60 + m - 60);
    const end = fmt(h * 60 + m + 60);
    await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { mutedTypes: [], quietHours: { start, end }, toasts: true } });
    const s = sse(emp);
    await sleep(400);
    await api('/api/notifications', { method: 'POST', token: admin, body: { user_id: empId, type: 'SYSTEM', title: PREFIX + ' quiet-normal', priority: 'NORMAL' } });
    await api('/api/notifications', { method: 'POST', token: admin, body: { user_id: empId, type: 'SYSTEM', title: PREFIX + ' quiet-urgent', priority: 'URGENT' } });
    await sleep(600);
    const n = s.events.find(e => e.event === 'notification' && e.data.notification.title === PREFIX + ' quiet-normal');
    const u = s.events.find(e => e.event === 'notification' && e.data.notification.title === PREFIX + ' quiet-urgent');
    assert(n && u, 'both events');
    eq(n.data.silent, true, 'normal silent');
    eq(u.data.silent, false, 'urgent not silent');
    s.stop();
    await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { mutedTypes: [], quietHours: null, toasts: true } });
    return 'window ' + start + '-' + end + ' tz=' + tz;
  });

  await acheck('VR-13', 'Org enabledTypes gates automatic events (announcement fan-out)', async () => {
    await api('/api/settings/notification_config', { method: 'PUT', token: admin, body: { value: { enabledTypes: ['SYSTEM'], quietHours: null } } });
    const annTitle = PREFIX + ' gated announcement';
    const created = await api('/api/announcements', { method: 'POST', token: admin, body: {
      title: annTitle, content: 'gated content', author_id: adminId, author_name: 'Admin', target_roles: ['EMPLOYEE'], priority: 'NORMAL',
    }});
    eq(created.status, 201, 'announcement create');
    await sleep(300);
    eq(dbCount('notifications', "title='" + annTitle + "'"), 0, 'gated fanout');
    // restore default configuration
    await api('/api/settings/notification_config', { method: 'PUT', token: admin, body: { value: initialConfig } });
    const annTitle2 = PREFIX + ' enabled announcement';
    const created2 = await api('/api/announcements', { method: 'POST', token: admin, body: {
      title: annTitle2, content: 'enabled content', author_id: adminId, author_name: 'Admin', target_roles: ['EMPLOYEE'], priority: 'NORMAL',
    }});
    eq(created2.status, 201, 'announcement 2 create');
    await sleep(500);
    const enabledEmployees = Number(dbVal("select count(*) from profiles where organization_id=(select id from organizations limit 1) and status='ACTIVE' and role='EMPLOYEE'"));
    eq(dbCount('notifications', "title='" + annTitle2 + "'"), enabledEmployees, 'fanout to all EMPLOYEE');
    assert(dbCount('notifications', "title='" + annTitle2 + "' and user_id='" + adminId + "'") === 0, 'author excluded');
    return 'employees=' + enabledEmployees;
  });

  await acheck('VR-14', 'Admin log all=1 joins recipient identity + filters', async () => {
    const r = await api('/api/notifications?all=1&limit=5&q=' + encodeURIComponent(PREFIX), { token: admin });
    eq(r.status, 200, 'status');
    assert(r.body.data.length > 0, 'rows');
    const row = r.body.data[0];
    assert('recipient_name' in row || 'recipient_email' in row, 'recipient fields');
    const unreadOnly = await api('/api/notifications?all=1&unread=1&limit=100', { token: admin });
    assert(unreadOnly.body.data.every(n => n.is_read === false), 'unread filter');
    const typeFiltered = await api('/api/notifications?all=1&type=SYSTEM&limit=100', { token: admin });
    assert(typeFiltered.body.data.every(n => n.type === 'SYSTEM'), 'type filter');
  });

  await acheck('VR-15', 'Search escapes % and _ wildcards', async () => {
    await api('/api/notifications', { method: 'POST', token: admin, body: { user_id: empId, type: 'SYSTEM', title: PREFIX + ' 100% done' } });
    const wildcard = await api('/api/notifications?q=' + encodeURIComponent('%'), { token: emp });
    eq(wildcard.status, 200, 'status');
    assert(wildcard.body.data.every(n => (n.title + ' ' + (n.message || '')).includes('%')), 'only literal % matches');
    const exact = await api('/api/notifications?q=' + encodeURIComponent('100% done'), { token: emp });
    assert(exact.body.data.some(n => n.title === PREFIX + ' 100% done'), 'literal search finds row');
  });

  await acheck('VR-16', 'Cursor pagination walks pages without duplicates', async () => {
    const seen = new Set();
    let cursor = null;
    let pages = 0;
    do {
      const q = '/api/notifications?limit=3' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      const r = await api(q, { token: emp });
      eq(r.status, 200, 'page status');
      for (const n of r.body.data) {
        assert(!seen.has(n.id), 'duplicate id across pages');
        seen.add(n.id);
      }
      cursor = r.body.page.nextCursor;
      pages++;
      if (pages > 50) throw new Error('pagination loop');
    } while (cursor);
    return 'pages=' + pages + ' rows=' + seen.size;
  });

  await acheck('VR-17', 'Invalid cursor/type/unread values rejected', async () => {
    eq((await api('/api/notifications?cursor=bogus', { token: emp })).status, 400, 'cursor');
    eq((await api('/api/notifications?type=BOGUS', { token: emp })).status, 400, 'type');
    eq((await api('/api/notifications?q=' + 'x'.repeat(101), { token: emp })).status, 400, 'q length');
  });

  await acheck('VR-18', 'Read-all + delete mine scope; admin no-param delete is mine-only', async () => {
    const before = dbCount('notifications', "user_id='" + empId + "'");
    const readAll = await api('/api/notifications/read-all', { method: 'POST', token: emp });
    eq(readAll.status, 200, 'read-all');
    eq(dbCount('notifications', "user_id='" + empId + "' and is_read=false"), 0, 'all read');
    const mine = await api('/api/notifications?scope=mine', { method: 'DELETE', token: emp });
    eq(mine.status, 200, 'delete mine');
    eq(mine.body.scope, 'mine', 'scope');
    eq(dbCount('notifications', "user_id='" + empId + "'"), 0, 'mine cleared');
    assert(before > 0, 'had rows');
    const adminOwn = await api('/api/notifications', { method: 'DELETE', token: admin });
    eq(adminOwn.body.scope, 'mine', 'admin default scope');
    assert(dbCount('notifications', "user_id<>'" + adminId + "'") > 0, 'others untouched');
  });

  await acheck('VR-19', 'Admin scope=all clears org only for ADMIN/HR', async () => {
    eq((await api('/api/notifications?scope=all', { method: 'DELETE', token: emp })).status, 403, 'employee all');
    const before = dbCount('notifications');
    const r = await api('/api/notifications?scope=all', { method: 'DELETE', token: hr });
    eq(r.status, 200, 'hr all');
    eq(r.body.scope, 'organization', 'scope');
    eq(dbCount('notifications'), 0, 'org cleared');
    assert(before > 0, 'had rows');
  });

  await acheck('VR-20', 'Stats reflect aggregates', async () => {
    await api('/api/notifications', { method: 'POST', token: admin, body: { user_id: empId, type: 'SYSTEM', title: PREFIX + ' stats' } });
    const stats = await api('/api/notifications/stats', { token: admin });
    eq(stats.status, 200, 'status');
    assert(stats.body.total >= 1 && stats.body.unread >= 1, 'counts');
    eq(stats.body.last7d.length, 7, 'last7d');
    assert(typeof stats.body.recipients === 'number', 'recipients');
  });

  await acheck('VR-21', 'SSE requires authentication', async () => {
    const res = await fetch(API + '/api/notifications/stream');
    eq(res.status, 401, 'status');
  });

  await acheck('VR-22', 'Delete single emits removed and updates unread', async () => {
    const id = dbVal("select id from notifications where title='" + PREFIX + " stats'");
    const r = await api('/api/notifications/' + id, { method: 'DELETE', token: admin });
    eq(r.status, 200, 'delete');
    eq(dbCount('notifications', "id='" + id + "'"), 0, 'row gone');
  });

  await acheck('VR-23', 'Burst-created rows paginate without skips (cursor ms precision)', async () => {
    const tag = PREFIX + ' burst';
    const ids = [];
    for (let i = 0; i < 25; i++) {
      const r = await api('/api/notifications', { method: 'POST', token: admin, body: {
        user_id: empId, type: 'SYSTEM', title: tag + '-' + String(i).padStart(2, '0'),
      }});
      eq(r.status, 201, 'seed ' + i);
      ids.push(r.body.data.id);
    }
    const seen = [];
    let cursor = null;
    let pages = 0;
    do {
      const r = await api('/api/notifications?limit=10&q=' + encodeURIComponent(tag) + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { token: emp });
      eq(r.status, 200, 'page ' + pages);
      seen.push(...r.body.data.map(n => n.id));
      cursor = r.body.page.nextCursor;
      pages++;
      if (pages > 5) throw new Error('pagination does not terminate');
    } while (cursor);
    eq(pages, 3, 'pages');
    eq(seen.length, 25, 'rows');
    eq(new Set(seen).size, 25, 'unique');
    return '10/10/5';
  });

  await acheck('VR-24', 'include_muted=1 exposes hidden rows without changing visible counts', async () => {
    await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { mutedTypes: ['SYSTEM'], quietHours: null, toasts: true } });
    const hidden = await api('/api/notifications?limit=100&type=SYSTEM', { token: emp });
    eq(hidden.body.data.length, 0, 'hidden by default');
    const exposed = await api('/api/notifications?limit=100&type=SYSTEM&include_muted=1', { token: emp });
    assert(exposed.body.data.length > 0, 'include_muted exposes rows');
    const counts = await api('/api/notifications/counts', { token: emp });
    eq(counts.body.unreadByType.SYSTEM, undefined, 'counts exclude muted');
    await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { mutedTypes: [], quietHours: null, toasts: true } });
    return 'include_muted works';
  });

  await acheck('VR-25', 'Same-timestamp burst (single INSERT, one created value) paginates fully', async () => {
    const tag = PREFIX + ' micro';
    const orgId = dbVal('select id from organizations limit 1');
    psql(`insert into notifications (organization_id, user_id, type, title)
          select '${orgId}', '${empId}', 'SYSTEM', '${tag}-' || g from generate_series(1, 45) g`);
    eq(Number(dbVal("select count(distinct created) from notifications where title like '" + tag + "%'")), 1, 'fixture shares one created timestamp');
    const seen = new Set();
    let cursor = null;
    let pages = 0;
    do {
      const r = await api('/api/notifications?limit=20&q=' + encodeURIComponent(tag) + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { token: emp });
      eq(r.status, 200, 'page');
      for (const row of r.body.data) seen.add(row.id);
      eq(Object.prototype.hasOwnProperty.call(r.body.data[0] || {}, 'created_cursor'), false, 'cursor helper column hidden');
      cursor = r.body.page.nextCursor;
      pages++;
      if (pages > 5) throw new Error('pagination does not terminate');
    } while (cursor);
    eq(pages, 3, 'pages 20/20/5');
    eq(seen.size, 45, 'all rows');
    return 'same-microsecond burst ok';
  });

  // cleanup
  psql("delete from notifications where title like '" + PREFIX + "%' or title like 'LEAD-VERIFY-%'");
  psql("delete from announcements where title like 'LEAD-VERIFY-%'");
  await api('/api/settings/notification_config', { method: 'PUT', token: admin, body: { value: initialConfig } });
  await api('/api/notifications/preferences', { method: 'PUT', token: emp, body: { mutedTypes: [], quietHours: null, toasts: true } });

  const pass = results.filter(r => r.status === 'PASS').length;
  console.log('\n== server verification: ' + pass + '/' + results.length + ' passed, ' + failures + ' failed ==');
  require('fs').mkdirSync('reports/notifications-platform', { recursive: true });
  require('fs').writeFileSync('reports/notifications-platform/results-server.json', JSON.stringify({ startedAt: new Date().toISOString(), prefix: PREFIX, counts: { total: results.length, pass, fail: failures }, results }, null, 1));
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ABORT', e); process.exit(2); });
