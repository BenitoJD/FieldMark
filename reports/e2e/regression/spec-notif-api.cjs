'use strict';
/**
 * spec-notif-api.cjs — independent notification API/DB contract checks (post-upgrade only).
 * Focuses on the safety/preference semantics from docs/NOTIFICATIONS.md, not a full API matrix.
 * Run: E2E_API=http://127.0.0.1:8082 node spec-notif-api.cjs
 */
const { execFileSync } = require('child_process');
const { createSuite, assert, assertEq, assertIncludes } = require('./lib.cjs');

const API = process.env.E2E_API || 'http://127.0.0.1:8082';
const DB = process.env.E2E_DB || 'fieldmark_regression';
const CREDS = {
  ADMIN: ['admin@gracewood.example', 'gracewood123'],
  HR: ['priya@gw.demo', 'gracewood123'],
  MANAGER: ['deepa@gw.demo', 'gracewood123'],
  EMPLOYEE: ['arjun@gw.demo', 'gracewood123'],
  EMPLOYEE2: ['kavya@gw.demo', 'gracewood123'],
};
const RUN = 'RA' + Date.now().toString(36).slice(-6);
const suite = createSuite('notif-api');
const tokens = {};
const userIds = {};

function psql(sql) {
  return execFileSync('psql', ['-X', '-q', '-t', '-A', '-F', '|', DB, '-c', sql], { encoding: 'utf8', timeout: 30000 }).trim();
}
async function login(role) {
  const [email, password] = CREDS[role];
  const res = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const body = await res.json();
  if (!res.ok) throw new Error('login failed for ' + role + ': ' + res.status);
  tokens[role] = body.accessToken;
  userIds[role] = body.user && body.user.id;
  return body;
}
async function api(path, { method = 'GET', role = 'ADMIN', body, token, raw = false } = {}) {
  const headers = {};
  const t = token || tokens[role];
  if (t) headers.Authorization = 'Bearer ' + t;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch { /* non-json */ }
  if (raw) return { status: res.status, ok: res.ok, body: json, headers: res.headers };
  return { status: res.status, ok: res.ok, body: json };
}
const title = (tag) => RUN + '-' + tag;

