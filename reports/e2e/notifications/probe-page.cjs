const L = require('./lib.cjs'); const F = require('./fixtures.cjs');
(async () => {
  const tag = F.title('pagedbg-' + Math.random().toString(36).slice(2, 6));
  for (let i = 0; i < 25; i++) { await F.makeNotification({ to: 'EMPLOYEE', title: tag + '-' + String(i).padStart(3, '0'), type: 'SYSTEM' }); await L.sleep(6); }
  let cursor = null; let n = 0;
  do {
    const res = await L.api('/api/notifications' + '?q=' + encodeURIComponent(tag) + '&limit=10' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { as: 'EMPLOYEE' });
    console.log('page', n, 'status', res.status, 'rows', res.body.data.length, 'total', res.body.total, 'hasMore', res.body.page.hasMore, 'next', res.body.page.nextCursor && res.body.page.nextCursor.slice(0, 40));
    console.log('  titles', res.body.data.map(r => r.title.slice(tag.length)).join(','));
    cursor = res.body.page.nextCursor; n++;
    if (n > 5) break;
  } while (cursor);
  console.log('pages', n);
  console.log('db count', L.dbCount('notifications', "title like " + L.q(tag + '%')));
  console.log('cleanup', JSON.stringify(L.cleanupPrefix()));
})().catch(e => { console.error(e); process.exit(1); });