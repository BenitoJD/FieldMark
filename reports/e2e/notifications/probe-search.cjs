const L = require('./lib.cjs'); const F = require('./fixtures.cjs'); const U = require('./ui.cjs');
(async () => {
  const tag = F.title('srch-dbg');
  for (let i = 0; i < 6; i++) await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title: tag + '-' + i, message: 'm' + i });
  const b = await L.makeBrowser();
  const sess = await L.openSession(b, 'EMPLOYEE');
  await sess.goto('#/notifications', 2500);
  await U.waitCenterReady(sess.page);
  const input = sess.page.getByLabel('Search notifications');
  console.log('input count', await input.count());
  await input.fill('zzz-no-such-notification');
  await sess.page.waitForTimeout(1500);
  console.log('input value', await input.inputValue());
  const main = await L.mainText(sess.page);
  console.log('filtered empty?', main.includes('No notifications match those filters'), '| matching?', main.includes('matching'), '| rows', await sess.page.locator('#notif-tabpanel li').count());
  console.log('head', JSON.stringify(main.slice(0, 300)));
  await sess.close(); await b.close();
  console.log('cleanup', JSON.stringify(U.cleanupAllE2E()));
})().catch(e => { console.error('FAIL', e); process.exit(1); });