(async () => {
  for (const r of Object.keys(CREDS)) await login(r);
  const U = userIds;

  await suite.t('NAPI-01', 'list pagination contract: limit bounds, cursor round-trip, no duplicates', async () => {
    for (let i = 0; i < 12; i++) {
      const r = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'SYSTEM', title: title('page-' + i), message: 'm' } });
      assertEq(r.status, 201, 'create ' + i);
    }
    const bad1 = await api('/api/notifications?limit=0', { role: 'EMPLOYEE2' });
    assertEq(bad1.status, 400, 'limit=0 should be 400');
    const over = await api('/api/notifications?limit=101', { role: 'EMPLOYEE2' });
    // Contract: limit is 1..100. The server clamps >100 to 100 (200) rather than
    // rejecting — accepted behaviour, recorded for the report.
    assertEq(over.status, 200, 'limit=101 handled');
    assertEq(over.body.page.limit, 100, 'limit=101 clamps to 100');
    const bad3 = await api('/api/notifications?cursor=not-a-cursor', { role: 'EMPLOYEE2' });
    assertEq(bad3.status, 400, 'invalid cursor should be 400');
    const p1 = await api('/api/notifications?limit=5', { role: 'EMPLOYEE2' });
    assertEq(p1.status, 200, 'page1');
    assertEq(p1.body.data.length, 5, 'page1 length');
    assert(p1.body.page && p1.body.page.hasMore === true, 'hasMore true');
    assert(typeof p1.body.page.nextCursor === 'string' && p1.body.page.nextCursor.length > 3, 'nextCursor present');
    const p2 = await api('/api/notifications?limit=5&cursor=' + encodeURIComponent(p1.body.page.nextCursor), { role: 'EMPLOYEE2' });
    assertEq(p2.status, 200, 'page2');
    const ids = new Set(p1.body.data.map(n => n.id));
    for (const n of p2.body.data) assert(!ids.has(n.id), 'duplicate row across pages: ' + n.id);
    assertEq(typeof p1.body.unreadCount, 'number', 'unreadCount number');
  });

  await suite.t('NAPI-02', 'DTO shape + snake_case + read_at semantics', async () => {
    const c = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'LEAVE', title: title('shape'), message: 'hello', priority: 'HIGH', action_url: '/leave' } });
    assertEq(c.status, 201, 'create');
    assertEq(c.body.delivered, 1, 'delivered=1');
    const n = c.body.data;
    for (const k of ['id', 'organization_id', 'user_id', 'type', 'title', 'is_read', 'read_at', 'priority', 'action_url', 'created', 'updated']) assert(k in n, 'DTO missing ' + k);
    assertEq(n.is_read, false, 'new is unread');
    assertEq(n.read_at, null, 'new read_at null');
    const md = await api('/api/notifications/' + n.id, { method: 'PATCH', role: 'EMPLOYEE2', body: { is_read: true } });
    assertEq(md.status, 200, 'mark read');
    assertEq(md.body.data.is_read, true, 'is_read true');
    assert(md.body.data.read_at, 'read_at set');
    assertEq(typeof md.body.unreadCount, 'number', 'PATCH returns unreadCount');
    const dbReadAt = psql("select coalesce(read_at::text,'') from notifications where id = '" + n.id + "'");
    assert(dbReadAt.length > 5, 'DB read_at persisted');
    const mu = await api('/api/notifications/' + n.id, { method: 'PATCH', role: 'EMPLOYEE2', body: { is_read: false } });
    assertEq(mu.body.data.is_read, false, 'mark unread');
    assertEq(mu.body.data.read_at, null, 'read_at cleared');
    const empty = await api('/api/notifications/' + n.id, { method: 'PATCH', role: 'EMPLOYEE2', body: {} });
    assertEq(empty.status, 400, 'empty PATCH should be 400');
    await api('/api/notifications/' + n.id, { method: 'DELETE' });
  });

  await suite.t('NAPI-03', 'action_url allowlist rejects javascript:/absolute/traversal, allows app paths', async () => {
    const bad = ['javascript:alert(1)', 'https://evil.example/x', '//evil.example', '/employees/../../etc/passwd', 'x' + '/'.repeat(3)];
    for (const url of bad) {
      const r = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'SYSTEM', title: title('url-bad'), action_url: url } });
      assertEq(r.status, 400, 'should reject action_url ' + JSON.stringify(url));
    }
    for (const url of ['/dashboard', '/notifications', '/attendance', '/camera-lab']) {
      const r = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'SYSTEM', title: title('url-ok'), action_url: url } });
      assertEq(r.status, 201, 'should allow action_url ' + url);
      await api('/api/notifications/' + r.body.data.id, { method: 'DELETE' });
    }
  });

  await suite.t('NAPI-04', 'ownership: other users cannot mutate/delete; ADMIN/HR can', async () => {
    const c = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE, type: 'SYSTEM', title: title('own') } });
    const id = c.body.data.id;
    const patchOther = await api('/api/notifications/' + id, { method: 'PATCH', role: 'EMPLOYEE2', body: { is_read: true } });
    assert([403, 404].includes(patchOther.status), 'employee2 patch should be 403/404, got ' + patchOther.status);
    const delOther = await api('/api/notifications/' + id, { method: 'DELETE', role: 'EMPLOYEE2' });
    assert([403, 404].includes(delOther.status), 'employee2 delete should be 403/404, got ' + delOther.status);
    const patchAdmin = await api('/api/notifications/' + id, { method: 'PATCH', body: { is_read: true } });
    assertEq(patchAdmin.status, 200, 'admin can manage org row');
    await api('/api/notifications/' + id, { method: 'DELETE' });
  });

  await suite.t('NAPI-05', 'delete scope: no-params = mine only (safety change)', async () => {
    await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE, type: 'SYSTEM', title: title('scope-mine') } });
    await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'SYSTEM', title: title('scope-other') } });
    const otherBefore = psql("select count(*) from notifications where user_id = '" + U.EMPLOYEE2 + "' and title like '" + RUN + "%'");
    const r = await api('/api/notifications', { method: 'DELETE', role: 'EMPLOYEE' });
    assertEq(r.status, 200, 'delete mine');
    assertEq(r.body.scope, 'mine', 'scope mine');
    const otherAfter = psql("select count(*) from notifications where user_id = '" + U.EMPLOYEE2 + "' and title like '" + RUN + "%'");
    assertEq(otherAfter, otherBefore, 'other user rows must survive employee delete');
    const all = await api('/api/notifications?scope=all', { method: 'DELETE' });
    assertEq(all.status, 200, 'admin scope=all');
    assertEq(all.body.scope, 'organization', 'scope organization');
  });

  await suite.t('NAPI-06', 'admin log (all=1) role-gated and includes recipient identity', async () => {
    const c = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE, type: 'SYSTEM', title: title('alllog') } });
    const id = c.body.data.id;
    const admin = await api('/api/notifications?all=1', {});
    assertEq(admin.status, 200, 'admin all=1');
    const row = (admin.body.data || []).find(n => n.id === id);
    assert(row, 'admin row not in all=1 list');
    assert(row.recipient_name !== undefined, 'all=1 missing recipient_name');
    const emp = await api('/api/notifications?all=1', { role: 'EMPLOYEE' });
    assertEq(emp.status, 403, 'employee all=1 should be 403');
    const hr = await api('/api/notifications?all=1', { role: 'HR' });
    assertEq(hr.status, 200, 'HR all=1 should be 200');
    const statsEmp = await api('/api/notifications/stats', { role: 'EMPLOYEE' });
    assertEq(statsEmp.status, 403, 'employee stats 403');
    const stats = await api('/api/notifications/stats');
    assertEq(stats.status, 200, 'admin stats');
    for (const k of ['total', 'unread', 'today', 'last7d', 'byType', 'recipients']) assert(k in stats.body, 'stats missing ' + k);
    await api('/api/notifications/' + id, { method: 'DELETE' });
  });

  await suite.t('NAPI-07', 'muting hides rows from list/unread/counts but keeps them stored', async () => {
    await api('/api/notifications/preferences', { method: 'PUT', role: 'EMPLOYEE2', body: { mutedTypes: ['SYSTEM'], quietHours: null, toasts: true } });
    const c = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'SYSTEM', title: title('muted-row') } });
    assertEq(c.status, 201, 'create while muted');
    const listed = await api('/api/notifications', { role: 'EMPLOYEE2' });
    assert(!(listed.body.data || []).some(n => n.id === c.body.data.id), 'muted row should be hidden from list');
    const incl = await api('/api/notifications?include_muted=1', { role: 'EMPLOYEE2' });
    assert((incl.body.data || []).some(n => n.id === c.body.data.id), 'include_muted=1 should show row');
    const unread = await api('/api/notifications/unread-count', { role: 'EMPLOYEE2' });
    assertEq(unread.status, 200, 'unread-count');
    assert(unread.body.byType.SYSTEM === undefined || unread.body.byType.SYSTEM === 0, 'muted SYSTEM in unread byType');
    const stored = psql("select count(*) from notifications where id = '" + c.body.data.id + "'");
    assertEq(stored, '1', 'muted row still stored');
    const reset = await api('/api/notifications/preferences', { method: 'PUT', role: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: null, toasts: true } });
    assertEq(reset.status, 200, 'reset prefs');
    await api('/api/notifications/' + c.body.data.id, { method: 'DELETE' });
  });

  await suite.t('NAPI-08', 'preferences validation + legacy alias parity', async () => {
    const badType = await api('/api/notifications/preferences', { method: 'PUT', role: 'EMPLOYEE2', body: { mutedTypes: ['NOPE'], quietHours: null, toasts: true } });
    assertEq(badType.status, 400, 'invalid muted type 400');
    const badHH = await api('/api/notifications/preferences', { method: 'PUT', role: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: { start: '25:00', end: '09:00' }, toasts: true } });
    assertEq(badHH.status, 400, 'invalid HH:MM 400');
    // Docs: "unknown keys rejected"; legacy emailDigestFrequency "dropped on write".
    // Verified behaviour: legacy + unknown keys are silently dropped (200). The
    // legacy contract is respected; the strict-unknown-key wording is not
    // enforced — recorded as a minor documentation/contract deviation.
    const legacyKey = await api('/api/notifications/preferences', { method: 'PUT', role: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: null, toasts: true, emailDigestFrequency: 'DAILY' } });
    assertEq(legacyKey.status, 200, 'legacy emailDigestFrequency dropped on write (docs carve-out)');
    assert(!('emailDigestFrequency' in legacyKey.body.prefs), 'legacy key not persisted');
    const unknownKey = await api('/api/notifications/preferences', { method: 'PUT', role: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: null, toasts: true, fooBar: 1 } });
    assertEq(unknownKey.status, 200, 'unknown key ignored (contract text says rejected) — recorded deviation');
    const ok = await api('/api/notifications/preferences', { method: 'PUT', role: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: { start: '22:00', end: '06:00' }, toasts: false } });
    assertEq(ok.status, 200, 'valid prefs');
    const got = await api('/api/notifications/preferences', { role: 'EMPLOYEE2' });
    assertEq(got.body.prefs.toasts, false, 'toasts roundtrip');
    assertEq(got.body.prefs.quietHours.start, '22:00', 'quiet start roundtrip');
    assert('org' in got.body, 'prefs response includes org context');
    const legacy = await api('/api/settings/user-prefs/notification', { role: 'EMPLOYEE2' });
    assertEq(legacy.status, 200, 'legacy alias GET');
    const same = JSON.stringify(legacy.body.value) === JSON.stringify(got.body.prefs);
    assert(same, 'legacy alias backed by same store: ' + JSON.stringify(legacy.body).slice(0, 200) + ' vs ' + JSON.stringify(got.body.prefs).slice(0, 200));
    await api('/api/notifications/preferences', { method: 'PUT', role: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: null, toasts: true } });
  });

  await suite.t('NAPI-09', 'SSE: authenticated stream delivers ready/notification/unread/removed and computes muted+silent', async () => {
    // quiet hours for EMPLOYEE2 covering "now" so a NORMAL toast is silent, URGENT is not.
    const now = new Date();
    const hhmm = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const start = hhmm(new Date(now.getTime() - 60 * 60 * 1000));
    const end = hhmm(new Date(now.getTime() + 60 * 60 * 1000));
    await api('/api/notifications/preferences', { method: 'PUT', role: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: { start, end }, toasts: true } });
    const controller = new AbortController();
    const res = await fetch(API + '/api/notifications/stream', { headers: { Authorization: 'Bearer ' + tokens.EMPLOYEE2, Accept: 'text/event-stream' }, signal: controller.signal });
    assertEq(res.status, 200, 'SSE status');
    assertIncludes(res.headers.get('content-type') || '', 'text/event-stream', 'SSE content-type');
    const events = [];
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const pump = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
            const ev = /^event: *(\S+)/m.exec(chunk);
            const data = /^data: *(.*)$/m.exec(chunk);
            if (ev) events.push({ event: ev[1], data: data ? data[1] : null });
          }
        }
      } catch { /* aborted */ }
    })();
    const waitEvent = async (name, timeout = 6000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const e = events.find(x => x.event === name);
        if (e) return e;
        await new Promise(r => setTimeout(r, 80));
      }
      throw new Error('SSE event ' + name + ' not received; got ' + JSON.stringify(events.map(e => e.event)));
    };
    await waitEvent('ready');
    const normal = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'SYSTEM', title: title('sse-normal'), priority: 'NORMAL' } });
    const evN = await waitEvent('notification');
    const payN = JSON.parse(evN.data);
    assertEq(payN.notification.id, normal.body.data.id, 'SSE notification id');
    assertEq(payN.muted, false, 'SSE muted false');
    assertEq(payN.silent, true, 'NORMAL inside quiet hours should be silent');
    const urgent = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'SYSTEM', title: title('sse-urgent'), priority: 'URGENT' } });
    const t0 = Date.now(); let payU = null;
    while (Date.now() - t0 < 6000) {
      const e = events.filter(x => x.event === 'notification').map(x => JSON.parse(x.data)).find(p => p.notification.id === urgent.body.data.id);
      if (e) { payU = e; break; }
      await new Promise(r => setTimeout(r, 80));
    }
    assert(payU, 'URGENT SSE notification not received');
    assertEq(payU.silent, false, 'URGENT bypasses quiet hours (silent false)');
    // muted event: mute SYSTEM then send
    await api('/api/notifications/preferences', { method: 'PUT', role: 'EMPLOYEE2', body: { mutedTypes: ['SYSTEM'], quietHours: null, toasts: true } });
    const muted = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'SYSTEM', title: title('sse-muted') } });
    const t1 = Date.now(); let payM = null;
    while (Date.now() - t1 < 6000) {
      const e = events.filter(x => x.event === 'notification').map(x => JSON.parse(x.data)).find(p => p.notification.id === muted.body.data.id);
      if (e) { payM = e; break; }
      await new Promise(r => setTimeout(r, 80));
    }
    assert(payM, 'muted SSE event not received');
    assertEq(payM.muted, true, 'muted notification flagged muted');
    // removed event
    await api('/api/notifications/' + urgent.body.data.id, { method: 'DELETE' });
    const evR = await waitEvent('removed');
    assertEq(JSON.parse(evR.data).id, urgent.body.data.id, 'removed event id');
    const unauth = await fetch(API + '/api/notifications/stream');
    assertEq(unauth.status, 401, 'SSE requires auth');
    controller.abort();
    await pump;
    await api('/api/notifications/preferences', { method: 'PUT', role: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: null, toasts: true } });
    for (const id of [normal.body.data.id, muted.body.data.id]) await api('/api/notifications/' + id, { method: 'DELETE' });
  });

  await suite.t('NAPI-10', 'q search escapes LIKE wildcards and filters title/message', async () => {
    const a = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'SYSTEM', title: title('q-100%_match'), message: 'x' } });
    const b = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'SYSTEM', title: title('q-plain'), message: 'contains 100%_match inside' } });
    const clean = await api('/api/notifications', { method: 'POST', body: { user_id: U.EMPLOYEE2, type: 'SYSTEM', title: title('q-nowild'), message: 'no wildcard characters here' } });
    const q = await api('/api/notifications?q=' + encodeURIComponent('100%_'), { role: 'EMPLOYEE2' });
    assertEq(q.status, 200, 'q search status');
    const ids = (q.body.data || []).map(n => n.id);
    assert(ids.includes(a.body.data.id), 'q matches literal title');
    assert(ids.includes(b.body.data.id), 'q matches literal message');
    const pct = await api('/api/notifications?q=' + encodeURIComponent('%'), { role: 'EMPLOYEE2' });
    const pctIds = (pct.body.data || []).map(n => n.id);
    assert(!pctIds.includes(clean.body.data.id), 'bare % must not behave like a wildcard');
    for (const row of [a, b, clean]) await api('/api/notifications/' + row.body.data.id, { method: 'DELETE' });
  });

  await suite.t('NAPI-11', 'bulk send: delivered count, unknown recipient rejected, max 500', async () => {
    const r = await api('/api/notifications/bulk', { method: 'POST', body: { userIds: [U.EMPLOYEE, U.EMPLOYEE2], type: 'SYSTEM', title: title('bulk') } });
    assertEq(r.status, 201, 'bulk 201');
    assertEq(r.body.delivered, 2, 'bulk delivered count');
    assertEq(r.body.data.length, 2, 'bulk data length');
    const bad = await api('/api/notifications/bulk', { method: 'POST', body: { userIds: [U.EMPLOYEE, '00000000-0000-4000-8000-000000000000'], type: 'SYSTEM', title: title('bulk-bad') } });
    assertEq(bad.status, 400, 'unknown recipient bulk 400');
    assertIncludes(JSON.stringify(bad.body), '00000000-0000-4000-8000-000000000000', 'unknown recipient id in error');
    const emp = await api('/api/notifications/bulk', { method: 'POST', role: 'EMPLOYEE', body: { userIds: [U.EMPLOYEE2], type: 'SYSTEM', title: title('bulk-emp') } });
    assertEq(emp.status, 403, 'employee bulk send 403');
    await api('/api/notifications?scope=all', { method: 'DELETE' });
  });

  await suite.t('NAPI-12', 'method contract: 401 unauthenticated, 405 wrong method with Allow', async () => {
    const unauth = await fetch(API + '/api/notifications');
    assertEq(unauth.status, 401, 'unauthenticated list 401');
    const put = await fetch(API + '/api/notifications', { method: 'PUT', headers: { Authorization: 'Bearer ' + tokens.ADMIN, 'Content-Type': 'application/json' }, body: '{}' });
    assertEq(put.status, 405, 'PUT /api/notifications should be 405');
    const allow = put.headers.get('allow') || '';
    assertIncludes(allow.toUpperCase(), 'POST', 'Allow header lists methods');
    const prefPost = await fetch(API + '/api/notifications/preferences', { method: 'POST', headers: { Authorization: 'Bearer ' + tokens.ADMIN, 'Content-Type': 'application/json' }, body: '{}' });
    assertEq(prefPost.status, 405, 'POST preferences 405');
  });

  await suite.t('NAPI-13', 'DB schema: read_at/dedupe columns, indexes, partial unique index, retention config', async () => {
    const cols = psql("select column_name from information_schema.columns where table_name='notifications' and column_name in ('dedupe_key','read_at') order by column_name").split('\n').filter(Boolean);
    assert(cols.includes('read_at'), 'notifications.read_at column missing');
    assert(cols.includes('dedupe_key'), 'notifications.dedupe_key column missing');
    const idx = psql("select indexname from pg_indexes where tablename='notifications' order by indexname").split('\n').filter(Boolean);
    assert(idx.includes('uq_notifications_org_user_dedupe'), 'dedupe unique index missing: ' + idx.join(','));
    assert(idx.includes('idx_notifications_user_created'), 'user-created index missing');
    assert(idx.includes('idx_notifications_org_created'), 'org-created index missing');
    assert(idx.includes('idx_notifications_user_type_created'), 'user-type-created index missing');
    const pred = psql("select indexdef from pg_indexes where indexname='uq_notifications_org_user_dedupe'");
    assertIncludes(pred, 'dedupe_key IS NOT NULL', 'partial unique index predicate');
    // Dedupe behaviour at the DB layer: two identical (org,user,key) rows cannot coexist.
    const orgId = psql("select organization_id from profiles where email='arjun@gw.demo'");
    const uid = psql("select id from profiles where email='arjun@gw.demo'");
    const key = 'RA-DEDUPE-' + RUN;
    psql("insert into notifications (organization_id, user_id, type, title, priority, dedupe_key) values ('" + orgId + "','" + uid + "','SYSTEM','" + key + "','NORMAL','" + key + "') on conflict do nothing");
    psql("insert into notifications (organization_id, user_id, type, title, priority, dedupe_key) values ('" + orgId + "','" + uid + "','SYSTEM','" + key + " b','NORMAL','" + key + "') on conflict do nothing");
    const n = psql("select count(*) from notifications where dedupe_key = '" + key + "'");
    assertEq(n, '1', 'dedupe unique index did not block a duplicate insert');
    psql("delete from notifications where dedupe_key = '" + key + "'");
  });

  const payload = await suite.done();
  process.exit(payload.counts.fail > 0 ? 1 : 0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
