const L = require('./lib.cjs'); const F = require('./fixtures.cjs');
(async () => {
  const tag = F.title('cursordbg-' + Math.random().toString(36).slice(2, 6));
  for (let i = 0; i < 5; i++) { await F.makeNotification({ to: 'EMPLOYEE', title: tag + '-' + i }); await L.sleep(10); }
  const p1 = await L.api('/api/notifications?q=' + encodeURIComponent(tag) + '&limit=2', { as: 'EMPLOYEE' });
  console.log('p1 titles', p1.body.data.map(r => r.title.slice(-1)), 'cursor', p1.body.page.nextCursor);
  const decoded = Buffer.from(p1.body.page.nextCursor, 'base64url').toString('utf8');
  console.log('decoded', decoded);
  const [iso, id] = decoded.split('|');
  console.log('last row created', p1.body.data[1].created, 'id', p1.body.data[1].id);
  console.log('iso from dto', new Date(p1.body.data[1].created).toISOString());
  const rows = L.dbRows("select title, created::text, id from notifications where title like " + L.q(tag + '%') + " order by created desc, id desc");
  console.log('db rows', JSON.stringify(rows));
  console.log('rowcomp count', L.dbVal("select count(*) from notifications where title like " + L.q(tag + '%') + " and (created, id) < ('" + iso + "'::timestamptz, '" + id + "'::uuid)"));
  console.log('simple count', L.dbVal("select count(*) from notifications where title like " + L.q(tag + '%') + " and created < '" + iso + "'::timestamptz"));
  const p2 = await L.api('/api/notifications?q=' + encodeURIComponent(tag) + '&limit=2&cursor=' + encodeURIComponent(p1.body.page.nextCursor), { as: 'EMPLOYEE' });
  console.log('p2', p2.status, p2.body.data && p2.body.data.length, JSON.stringify(p2.body.page));
  console.log('create type', L.dbVal("select data_type from information_schema.columns where table_name='notifications' and column_name='created'"));
  console.log('cleanup', JSON.stringify(L.cleanupPrefix()));
})().catch(e => { console.error(e); process.exit(1); });