const L = require('./lib.cjs');
(async () => {
  const P = L.PREFIX;
  const j = (r) => r.status + ' ' + JSON.stringify(r.body).slice(0, 260);
  const prefs = (body) => L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body });
  console.log('put valid', j(await prefs({ mutedTypes: ['LEAVE'], quietHours: null, toasts: false })));
  console.log('get after', j(await L.api('/api/notifications/preferences', { as: 'EMPLOYEE' })));
  console.log('put partial', j(await prefs({ mutedTypes: ['SYSTEM'] })));
  console.log('put unknown key', j(await prefs({ mutedTypes: [], quietHours: null, toasts: true, foo: 1 })));
  console.log('put bad type', j(await prefs({ mutedTypes: ['BOGUS'], quietHours: null, toasts: true })));
  console.log('put bad hh', j(await prefs({ mutedTypes: [], quietHours: { start: '25:00', end: '06:00' }, toasts: true })));
  console.log('put bad hh2', j(await prefs({ mutedTypes: [], quietHours: { start: '9:5', end: '06:00' }, toasts: true })));
  console.log('put quiet string', j(await prefs({ mutedTypes: [], quietHours: 'inherit', toasts: true })));
  console.log('put quiet false', j(await prefs({ mutedTypes: [], quietHours: false, toasts: true })));
  console.log('put quiet eq', j(await prefs({ mutedTypes: [], quietHours: { start: '22:00', end: '22:00' }, toasts: true })));
  console.log('put bad toasts', j(await prefs({ mutedTypes: [], quietHours: null, toasts: 'yes' })));
  console.log('reset', j(await prefs({ mutedTypes: [], quietHours: null, toasts: true })));
  // alias
  console.log('alias get', j(await L.api('/api/settings/user-prefs/notification', { as: 'EMPLOYEE' })));
  console.log('alias put', j(await L.api('/api/settings/user-prefs/notification', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: ['REVIEW'], quietHours: null, toasts: true, emailDigestFrequency: 'DAILY' } })));
  console.log('new get after alias', j(await L.api('/api/notifications/preferences', { as: 'EMPLOYEE' })));
  console.log('alias get after', j(await L.api('/api/settings/user-prefs/notification', { as: 'EMPLOYEE' })));
  // muted visibility
  const uid = L.userId('EMPLOYEE');
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: ['LEAVE'], quietHours: null, toasts: true } });
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'LEAVE', title: P + 'muted-leave-' + Date.now() } });
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'SYSTEM', title: P + 'muted-system-' + Date.now() } });
  console.log('list default', j(await L.api('/api/notifications?q=' + encodeURIComponent(P + 'muted'), { as: 'EMPLOYEE' })));
  console.log('list include_muted', j(await L.api('/api/notifications?include_muted=1&q=' + encodeURIComponent(P + 'muted'), { as: 'EMPLOYEE' })));
  console.log('unread default', j(await L.api('/api/notifications/unread-count', { as: 'EMPLOYEE' })));
  await L.api('/api/notifications/preferences', { method: 'PUT', as: 'EMPLOYEE', body: { mutedTypes: [], quietHours: null, toasts: true } });
  // cross-user patch attempts with fresh fixture
  const mk = await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'SYSTEM', title: P + 'cross-user-' + Date.now() } });
  const id = mk.body.data.id;
  console.log('patch other as EMPLOYEE2', j(await L.api('/api/notifications/' + id, { method: 'PATCH', as: 'EMPLOYEE2', body: { is_read: true } })));
  console.log('patch other as MANAGER', j(await L.api('/api/notifications/' + id, { method: 'PATCH', as: 'MANAGER', body: { is_read: true } })));
  console.log('patch other as HR', j(await L.api('/api/notifications/' + id, { method: 'PATCH', as: 'HR', body: { is_read: true } })));
  console.log('patch other as EMPLOYEE', j(await L.api('/api/notifications/' + id, { method: 'PATCH', as: 'EMPLOYEE', body: { is_read: true } })));
  console.log('delete other as EMPLOYEE2', j(await L.api('/api/notifications/' + id, { method: 'DELETE', as: 'EMPLOYEE2' })));
  console.log('delete other as ADMIN', j(await L.api('/api/notifications/' + id, { method: 'DELETE', as: 'ADMIN' })));
  // all=1 shape
  await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'SYSTEM', title: P + 'allshape-' + Date.now() } });
  console.log('all=1', j(await L.api('/api/notifications?all=1&q=' + encodeURIComponent(P + 'allshape'), { as: 'ADMIN' })));
  console.log('all=1 recipientId', j(await L.api('/api/notifications?all=1&recipientId=' + uid, { as: 'ADMIN' })));
  // title 201 again
  console.log('title201 direct', j(await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'SYSTEM', title: 'T'.repeat(201) } })));
  console.log('title200', j(await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: { user_id: uid, type: 'SYSTEM', title: 'T'.repeat(199) + 'AB' } })));
  // malformed json
  console.log('malformed', j(await L.api('/api/notifications', { method: 'POST', as: 'ADMIN', body: '{bad json' })));
  console.log('cleanup', JSON.stringify(L.cleanupPrefix()));
})().catch(e => { console.error('PROBE FAIL', e); process.exit(1); });