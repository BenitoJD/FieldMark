'use strict';
const {
  makeBrowser, newContext, login, attachCapture, newBucket, shot, BASE, API, CREDS,
  assert, assertEq, assertIncludes, createSuite, waitToast, apiLogin, apiJson, unique,
} = require('./lib.cjs');

const suite = createSuite('settings');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
let browser, adminToken, empId, empEmail, empPass = 'E2eSett!2345';

const apiEmployees = async (all = true) => (await apiJson('/api/employees' + (all ? '?includeInactive=1' : ''), { token: adminToken })).body.employees || [];

(async () => {
  browser = await makeBrowser(); adminToken = await apiLogin('ADMIN');
  // cleanup old fixtures
  for (const e of await apiEmployees()) if (/^zz-sett-/i.test(e.email || '')) await apiJson('/api/employees/' + e.id, { method: 'DELETE', token: adminToken });
  // create throwaway employee for self-service tests
  empEmail = ('zz-sett-' + Date.now() + '@example.com').toLowerCase();
  const created = await apiJson('/api/employees', { method: 'POST', token: adminToken, body: { name: 'zzSettings User', email: empEmail, password: empPass, role: 'EMPLOYEE', employeeId: 'ZZ-SET-' + (Date.now() % 100000) } });
  assertEq(created.status, 201, 'fixture creation failed ' + JSON.stringify(created.body).slice(0, 150));
  empId = created.body.employee.id;

  // ── ADMIN context ────────────────────────────────────────────────────────
  const actx = await newContext(browser); const apage = await actx.newPage(); const ab = newBucket(); attachCapture(apage, ab);
  await login(apage, 'ADMIN');
  const openProfile = async (p = apage) => { await p.evaluate(() => { location.hash = '#/profile'; }); await p.waitForTimeout(1600); };

  await suite.t('S01', 'appearance Light/Dark/System switches theme and persists', async () => {
    await openProfile();
    await apage.getByRole('button', { name: 'Dark', exact: true }).click(); await apage.waitForTimeout(500);
    assert(await apage.evaluate(() => document.documentElement.classList.contains('dark')), 'dark class missing');
    assertEq(await apage.evaluate(() => localStorage.getItem('openhr-dark-mode')), 'dark', 'dark pref');
    await apage.reload({ waitUntil: 'domcontentloaded' }); await apage.waitForTimeout(2200);
    assert(await apage.evaluate(() => document.documentElement.classList.contains('dark')), 'dark not persisted after reload');
    await openProfile();
    await apage.getByRole('button', { name: 'Light', exact: true }).click(); await apage.waitForTimeout(400);
    assert(!(await apage.evaluate(() => document.documentElement.classList.contains('dark'))), 'dark still on after Light');
    await apage.getByRole('button', { name: 'System', exact: true }).click(); await apage.waitForTimeout(400);
    assertEq(await apage.evaluate(() => localStorage.getItem('openhr-dark-mode')), 'system', 'system pref');
  });

  await suite.t('S02', 'profile prefilled, read-only fields locked, password fields toggle', async () => {
    await openProfile();
    assertEq(await apage.getByRole('textbox', { name: 'Full name' }).inputValue(), 'Grace Wood Admin', 'name prefill');
    assert(await apage.getByRole('textbox', { name: /Official employee ID/ }).evaluate(el => el.readOnly), 'employee ID editable');
    assert(await apage.getByRole('textbox', { name: /Reporting to/ }).evaluate(el => el.readOnly), 'reporting-to editable');
    assert(await apage.getByRole('textbox', { name: /^Team \(read only\)$/ }).evaluate(el => el.readOnly), 'team editable');
    assert(await apage.getByRole('textbox', { name: /Assigned shift/ }).evaluate(el => el.readOnly), 'shift editable');
    await apage.getByRole('button', { name: 'Show passwords' }).click(); await apage.waitForTimeout(300);
    assertEq(await apage.locator('input[aria-label="Current password"]').getAttribute('type'), 'text', 'show password failed');
    await apage.getByRole('button', { name: 'Hide passwords' }).click(); await apage.waitForTimeout(300);
    assertEq(await apage.locator('input[aria-label="Current password"]').getAttribute('type'), 'password', 'hide password failed');
  });

  await suite.t('S03', 'update mobile number persists and can be restored', async () => {
    await openProfile();
    const mobile = apage.getByRole('textbox', { name: 'Mobile number' });
    const original = await mobile.inputValue();
    await mobile.fill('+91 90000 12345');
    await Promise.all([apage.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}), apage.getByRole('button', { name: /UPDATE MY INFO/i }).click()]);
    await apage.waitForTimeout(2500);
    const me = await apiJson('/api/auth/me', { token: adminToken });
    assertEq(me.body.user ? me.body.user.mobile : (me.body.data || {}).mobile, '+91 90000 12345', 'mobile not saved');
    await openProfile();
    await apage.getByRole('textbox', { name: 'Mobile number' }).fill(original);
    await Promise.all([apage.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}), apage.getByRole('button', { name: /UPDATE MY INFO/i }).click()]);
    await apage.waitForTimeout(2000);
  });

  await suite.t('S04', 'profile validation: bad mobile, missing current pw, short pw, mismatch', async () => {
    await openProfile();
    const toast = (t) => waitToast(apage, t, 8000);
    await apage.getByRole('textbox', { name: 'Mobile number' }).fill('abc!!');
    await apage.getByRole('button', { name: /UPDATE MY INFO/i }).click();
    await toast('valid mobile number');
    await apage.getByRole('textbox', { name: 'Mobile number' }).fill('+91 90000 12345');
    await apage.locator('input[aria-label="New password"]').fill('LongEnough1');
    await apage.locator('input[aria-label="Confirm new password"]').fill('LongEnough1');
    await apage.getByRole('button', { name: /UPDATE MY INFO/i }).click();
    await toast('current password');
    await apage.locator('input[aria-label="Current password"]').fill('whatever123');
    await apage.locator('input[aria-label="New password"]').fill('short');
    await apage.locator('input[aria-label="Confirm new password"]').fill('short');
    await apage.getByRole('button', { name: /UPDATE MY INFO/i }).click();
    await toast('at least 8 characters');
    await apage.locator('input[aria-label="New password"]').fill('LongEnough1');
    await apage.locator('input[aria-label="Confirm new password"]').fill('Different1');
    await apage.getByRole('button', { name: /UPDATE MY INFO/i }).click();
    await toast('do not match');
    await apage.locator('input[aria-label="Current password"]').fill('');
    await apage.locator('input[aria-label="New password"]').fill('');
    await apage.locator('input[aria-label="Confirm new password"]').fill('');
    await apage.getByRole('textbox', { name: 'Mobile number' }).fill('');
  });

  await suite.t('S05', 'admin tool: pending verification panel loads and refreshes', async () => {
    await openProfile();
    assertIncludes(await apage.locator('body').innerText(), 'Pending User Verification', 'verification panel missing');
    assertIncludes(await apage.locator('body').innerText(), 'Admin Tools', 'admin tools heading missing');
    const refresh = apage.getByRole('button', { name: /Refresh/i }).last();
    await refresh.click(); await apage.waitForTimeout(1500);
    const body = await apage.locator('body').innerText();
    assert(body.includes('All users have verified') || /Verify account for/.test(body), 'verification panel empty/unexpected');
  });

  await suite.t('S06', 'Back button returns to dashboard', async () => {
    await openProfile();
    await apage.getByRole('button', { name: 'Back', exact: true }).click(); await apage.waitForTimeout(1200);
    assertIncludes(await apage.evaluate(() => location.hash), '#/dashboard', 'back did not return to dashboard');
  });

  // ── THROWAWAY EMPLOYEE context (self-service) ────────────────────────────
  const ectx = await newContext(browser); const epage = await ectx.newPage(); const eb = newBucket(); attachCapture(epage, eb);
  await epage.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await epage.fill('#login-email', empEmail); await epage.fill('#login-password', empPass);
  await epage.click('button[type=submit]');
  await epage.waitForFunction(() => location.hash.startsWith('#/dashboard'), null, { timeout: 15000 });
  await epage.waitForTimeout(1200);
  const openEmpProfile = async () => { await epage.evaluate(() => { location.hash = '#/profile'; }); await epage.waitForTimeout(1600); };

  await suite.t('S07', 'employee changes own password; new password works after re-login', async () => {
    await openEmpProfile();
    await epage.locator('input[aria-label="Current password"]').fill(empPass);
    await epage.locator('input[aria-label="New password"]').fill('Changed!2345');
    await epage.locator('input[aria-label="Confirm new password"]').fill('Changed!2345');
    await Promise.all([epage.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {}), epage.getByRole('button', { name: /UPDATE MY INFO/i }).click()]);
    await epage.waitForTimeout(3000);
    const oldLogin = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: empEmail, password: empPass }) });
    assertEq(oldLogin.status, 401, 'old password still works');
    const newLogin = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: empEmail, password: 'Changed!2345' }) });
    assertEq(newLogin.status, 200, 'new password rejected');
    empPass = 'Changed!2345';
  });

  await suite.t('S08', 'wrong current password is rejected with error toast', async () => {
    await openEmpProfile();
    await epage.locator('input[aria-label="Current password"]').fill('WrongPass1');
    await epage.locator('input[aria-label="New password"]').fill('Another!2345');
    await epage.locator('input[aria-label="Confirm new password"]').fill('Another!2345');
    await epage.getByRole('button', { name: /UPDATE MY INFO/i }).click();
    const t = await waitToast(epage, 'Operation failed', 10000).catch(() => null);
    assert(t, 'no error toast for wrong current password');
    await epage.locator('input[aria-label="Current password"]').fill('');
    await epage.locator('input[aria-label="New password"]').fill('');
    await epage.locator('input[aria-label="Confirm new password"]').fill('');
  });

  await suite.t('S09', 'employee avatar upload saves and renders', async () => {
    await openEmpProfile();
    const before = await epage.locator('img[alt*="profile photo"]').first().getAttribute('src');
    await epage.locator('input[aria-label="Profile photo file"]').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: PNG });
    await epage.waitForTimeout(1200);
    await Promise.all([epage.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {}), epage.getByRole('button', { name: /UPDATE MY INFO/i }).click()]);
    await epage.waitForTimeout(3000);
    await openEmpProfile();
    const after = await epage.locator('img[alt*="profile photo"]').first().getAttribute('src');
    assert(after && after !== before, 'avatar src unchanged after upload (' + before + ' -> ' + after + ')');
    const all = await apiEmployees();
    const me = all.find(e => e.id === empId);
    assert(me && me.avatar, 'avatar not stored on profile');
    await shot(epage, 'settings-avatar-uploaded');
  });

  await suite.t('S10', 'no unexpected console errors on settings flows', async () => {
    for (const [name, b] of [['admin', ab], ['employee', eb]]) {
      assertEq(b.pageerrors.length, 0, name + ' pageerrors: ' + JSON.stringify(b.pageerrors.slice(0, 4)));
      const unexpected = b.console.filter(t => !/Failed to load resource|Failed to fetch|NetworkError|Load failed/.test(t));
      assertEq(unexpected.length, 0, name + ' console errors: ' + JSON.stringify(unexpected.slice(0, 5)));
    }
  });

  // cleanup fixture
  if (empId) await apiJson('/api/employees/' + empId, { method: 'DELETE', token: adminToken });

  const payload = await suite.done();
  await browser.close();
  process.exit(payload.counts.fail > 0 ? 1 : 0);
})().catch(async (e) => { console.error('FATAL', e); try { await browser.close(); } catch {} process.exit(1); });
