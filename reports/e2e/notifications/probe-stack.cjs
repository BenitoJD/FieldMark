const L = require('./lib.cjs');
(async () => {
  const b = await L.makeBrowser();
  const ctx = await L.newContext(b);
  const page = await ctx.newPage();
  const errs = []; const logs = [];
  page.on('pageerror', e => errs.push(String(e && e.stack ? e.stack : e).slice(0, 1500)));
  page.on('console', m => { if (m.type() === 'error') logs.push(m.text().slice(0, 300)); });
  page.on('response', r => { if (r.url().includes('/src/') && r.status() >= 400) logs.push('HTTP ' + r.status() + ' ' + r.url()); });
  await page.goto(L.BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  console.log('errors', JSON.stringify(errs, null, 1));
  console.log('console', JSON.stringify(logs.slice(0, 8), null, 1));
  const root = await page.evaluate(() => { const r = document.getElementById('root'); return r ? r.innerHTML.slice(0, 300) : 'no-root'; });
  console.log('root', JSON.stringify(root));
  await ctx.close(); await b.close();
})().catch(e => { console.error(e); process.exit(1); });