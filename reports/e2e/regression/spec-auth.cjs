'use strict';
const {
  makeBrowser, newContext, login, attachCapture, newBucket, shot, BASE, API,
  assert, assertEq, assertIncludes, createSuite, waitToast, apiLogin, apiJson,
} = require('./lib.cjs');

const suite = createSuite('auth');
const GUIDE_SLUGS = ['welcome-to-openhr','managing-profile-settings','understanding-attendance-logs','attendance-admin-audit','how-to-clock-in-and-out','how-to-apply-for-leave','leave-approval-for-managers','leave-approval-for-hr','understanding-leave-policies','announcements-guide','notifications-guide','notification-settings','managing-employees','setting-up-organization','generating-reports','performance-review-self-assessment','performance-review-for-managers','performance-review-hr-calibration','theme-customization'];

let browser;
(async () => {
  browser = await makeBrowser();

  // A1 login page renders
  await suite.t('A01', 'login page renders brand, fields, helpers', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage(); const b = newBucket(); attachCapture(page, b);
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    assert(await page.isVisible('#login-email'), 'email input missing');
    assert(await page.isVisible('#login-password'), 'password input missing');
    assert(await page.isVisible('button[type=submit]'), 'submit missing');
    assertIncludes((await page.locator('body').innerText()).toLowerCase(), 'personnel gateway', 'brand tagline missing');
    assertIncludes((await page.locator('body').innerText()).toLowerCase(), 'backend connected', 'connection indicator missing');
    assertEq(await page.getAttribute('#login-email', 'required') === '' || await page.evaluate(() => document.querySelector('#login-email').required), true, 'email required attr');
    assertEq(b.pageerrors.length, 0, 'page errors: ' + JSON.stringify(b.pageerrors));
    await ctx.close();
  });

  // A2 empty submit native validation
  await suite.t('A02', 'empty submit blocked by required validation', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500);
    await page.click('button[type=submit]'); await page.waitForTimeout(800);
    const validity = await page.evaluate(() => ({ email: document.querySelector('#login-email').validity.valueMissing, pw: document.querySelector('#login-password').validity.valueMissing, hash: location.hash }));
    assert(validity.email, 'email valueMissing false');
    assert(validity.pw, 'password valueMissing false');
    assert(!validity.hash.includes('dashboard'), 'navigated despite invalid form');
    await ctx.close();
  });

  // A3 malformed email blocked
  await suite.t('A03', 'malformed email is rejected client-side', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500);
    await page.fill('#login-email', 'not-an-email'); await page.fill('#login-password', 'whatever');
    await page.click('button[type=submit]'); await page.waitForTimeout(600);
    const valid = await page.evaluate(() => document.querySelector('#login-email').validity.typeMismatch);
    assert(valid, 'typeMismatch not detected');
    assert(!page.url().includes('dashboard'), 'navigated with malformed email');
    await ctx.close();
  });

  // A4 wrong password error
  await suite.t('A04', 'wrong password shows accessible error, stays on login', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500);
    await page.fill('#login-email', 'admin@gracewood.example'); await page.fill('#login-password', 'definitely-wrong');
    await page.click('button[type=submit]');
    const alert = page.locator('[role=alert]'); await alert.waitFor({ state: 'visible', timeout: 10000 });
    assertIncludes((await alert.innerText()).toLowerCase(), 'invalid email or password', 'error text wrong');
    assert(await page.isVisible('#login-email'), 'left login page');
    await ctx.close();
  });

  // A5 password visibility toggle
  await suite.t('A05', 'password show/hide toggle switches input type + aria-pressed', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500);
    assertEq(await page.getAttribute('#login-password', 'type'), 'password', 'initial type');
    const toggle = page.locator('button[aria-label="Show password"]');
    await toggle.click();
    assertEq(await page.getAttribute('#login-password', 'type'), 'text', 'type after show');
    assertEq(await page.getAttribute('button[aria-label="Hide password"]', 'aria-pressed'), 'true', 'aria-pressed');
    await page.click('button[aria-label="Hide password"]');
    assertEq(await page.getAttribute('#login-password', 'type'), 'password', 'type after hide');
    await ctx.close();
  });

  // A6 forgot password panel + back
  await suite.t('A06', 'forgot-password panel opens and returns to login', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500);
    await page.getByText('Forgot Password?', { exact: true }).click();
    await page.getByText('Contact your administrator', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    assert(!(await page.isVisible('#login-email')), 'login form still visible behind panel');
    await page.getByText('Back to Login', { exact: false }).click(); await page.waitForTimeout(600);
    assert(await page.isVisible('#login-email'), 'did not return to login');
    await ctx.close();
  });

  // A7 install guide modal
  await suite.t('A07', 'Install App opens install guide modal, close works', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500);
    await page.getByText('Install App', { exact: true }).click();
    await page.getByText('Install Guide', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    await page.click('button[aria-label="Close install guide"]'); await page.waitForTimeout(500);
    assert(!(await page.isVisible('button[aria-label="Close install guide"]')), 'guide modal still open');
    await ctx.close();
  });

  // A8 updates button toast
  await suite.t('A08', 'Updates button gives feedback toast', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500);
    await page.getByText('Updates', { exact: true }).click();
    await waitToast(page, 'not installed', 8000);
    await ctx.close();
  });

  // A9 reset cache confirm + cancel/accept
  await suite.t('A09', 'Reset Cache confirm dialog: cancel keeps session, confirm clears storage+reloads', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500);
    // Reset Cache is intentionally tucked behind a "Maintenance" disclosure.
    assert(!(await page.getByText('Reset Cache', { exact: true }).isVisible().catch(() => false)), 'Reset Cache must be hidden until Maintenance is expanded');
    const maintenance = page.getByRole('button', { name: /maintenance/i });
    assert(await maintenance.count(), 'Maintenance disclosure missing');
    await maintenance.click(); await page.waitForTimeout(300);
    assertEq(await maintenance.getAttribute('aria-expanded'), 'true', 'Maintenance did not expand');
    await page.getByRole('button', { name: /reset cache/i }).click();
    await page.getByRole('heading', { name: 'Reset App Cache' }).waitFor({ state: 'visible', timeout: 5000 });
    await page.getByRole('button', { name: 'Cancel', exact: true }).click(); await page.waitForTimeout(500);
    assert(await page.isVisible('#login-email'), 'cancel closed login page unexpectedly');
    await page.getByRole('button', { name: /reset cache/i }).click();
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}), page.getByRole('button', { name: 'Reset', exact: true }).click()]);
    await page.waitForTimeout(2500);
    assert(await page.isVisible('#login-email'), 'login form missing after reset reload');
    const tokens = await page.evaluate(() => localStorage.getItem('gw-auth-tokens'));
    assert(tokens === null, 'tokens not cleared by reset');
    await ctx.close();
  });

  // A10 successful admin login
  await suite.t('A10', 'admin login reaches dashboard with session token', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage(); const b = newBucket(); attachCapture(page, b);
    await login(page, 'ADMIN');
    assertIncludes(page.url(), '#/dashboard', 'url');
    assertIncludes(await page.locator('body').innerText(), 'Grace Wood Admin', 'admin name missing');
    const tokens = await page.evaluate(() => JSON.parse(localStorage.getItem('gw-auth-tokens') || '{}'));
    assert(!!tokens.accessToken && !!tokens.refreshToken, 'token pair not stored: ' + JSON.stringify(tokens).slice(0, 120));
    assertEq(b.pageerrors.length, 0, 'page errors ' + JSON.stringify(b.pageerrors));
    await shot(page, 'auth-dashboard-admin');
    await ctx.close();
  });

  // A11 session persists across reload
  await suite.t('A11', 'session persists across reload', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'ADMIN');
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(3000);
    assert(!(await page.isVisible('#login-email')), 'login form visible after reload');
    assertIncludes(await page.locator('body').innerText(), 'Grace Wood Admin', 'user not restored');
    await ctx.close();
  });

  // A12 logout clears client state and revokes token server-side
  await suite.t('A12', 'logout returns to login, clears tokens, revokes access token', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'ADMIN');
    const access = await page.evaluate(() => JSON.parse(localStorage.getItem('gw-auth-tokens')).accessToken);
    await page.getByRole('button', { name: /sign out/i }).click();
    await page.waitForTimeout(2500);
    assert(await page.isVisible('#login-email'), 'login form not shown after logout');
    const tokens = await page.evaluate(() => localStorage.getItem('gw-auth-tokens'));
    assert(tokens === null, 'tokens remain after logout');
    const revoked = await fetch(API + '/api/auth/me', { headers: { Authorization: 'Bearer ' + access } });
    assertEq(revoked.status, 401, 'revoked access token still accepted');
    await ctx.close();
  });

  // A13 login each role to correct landing
  for (const role of ['HR', 'MANAGER', 'EMPLOYEE']) {
    await suite.t('A13-' + role, role + ' can log in and sees scoped navigation', async () => {
      const ctx = await newContext(browser); const page = await ctx.newPage(); const b = newBucket(); attachCapture(page, b);
      await login(page, role);
      const body = await page.locator('body').innerText();
      assertIncludes(body, '#/dashboard' ? 'Dashboard' : 'Dashboard', 'dashboard nav missing');
      if (role === 'EMPLOYEE') assert(!body.includes('Attendance Audit'), 'employee sees admin nav Attendance Audit');
      if (role === 'EMPLOYEE') assert(!body.includes('Organization'), 'employee sees admin nav Organization');
      if (role === 'MANAGER') assert(!body.includes('Organization'), 'manager sees admin nav Organization');
      assertEq(b.pageerrors.length, 0, 'page errors ' + JSON.stringify(b.pageerrors));
      await ctx.close();
    });
  }

  // A14 role gating on deep link
  await suite.t('A14', 'employee deep-link to admin route is denied with toast', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'EMPLOYEE');
    await page.evaluate(() => { location.hash = '#/organization'; });
    await page.waitForTimeout(1800);
    assertIncludes(await page.evaluate(() => location.hash), '#/dashboard', 'not redirected to dashboard');
    const toast = await waitToast(page, 'do not have access', 6000).catch(() => null);
    assert(toast, 'access-denied toast not shown');
    await ctx.close();
  });

  // A15 unknown hash fallback
  await suite.t('A15', 'unknown deep-link hash falls back to dashboard', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'ADMIN');
    await page.evaluate(() => { location.hash = '#/this-route-does-not-exist'; });
    await page.waitForTimeout(1600);
    assertIncludes(await page.evaluate(() => location.hash), '#/dashboard', 'no dashboard fallback');
    await ctx.close();
  });

  // A16 valid deep links resolve to pages
  await suite.t('A16', 'valid deep links (employees/organization/reviews/leaves) render pages', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'ADMIN');
    const cases = [['#/employees', 'Organization Directory'], ['#/organization', 'Organization & Setup'], ['#/reviews', 'Performance'], ['#/leaves', 'Leave'], ['#/profile', 'System & Profile']];
    for (const [hash, needle] of cases) {
      await page.evaluate((h) => { location.hash = h; }, hash);
      await page.waitForTimeout(1300);
      const body = await page.locator('body').innerText();
      assertIncludes(body, needle, 'page for ' + hash + ' missing ' + needle);
    }
    await ctx.close();
  });

  // A17 Ctrl+K search
  await suite.t('A17', 'Ctrl+K search: query, keyboard nav, result navigation, escape', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'ADMIN');
    await page.keyboard.press('Control+k'); await page.waitForTimeout(400);
    const dialog = page.locator('[role=dialog][aria-label="Search pages and tools"]');
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    await dialog.locator('input').fill('leave');
    await page.waitForTimeout(700);
    const results = dialog.locator('button[data-index]');
    assert(await results.count() >= 1, 'no search results for leave');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1500);
    assertIncludes(await page.evaluate(() => location.hash), '#/leaves', 'search result did not navigate');
    // open again, escape closes
    await page.keyboard.press('Control+k'); await page.waitForTimeout(400);
    await dialog.waitFor({ state: 'visible', timeout: 4000 });
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    assert(!(await dialog.isVisible().catch(() => false)), 'Escape did not close search');
    await ctx.close();
  });

  // A18 no-results state
  await suite.t('A18', 'search shows no-results state for nonsense query', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'ADMIN');
    await page.keyboard.press('Control+k'); await page.waitForTimeout(400);
    const dialog = page.locator('[role=dialog][aria-label="Search pages and tools"]');
    await dialog.locator('input').fill('zzzz-no-such-thing');
    await page.waitForTimeout(900);
    assertIncludes(await dialog.innerText(), 'No results found', 'no-results empty state missing');
    await page.keyboard.press('Escape');
    await ctx.close();
  });

  // A19 notification bell panel
  await suite.t('A19', 'notification bell opens panel and closes', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'ADMIN');
    await page.click('button[title="Notifications"]'); await page.waitForTimeout(1200);
    // Redesigned bell (docs/NOTIFICATIONS.md): dialog panel with recent rows,
    // a "You're all caught up" empty state and a "View all notifications" footer.
    const panel = page.locator('#notification-panel');
    const panelVisible = await panel.isVisible().catch(() => false);
    assert(panelVisible, 'notification panel did not open as a dialog');
    const panelText = await panel.innerText();
    const panelOpen = /Mark all read/.test(panelText) || /You're all caught up|New notifications will appear here/.test(panelText) || /View all notifications/.test(panelText);
    assert(panelOpen, 'notification panel content not visible: ' + JSON.stringify(panelText.slice(0, 200)));
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    assertEq(await page.locator('#notification-panel').count(), 0, 'notification panel did not close on Escape');
    await ctx.close();
  });

  // A20 dark mode toggle persists
  await suite.t('A20', 'theme toggle switches dark class and persists across reload', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await login(page, 'ADMIN');
    assert(!(await page.evaluate(() => document.documentElement.classList.contains('dark'))), 'starts dark');
    await page.click('button[aria-label="Switch to dark mode"]'); await page.waitForTimeout(600);
    assert(await page.evaluate(() => document.documentElement.classList.contains('dark')), 'dark class not applied');
    assertEq(await page.evaluate(() => localStorage.getItem('openhr-dark-mode')), 'dark', 'dark pref not stored');
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500);
    assert(await page.evaluate(() => document.documentElement.classList.contains('dark')), 'dark mode not persisted');
    await shot(page, 'auth-dark-dashboard');
    await page.click('button[aria-label="Switch to light mode"]'); await page.waitForTimeout(500);
    assertEq(await page.evaluate(() => localStorage.getItem('openhr-dark-mode')), 'light', 'light pref not stored');
    await ctx.close();
  });

  // A21 guide content is served for every slug
  await suite.t('A21', 'every guide slug serves real HTML content (not SPA shell)', async () => {
    const failures = [];
    for (const slug of GUIDE_SLUGS) {
      const res = await fetch(BASE + '/how-to-use/' + slug);
      const html = await res.text();
      const ok = res.status === 200 && /<h1>/i.test(html) && html.includes('<title>') && !html.includes('id="root"');
      if (!ok) failures.push(slug + ' status=' + res.status + ' h1=' + /<h1>/i.test(html) + ' shell=' + html.includes('id="root"'));
    }
    assertEq(failures.length, 0, 'guide slugs broken: ' + failures.join(' ; '));
  });

  // A22 every View Guide button points at a valid guide slug
  await suite.t('A22', 'View Guide buttons open valid /how-to-use/ URLs', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    await page.addInitScript(() => { window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return null; }; });
    await login(page, 'ADMIN');
    const buttons = page.locator('button[title="View Guide"]');
    const count = await buttons.count();
    assert(count > 0, 'no guide buttons found');
    const urls = new Set();
    for (let i = 0; i < Math.min(count, 8); i++) {
      await buttons.nth(i).click().catch(() => {});
      await page.waitForTimeout(150);
    }
    const opened = await page.evaluate(() => window.__opened || []);
    for (const u of opened) urls.add(u);
    assert(urls.size > 0, 'no window.open calls captured');
    const bad = [];
    for (const u of urls) {
      const m = String(u).match(/^\/how-to-use\/([a-z0-9-]+)$/);
      if (!m) { bad.push(u); continue; }
      if (!GUIDE_SLUGS.includes(m[1])) bad.push(u + ' (unknown slug)');
    }
    assertEq(bad.length, 0, 'invalid guide URLs: ' + bad.join(', '));
    await ctx.close();
  });

  // A23 login lockout per IP after repeated failures
  await suite.t('A23', 'repeated failed logins trigger lockout, other IP unaffected', async () => {
    const xff = '203.0.113.' + Math.floor(Math.random() * 200 + 20);
    const ctx = await newContext(browser, { extraHTTPHeaders: { 'X-Forwarded-For': xff } });
    const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1200);
    let lastMsg = '', statuses = [];
    for (let i = 0; i < 9; i++) {
      await page.fill('#login-email', 'admin@gracewood.example');
      await page.fill('#login-password', 'wrong-' + i);
      const [resp] = await Promise.all([
        page.waitForResponse(r => r.url().includes('/api/auth/login'), { timeout: 10000 }).catch(() => null),
        page.click('button[type=submit]'),
      ]);
      if (resp) statuses.push(resp.status());
      await page.waitForTimeout(300);
      lastMsg = (await page.locator('[role=alert]').innerText().catch(() => '')) || '';
    }
    const lockedOut = statuses.includes(429) || /Too many/i.test(lastMsg);
    assert(lockedOut, 'no lockout after 9 failures; statuses=' + JSON.stringify(statuses) + ' msg=' + JSON.stringify(lastMsg));
    // different IP still works
    const otherCtx = await newContext(browser, { extraHTTPHeaders: { 'X-Forwarded-For': '198.51.100.' + Math.floor(Math.random() * 200 + 20) } });
    const other = await otherCtx.newPage();
    await other.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await other.waitForTimeout(1200);
    await other.fill('#login-email', 'priya@gw.demo'); await other.fill('#login-password', 'gracewood123');
    await other.click('button[type=submit]');
    await other.waitForFunction(() => location.hash.startsWith('#/dashboard'), null, { timeout: 15000 });
    await otherCtx.close(); await ctx.close();
  });

  // A24 forgot password does not expose accounts
  await suite.t('A24', 'forgot-password flow makes no network call and leaks no account data', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage(); const b = newBucket(); attachCapture(page, b);
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500);
    let authCalls = 0;
    page.on('request', (r) => { if (/\/api\/auth\//.test(r.url()) || /reset|forgot/i.test(r.url())) authCalls++; });
    await page.getByText('Forgot Password?', { exact: true }).click(); await page.waitForTimeout(800);
    const body = await page.locator('body').innerText();
    assert(authCalls === 0, 'forgot flow made ' + authCalls + ' auth calls');
    assert(!/admin@gracewood|@gw\.demo/.test(body), 'forgot panel leaks account emails');
    await ctx.close();
  });

  // A25 duplicate submit protection (single login request)
  await suite.t('A25', 'double-submit sends only one login request', async () => {
    const ctx = await newContext(browser); const page = await ctx.newPage();
    let count = 0;
    page.on('request', (r) => { if (r.url().includes('/api/auth/login') && r.method() === 'POST') count++; });
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500);
    await page.fill('#login-email', 'admin@gracewood.example'); await page.fill('#login-password', 'gracewood123');
    await page.evaluate(() => { const f = document.querySelector('form'); f.requestSubmit(); f.requestSubmit(); });
    await page.waitForFunction(() => location.hash.startsWith('#/dashboard'), null, { timeout: 15000 });
    await page.waitForTimeout(800);
    assertEq(count, 1, 'login request count');
    await ctx.close();
  });

  const payload = await suite.done();
  await browser.close();
  process.exit(payload.counts.fail > 0 ? 1 : 0);
})().catch(async (e) => { console.error('FATAL', e); try { await browser.close(); } catch {} process.exit(1); });
