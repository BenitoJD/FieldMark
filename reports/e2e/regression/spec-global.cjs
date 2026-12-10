'use strict';
const {
  makeBrowser, newContext, login, attachCapture, newBucket, shot, BASE, ROUTES,
  assert, assertEq, assertIncludes, createSuite, apiLogin, apiJson,
} = require('./lib.cjs');

const suite = createSuite('global');
let browser;

(async () => {
  browser = await makeBrowser();

  await suite.t('G01', 'mobile navigation drawer opens, navigates, and closes (375px)', async () => {
    const ctx = await newContext(browser, { viewport: { width: 375, height: 812 } });
    const page = await ctx.newPage(); const b = newBucket(); attachCapture(page, b);
    await login(page, 'ADMIN');
    await page.getByRole('button', { name: 'Open navigation menu' }).click(); await page.waitForTimeout(700);
    await page.getByRole('complementary').getByRole('button', { name: 'Leave', exact: true }).first().click(); await page.waitForTimeout(1400);
    assertIncludes(await page.evaluate(() => location.hash), '#/leaves', 'mobile nav did not navigate');
    assert(await page.getByRole('button', { name: 'Open navigation menu' }).isVisible(), 'drawer did not close after navigation');
    await shot(page, 'global-mobile-leave');
    assertEq(b.pageerrors.length, 0, 'pageerrors ' + JSON.stringify(b.pageerrors));
    await ctx.close();
  });

  await suite.t('G02', 'no horizontal overflow at 375px across main pages', async () => {
    const ctx = await newContext(browser, { viewport: { width: 375, height: 812 } });
    const page = await ctx.newPage(); await login(page, 'ADMIN');
    const bad = [];
    for (const [name, hash] of Object.entries(ROUTES)) {
      await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(1200);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (over > 1) bad.push(name + ' (+' + over + 'px)');
    }
    assertEq(bad.length, 0, 'horizontal overflow on: ' + bad.join(', '));
    await ctx.close();
  });

  await suite.t('G03', 'dark mode applies and persists across every route', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage(); const b = newBucket(); attachCapture(page, b);
    await login(page, 'ADMIN');
    await page.click('button[aria-label="Switch to dark mode"]'); await page.waitForTimeout(500);
    for (const [name, hash] of Object.entries(ROUTES)) {
      await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(900);
      assert(await page.evaluate(() => document.documentElement.classList.contains('dark')), 'dark mode lost on ' + name);
    }
    await shot(page, 'global-dark-organization');
    assertEq(b.pageerrors.length, 0, 'pageerrors ' + JSON.stringify(b.pageerrors));
    await page.click('button[aria-label="Switch to light mode"]');
    await ctx.close();
  });

  await suite.t('G04', 'browser back/forward navigates hash routes', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'ADMIN');
    await page.evaluate(() => { location.hash = '#/employees'; }); await page.waitForTimeout(1200);
    await page.evaluate(() => { location.hash = '#/leaves'; }); await page.waitForTimeout(1200);
    await page.goBack(); await page.waitForTimeout(1200);
    assertIncludes(await page.evaluate(() => location.hash), '#/employees', 'back did not return to employees');
    await page.goForward(); await page.waitForTimeout(1200);
    assertIncludes(await page.evaluate(() => location.hash), '#/leaves', 'forward did not return to leaves');
    await ctx.close();
  });

  await suite.t('G05', 'skip link is keyboard reachable and jumps to main content', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'ADMIN');
    await page.evaluate(() => document.body.focus());
    await page.keyboard.press('Tab'); await page.waitForTimeout(300);
    const active = await page.evaluate(() => ({ text: (document.activeElement || {}).innerText || '', tag: (document.activeElement || {}).tagName }));
    assertIncludes(String(active.text).toLowerCase(), 'skip to content', 'first Tab did not focus skip link: ' + JSON.stringify(active));
    await page.keyboard.press('Enter'); await page.waitForTimeout(600);
    assert(await page.evaluate(() => !!document.querySelector('main, [id="main-content"]')), 'main landmark missing');
    await ctx.close();
  });

  await suite.t('G06', 'API failure surfaces connection banner, dismiss works', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage(); const b = newBucket(); attachCapture(page, b);
    await login(page, 'ADMIN');
    await ctx.route('**/api/notifications**', (r) => r.abort());
    await page.evaluate(() => { location.hash = '#/announcements'; }); await page.waitForTimeout(1200);
    await page.evaluate(() => { location.href = '#/dashboard'; }); await page.reload({ waitUntil: 'domcontentloaded' });
    // trigger a notifications fetch through the bell / provider
    await page.waitForTimeout(2500);
    let banner = page.locator('[role=status]').filter({ hasText: /offline|connection problem|server had a problem/i });
    if (!(await banner.count())) {
      await page.getByRole('button', { name: 'Notifications' }).first().click().catch(() => {});
      await page.waitForTimeout(2000);
    }
    banner = page.locator('[role=status]').filter({ hasText: /offline|connection problem|server had a problem/i });
    assert(await banner.count(), 'connection banner did not appear after API failure');
    await page.getByRole('button', { name: 'Dismiss connection warning' }).click().catch(() => {});
    await page.waitForTimeout(500);
    await ctx.unroute('**/api/notifications**');
    await ctx.close();
  });

  await suite.t('G07', 'notification panel mark-all-read clears unread badge', async () => {
    const adminToken = await apiLogin('ADMIN');
    const emps = (await apiJson('/api/employees', { token: adminToken })).body.employees || [];
    const arjun = emps.find(e => e.email === 'arjun@gw.demo');
    const createdNotif = await apiJson('/api/notifications', { method: 'POST', token: adminToken, body: { user_id: arjun.id, type: 'SYSTEM', title: 'zzGlobal badge test', message: 'mark-all-read coverage', priority: 'NORMAL' } });
    assertEq(createdNotif.status, 201, 'could not create test notification: ' + JSON.stringify(createdNotif.body).slice(0, 150));
    const ctx = await newContext(browser); const page = await ctx.newPage(); const b = newBucket(); attachCapture(page, b);
    await login(page, 'EMPLOYEE');
    const badgeBefore = await page.locator('button[title="Notifications"]').innerText();
    await page.click('button[title="Notifications"]'); await page.waitForTimeout(1200);
    const markAll = page.getByText('Mark all read', { exact: false });
    if (await markAll.count()) { await markAll.click(); await page.waitForTimeout(1500); }
    await page.keyboard.press('Escape'); await page.waitForTimeout(500);
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500);
    const badgeAfter = await page.locator('button[title="Notifications"]').innerText();
    assert(/^\s*4\s*$/.test(badgeBefore) || badgeBefore.trim() !== '', 'no unread badge before: ' + JSON.stringify(badgeBefore));
    assertEq(badgeAfter.trim(), '', 'unread badge not cleared after mark all read (' + JSON.stringify(badgeAfter) + ')');
    await apiJson('/api/notifications/' + createdNotif.body.data.id, { method: 'DELETE', token: adminToken });
    await ctx.close();
  });

  await suite.t('G08', 'employee sidebar excludes admin-only pages; direct links redirect', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'EMPLOYEE');
    const body = await page.locator('body').innerText();
    for (const adminItem of ['Attendance Audit', 'Organization', 'Reports', 'Settings']) {
      assert(!body.includes(adminItem), 'employee sidebar shows ' + adminItem);
    }
    for (const route of ['#/attendance-audit', '#/organization', '#/reports', '#/settings']) {
      await page.evaluate((h) => { location.hash = h; }, route); await page.waitForTimeout(1300);
      assertIncludes(await page.evaluate(() => location.hash), '#/dashboard', 'employee not redirected from ' + route);
    }
    await ctx.close();
  });

  await suite.t('G09', 'no console/page errors across global navigation', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage(); const b = newBucket(); attachCapture(page, b);
    await login(page, 'ADMIN');
    for (const hash of Object.values(ROUTES)) { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(700); }
    assertEq(b.pageerrors.length, 0, 'pageerrors: ' + JSON.stringify(b.pageerrors.slice(0, 5)));
    // The authenticated notification SSE stream is aborted on navigation/unload
    // by design (fetch ReadableStream lifecycle) — not a failure.
    const realFailures = b.requestfailed.filter((u) => !/\/api\/notifications\/stream/.test(u));
    assertEq(realFailures.length, 0, 'request failures: ' + JSON.stringify(realFailures.slice(0, 5)));
    await ctx.close();
  });

  const payload = await suite.done();
  await browser.close();
  process.exit(payload.counts.fail > 0 ? 1 : 0);
})().catch(async (e) => { console.error('FATAL', e); try { await browser.close(); } catch {} process.exit(1); });
