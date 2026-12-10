const L = require('./lib.cjs'); const F = require('./fixtures.cjs');
(async () => {
  const P = L.PREFIX;
  const tag = Math.random().toString(36).slice(2, 6);
  const uid = L.userId('EMPLOYEE');
  const types = ['ANNOUNCEMENT', 'LEAVE', 'ATTENDANCE', 'REVIEW', 'SYSTEM'];
  const prios = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];
  for (let i = 0; i < 8; i++) {
    await F.makeNotification({ to: 'EMPLOYEE', type: types[i % types.length], priority: prios[i % prios.length], title: P + 'ui-' + tag + '-' + i + ' Title', message: 'Probe message body ' + i, action_url: i % 3 === 0 ? 'announcements' : (i % 3 === 1 ? 'notifications' : undefined) });
    await L.sleep(20);
  }
  const browser = await L.makeBrowser();
  const sess = await L.openSession(browser, 'EMPLOYEE');
  const page = sess.page;
  const dump = async (label) => {
    const btns = await page.locator('button:visible').evaluateAll(els => els.slice(0, 40).map(e => ({ t: (e.innerText || '').trim().slice(0, 60), aria: e.getAttribute('aria-label'), title: e.getAttribute('title'), testid: e.getAttribute('data-testid') })));
    const links = await page.locator('a:visible').evaluateAll(els => els.slice(0, 20).map(e => ({ t: (e.innerText || '').trim().slice(0, 50), href: e.getAttribute('href') })));
    const inputs = await page.locator('input:visible, select:visible, textarea:visible').evaluateAll(els => els.slice(0, 20).map(e => ({ tag: e.tagName, type: e.getAttribute('type'), name: e.getAttribute('name'), id: e.id, aria: e.getAttribute('aria-label'), placeholder: e.getAttribute('placeholder'), ph: e.getAttribute('placeholder'), testid: e.getAttribute('data-testid') })));
    console.log('=== ' + label + ' ===');
    console.log('buttons', JSON.stringify(btns));
    console.log('links', JSON.stringify(links));
    console.log('inputs', JSON.stringify(inputs));
    const main = await L.mainText(page);
    console.log('mainText', JSON.stringify(main.slice(0, 1200)));
  };
  await page.waitForTimeout(800);
  const bellInfo = await page.locator('button[aria-label*="otification" i], button[title*="otification" i], header button:has-text("Notifications")').first().evaluate(e => ({ html: e.outerHTML.slice(0, 500) })).catch(e => ({ err: e.message }));
  console.log('bell outer', JSON.stringify(bellInfo));
  await L.openBell(page);
  await page.waitForTimeout(500);
  const dlg = await page.locator('[role="dialog"]:visible, [aria-modal="true"]:visible, div.fixed.inset-0:visible').last();
  console.log('panel html head', JSON.stringify((await dlg.evaluate(e => e.outerHTML)).slice(0, 2000)));
  console.log('panel text', JSON.stringify((await dlg.innerText()).slice(0, 1200)));
  await sess.shot('probe-bell-panel');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await sess.goto('#/notifications', 1800);
  await dump('notifications page');
  await sess.shot('probe-center');
  // prefs modal via bell
  await L.openBell(page);
  await page.waitForTimeout(500);
  const btns2 = await page.locator('[role="dialog"] button, [aria-modal="true"] button').evaluateAll(els => els.map(e => ({ t: (e.innerText || '').trim().slice(0, 40), aria: e.getAttribute('aria-label'), title: e.getAttribute('title') })));
  console.log('bell buttons', JSON.stringify(btns2));
  console.log('console', JSON.stringify(sess.bucket.console.slice(0, 5)));
  console.log('httpErrors', JSON.stringify(sess.bucket.httpErrors.slice(0, 5)));
  await sess.close();
  // admin console
  const adm = await L.openSession(browser, 'ADMIN');
  await adm.goto('#/admin-notifications', 2500);
  await dump('admin notifications');
  await adm.shot('probe-admin');
  console.log('adm console', JSON.stringify(adm.bucket.console.slice(0, 5)));
  console.log('adm httpErrors', JSON.stringify(adm.bucket.httpErrors.slice(0, 8)));
  await adm.close();
  await browser.close();
  console.log('cleanup', JSON.stringify(L.cleanupPrefix()));
})().catch(e => { console.error('PROBE UI FAIL', e); process.exit(1); });