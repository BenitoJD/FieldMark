const L = require('./lib.cjs'); const F = require('./fixtures.cjs'); const U = require('./ui.cjs');
(async () => {
  // 1) cursor with identical timestamps (single INSERT)
  const prefix = U.insertNotifications('EMPLOYEE', 45, { titlePrefix: 'cursor-same' });
  const p1 = await L.api('/api/notifications?limit=20', { as: 'EMPLOYEE' });
  console.log('p1', p1.body.data.length, 'hasMore', p1.body.page.hasMore, 'total', p1.body.total);
  const p2 = await L.api('/api/notifications?limit=20&cursor=' + encodeURIComponent(p1.body.page.nextCursor), { as: 'EMPLOYEE' });
  console.log('p2', p2.body.data.length, 'hasMore', p2.body.page.hasMore, 'total', p2.body.total);
  const p3 = await L.api('/api/notifications?limit=20&cursor=' + encodeURIComponent(p2.body.page.nextCursor), { as: 'EMPLOYEE' });
  console.log('p3', p3.body.data.length, 'hasMore', p3.body.page.hasMore);
  console.log('db count emp', L.dbCount('notifications', 'user_id = ' + L.q(L.userId('EMPLOYEE'))));
  // 2) search input fill behavior in center
  const b = await L.makeBrowser();
  const sess = await L.openSession(b, 'EMPLOYEE');
  await sess.goto('#/notifications', 2500);
  await U.waitCenterReady(sess.page);
  const input = sess.page.getByLabel('Search notifications');
  console.log('input count', await input.count());
  await input.fill('zzz-no-such-notification');
  await sess.page.waitForTimeout(1200);
  console.log('input value', await input.inputValue());
  const main = await L.mainText(sess.page);
  console.log('has filtered empty', main.includes('No notifications match those filters'), 'has matching', main.includes('matching'));
  console.log('main head', JSON.stringify(main.slice(0, 400)));
  await sess.shot('probe-search-state');
  await sess.close(); await b.close();
  console.log('cleanup', JSON.stringify(U.cleanupAllE2E()));
})().catch(e => { console.error('FAIL', e); process.exit(1); });