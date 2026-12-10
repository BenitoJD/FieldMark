const L = require('./lib.cjs');
(async () => {
  const b = await L.makeBrowser();
  const ctx = await L.newContext(b);
  const page = await ctx.newPage();
  const bucket = L.newBucket(); L.attachCapture(page, bucket);
  await page.goto(L.BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);
  console.log('url', page.url());
  console.log('body text', JSON.stringify((await page.locator('body').innerText()).slice(0, 800)));
  console.log('html len', (await page.content()).length);
  console.log('console', JSON.stringify(bucket.console.slice(0, 10)));
  console.log('pageerrors', JSON.stringify(bucket.pageerrors.slice(0, 10)));
  console.log('httpErrors', JSON.stringify(bucket.httpErrors.slice(0, 10)));
  console.log('requestfailed', JSON.stringify(bucket.requestfailed.slice(0, 10)));
  await L.shot(page, 'probe-login-state');
  await ctx.close(); await b.close();
})().catch(e => { console.error(e); process.exit(1); });