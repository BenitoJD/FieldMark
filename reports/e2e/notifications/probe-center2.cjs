const L = require('./lib.cjs'); const U = require('./ui.cjs');
(async () => {
  const b = await L.makeBrowser();
  const sess = await L.openSession(b, 'EMPLOYEE');
  await sess.goto('#/notifications', 3000);
  console.log('hash', await sess.page.evaluate(() => location.hash));
  console.log('main', JSON.stringify((await L.mainText(sess.page)).slice(0, 500)));
  console.log('console', JSON.stringify(sess.bucket.console.slice(0, 5)));
  console.log('pageerrors', JSON.stringify(sess.bucket.pageerrors.slice(0, 5)));
  console.log('http', JSON.stringify(sess.bucket.httpErrors.slice(0, 5)));
  console.log('h1 count', await sess.page.getByRole('heading', { level: 1 }).count());
  console.log('h1 texts', JSON.stringify(await sess.page.getByRole('heading', { level: 1 }).allInnerTexts()));
  console.log('h2', JSON.stringify(await sess.page.getByRole('heading', { level: 2 }).allInnerTexts()));
  await sess.shot('probe-center-state');
  await sess.close(); await b.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });