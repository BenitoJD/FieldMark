const L = require('./lib.cjs');
const sleep = L.sleep;
(async () => {
  const P = L.PREFIX;
  const uid = L.userId('EMPLOYEE2');
  const tok = await L.token('EMPLOYEE2');
  const pad = (n) => String(n).padStart(2, '0');
  function windowAroundNow(beforeMin) {
    const d = new Date();
    const s = new Date(d.getTime() - (beforeMin || 2) * 60000);
    const e = new Date(d.getTime() + 3 * 60000);
    return pad(s.getHours()) + ':' + pad(s.getMinutes()) + '-' + pad(e.getHours()) + ':' + pad(e.getMinutes());
  }
  const w = windowAroundNow(2).split('-');
  console.log('server-now local', new Date().toString(), 'window', w);
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: { start: w[0], end: w[1] }, toasts: true } });
  const s = await L.openSSE({ token: tok });
  await sleep(400);
  async function sendAndCheck(priority, type) {
    const title = P + 'silent-' + priority + '-' + Date.now();
    await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: type || 'SYSTEM', title, priority } });
    for (let i = 0; i < 40; i++) {
      const ev = s.events.find(e => e.event === 'notification' && e.data && e.data.notification && e.data.notification.title === title);
      if (ev) return { muted: ev.data.muted, silent: ev.data.silent };
      await sleep(100);
    }
    return 'TIMEOUT';
  }
  console.log('quiet NORMAL', JSON.stringify(await sendAndCheck('NORMAL')));
  console.log('quiet HIGH', JSON.stringify(await sendAndCheck('HIGH')));
  console.log('quiet URGENT', JSON.stringify(await sendAndCheck('URGENT')));
  s.close();
  // start === end -> disabled
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: { start: w[0], end: w[0] }, toasts: true } });
  const s2 = await L.openSSE({ token: tok });
  await sleep(400);
  const titleEq = P + 'quiet-eq-' + Date.now();
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'SYSTEM', title: titleEq, priority: 'NORMAL' } });
  await sleep(500);
  const evEq = s2.events.find(e => e.event === 'notification' && e.data && e.data.notification && e.data.notification.title === titleEq);
  console.log('start===end disabled -> silent', evEq && evEq.data.silent);
  s2.close();
  // org inherit: set org quiet hours window, user quietHours null
  const origCfg = L.dbVal("select value::text from settings where key = 'notification_config' limit 1");
  console.log('orig cfg', origCfg && origCfg.slice(0, 160));
  const cfg = JSON.parse(origCfg);
  cfg.quietHours = { start: w[0], end: w[1] };
  L.psql("update settings set value = " + L.q(JSON.stringify(cfg)) + "::jsonb where key = 'notification_config'");
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: null, toasts: true } });
  const s3 = await L.openSSE({ token: tok });
  await sleep(400);
  const titleInh = P + 'quiet-inherit-' + Date.now();
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'SYSTEM', title: titleInh, priority: 'NORMAL' } });
  await sleep(500);
  const evInh = s3.events.find(e => e.event === 'notification' && e.data && e.data.notification && e.data.notification.title === titleInh);
  console.log('org inherit -> silent', evInh && evInh.data.silent);
  s3.close();
  // user quietHours false overrides org
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: false, toasts: true } });
  const s4 = await L.openSSE({ token: tok });
  await sleep(400);
  const titleOff = P + 'quiet-off-' + Date.now();
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'SYSTEM', title: titleOff, priority: 'NORMAL' } });
  await sleep(500);
  const evOff = s4.events.find(e => e.event === 'notification' && e.data && e.data.notification && e.data.notification.title === titleOff);
  console.log('user false overrides org -> silent', evOff && evOff.data.silent);
  s4.close();
  // restore
  L.psql("update settings set value = " + L.q(origCfg) + "::jsonb where key = 'notification_config'");
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: null, toasts: true } });
  // muted list semantics
  const tag = P + 'mutelist-' + Date.now();
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'LEAVE', title: tag + '-leave' } });
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'SYSTEM', title: tag + '-system' } });
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE2', body: { mutedTypes: ['LEAVE'], quietHours: null, toasts: true } });
  const def = await L.api('/api/notifications?q=' + encodeURIComponent(tag), { as: 'EMPLOYEE2' });
  console.log('muted default order', JSON.stringify((def.body.data || []).map(n => n.type)));
  const inc = await L.api('/api/notifications?include_muted=1&q=' + encodeURIComponent(tag), { as: 'EMPLOYEE2' });
  console.log('include_muted', JSON.stringify((inc.body.data || []).map(n => n.type)));
  const cnt = await L.api('/api/notifications/counts', { as: 'EMPLOYEE2' });
  console.log('counts byType', JSON.stringify(cnt.body.byType), 'total', cnt.body.total);
  console.log('db rows for tag', L.dbCount('notifications', "title like " + L.q(tag + '%')));
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE2', body: { mutedTypes: [], quietHours: null, toasts: true } });
  console.log('cleanup', JSON.stringify(L.cleanupPrefix()));
})().catch(e => { console.error('PROBE FAIL', e); process.exit(1); });