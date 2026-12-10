const L = require('./lib.cjs');
(async () => {
  const P = L.PREFIX;
  const j = (r) => r.status + ' ' + JSON.stringify(r.body).slice(0, 300);
  const uid = L.userId('EMPLOYEE');
  console.log('A list no params', j(await L.api('/api/notifications', { as: 'EMPLOYEE' })));
  console.log('B unread', j(await L.api('/api/notifications/unread-count', { as: 'EMPLOYEE' })));
  console.log('C prefs', j(await L.api('/api/notifications/preferences', { as: 'EMPLOYEE' })));
  console.log('D list q=zzz', j(await L.api('/api/notifications?q=zzz', { as: 'EMPLOYEE' })));
  console.log('E list q=probe', j(await L.api('/api/notifications?q=probe', { as: 'EMPLOYEE' })));
  console.log('F list q=E2E-NT', j(await L.api('/api/notifications?q=' + encodeURIComponent('E2E-NT'), { as: 'EMPLOYEE' })));
  console.log('G mute LEAVE', j(await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: ['LEAVE'], quietHours: null, toasts: true } })));
  console.log('H list after mute', j(await L.api('/api/notifications', { as: 'EMPLOYEE' })));
  console.log('I unread after mute', j(await L.api('/api/notifications/unread-count', { as: 'EMPLOYEE' })));
  console.log('J list q after mute', j(await L.api('/api/notifications?q=zzz', { as: 'EMPLOYEE' })));
  console.log('K counts after mute', j(await L.api('/api/notifications/counts', { as: 'EMPLOYEE' })));
  console.log('L unmute', j(await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: [], quietHours: null, toasts: true } })));
  console.log('M list after unmute', j(await L.api('/api/notifications', { as: 'EMPLOYEE' })));
  // create a LEAVE row then mute LEAVE and list again
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'LEAVE', title: P + 'mute-repro-' + Date.now() } });
  console.log('N list before mute with LEAVE', j(await L.api('/api/notifications?type=LEAVE', { as: 'EMPLOYEE' })));
  console.log('O mute LEAVE', j(await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: ['LEAVE'], quietHours: null, toasts: true } })));
  console.log('P list after mute', j(await L.api('/api/notifications', { as: 'EMPLOYEE' })));
  console.log('Q unread after mute', j(await L.api('/api/notifications/unread-count', { as: 'EMPLOYEE' })));
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: [], quietHours: null, toasts: true } });
  console.log('cleanup', JSON.stringify(L.cleanupPrefix()));
})().catch(e => { console.error('PROBE FAIL', e); process.exit(1); });