const L = require('./lib.cjs');
const sleep = L.sleep;
(async () => {
  const P = L.PREFIX;
  const j = (r) => r.status + ' ' + JSON.stringify(r.body).slice(0, 220);
  const empTok = await L.token('EMPLOYEE');
  // handshake
  const s1 = await L.openSSE({ token: empTok });
  console.log('SSE status', s1.status, 'ctype', s1.headers.get('content-type'), 'cache', s1.headers.get('cache-control'), 'accel', s1.headers.get('x-accel-buffering'));
  try {
    const ready = await s1.waitForEvent('ready', { timeout: 8000 });
    console.log('ready', JSON.stringify(ready.data));
  } catch (e) { console.log('ready ERR', e.message.slice(0,300)); }
  // admin send -> notification + unread
  const mk = await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: L.userId('EMPLOYEE'), type: 'SYSTEM', title: P + 'sse-live-' + Date.now(), priority: 'NORMAL' } });
  console.log('send', mk.status);
  try {
    const ev = await s1.waitForEvent('notification', { timeout: 8000 });
    console.log('notification event', JSON.stringify(ev.data).slice(0, 400));
  } catch (e) { console.log('notification ERR', e.message.slice(0, 400)); }
  try {
    const ev = await s1.waitForEvent('unread', { timeout: 5000 });
    console.log('unread event', JSON.stringify(ev.data));
  } catch (e) { console.log('unread ERR', e.message.slice(0, 300)); }
  // removed event
  const delId = mk.body.data.id;
  const delRes = await L.api('/api/notifications/' + delId, { method: 'DELETE', as: 'ADMIN' });
  console.log('delete', j(delRes));
  try {
    const ev = await s1.waitForEvent('removed', { timeout: 5000 });
    console.log('removed event', JSON.stringify(ev.data));
  } catch (e) { console.log('removed ERR', e.message.slice(0, 300)); }
  s1.close();

  // URGENT toast silent test with quiet hours covering now
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const start = pad(now.getHours()) + ':' + pad(Math.max(0, now.getMinutes() - 1));
  const end = pad(now.getHours()) + ':' + pad(Math.min(59, now.getMinutes() + 2));
  console.log('quiet window', start, end);
  console.log('put quiet', j(await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: [], quietHours: { start, end }, toasts: true } })));
  const s2 = await L.openSSE({ token: empTok });
  try { console.log('s2 ready', JSON.stringify((await s2.waitForEvent('ready', { timeout: 8000 })).data)); } catch (e) { console.log('s2 ready ERR', e.message.slice(0, 200)); }
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: L.userId('EMPLOYEE'), type: 'SYSTEM', title: P + 'quiet-normal-' + Date.now(), priority: 'NORMAL' } });
  try { console.log('quiet normal event', JSON.stringify((await s2.waitForEvent('notification', { timeout: 6000 })).data).slice(0, 250)); } catch (e) { console.log('quiet normal ERR', e.message.slice(0, 300)); }
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: L.userId('EMPLOYEE'), type: 'SYSTEM', title: P + 'quiet-urgent-' + Date.now(), priority: 'URGENT' } });
  try { console.log('quiet urgent event', JSON.stringify((await s2.waitForEvent('notification', { timeout: 6000 })).data).slice(0, 250)); } catch (e) { console.log('quiet urgent ERR', e.message.slice(0, 300)); }
  s2.close();
  // prefs event
  const s3 = await L.openSSE({ token: empTok });
  try { await s3.waitForEvent('ready', { timeout: 8000 }); } catch (e) {}
  console.log('prefs put', j(await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: [], quietHours: null, toasts: false } })));
  try { console.log('prefs event', JSON.stringify((await s3.waitForEvent('prefs', { timeout: 6000 })).data)); } catch (e) { console.log('prefs event ERR', e.message.slice(0, 300)); }
  s3.close();
  console.log('reset prefs', j(await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: [], quietHours: null, toasts: true } })));
  // muted SSE: currently muted reads break, but SSE notification event may still work
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: ['SYSTEM'], quietHours: null, toasts: true } });
  const s4 = await L.openSSE({ token: empTok });
  try { console.log('s4 ready(muted)', JSON.stringify((await s4.waitForEvent('ready', { timeout: 6000 })).data)); } catch (e) { console.log('s4 ready ERR', e.message.slice(0, 200)); }
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: L.userId('EMPLOYEE'), type: 'SYSTEM', title: P + 'muted-sse-' + Date.now() } });
  try { console.log('muted event', JSON.stringify((await s4.waitForEvent('notification', { timeout: 6000 })).data).slice(0, 250)); } catch (e) { console.log('muted event ERR', e.message.slice(0, 300)); }
  s4.close();
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: [], quietHours: null, toasts: true } });
  // announcement fanout
  const ann = await L.api('/api/announcements', { method: 'POST', as: 'ADMIN', body: { title: P + 'announce-' + Date.now(), content: 'E2E announcement content', priority: 'NORMAL' } });
  console.log('announcement', ann.status, JSON.stringify(ann.body).slice(0, 200));
  if (ann.status === 201 || ann.status === 200) {
    const id = ann.body.id || (ann.body.data && ann.body.data.id);
    const rows = L.dbRows("select user_id, dedupe_key from notifications where dedupe_key = 'announcement:" + id + "'");
    console.log('fanout rows', rows.length, JSON.stringify(rows.slice(0, 3)));
    const recipients = L.dbCount('profiles');
    console.log('profiles', recipients);
    console.log('announcement id', id);
  }
  // delete no-param safety as ADMIN
  const adminId = L.userId('ADMIN');
  const mkAdmin = await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: adminId, type: 'SYSTEM', title: P + 'scope-admin-' + Date.now() } });
  const mkEmp = await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: L.userId('EMPLOYEE2'), type: 'SYSTEM', title: P + 'scope-emp-' + Date.now() } });
  const dNoParam = await L.api('/api/notifications', { method: 'DELETE', as: 'ADMIN' });
  console.log('delete no-param', j(dNoParam));
  console.log('admin fixture rows left', L.dbCount('notifications', "id = '" + mkAdmin.body.data.id + "'"), 'emp2 fixture rows left', L.dbCount('notifications', "id = '" + mkEmp.body.data.id + "'"));
  // all=1 recipient identity
  const allRes = await L.api('/api/notifications?all=1&limit=2', { as: 'ADMIN' });
  console.log('all=1 keys', allRes.status, JSON.stringify(allRes.body.data && allRes.body.data[0] ? Object.keys(allRes.body.data[0]) : null));
  console.log('cleanup', JSON.stringify(L.cleanupPrefix()));
})().catch(e => { console.error('PROBE FAIL', e); process.exit(1); });