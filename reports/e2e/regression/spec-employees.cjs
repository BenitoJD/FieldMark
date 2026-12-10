'use strict';
const fs = require('fs');
const {
  makeBrowser, newContext, login, attachCapture, newBucket, shot, BASE, API,
  assert, assertEq, assertIncludes, createSuite, waitToast, apiLogin, apiJson, unique,
} = require('./lib.cjs');

const suite = createSuite('employees');
const NAME = unique('zzE2E Employee');
const EMAIL = ('zz-e2e-' + Date.now() + '@example.com').toLowerCase();
const EMPID = 'ZZ-' + (Date.now() % 1000000);
const PASS = 'E2ePass!2345';
let browser, ctx, page, bucket, adminToken, newEmpId;
let thrownawayIds = [];

const employeesApi = async (all) => { const r = await apiJson('/api/employees' + (all ? '?includeInactive=1' : ''), { token: adminToken }); return r.body.employees || r.body; };
const clearSearch = async () => { const q = page.getByRole('textbox', { name: /Search employees/i }); if (await q.count()) { await q.fill(''); await page.waitForTimeout(650); } };
const openEmployees = async () => { await page.evaluate(() => { location.hash = '#/employees'; }); await page.waitForTimeout(1600); };

(async () => {
  browser = await makeBrowser();
  adminToken = await apiLogin('ADMIN');
  ctx = await newContext(browser); page = await ctx.newPage(); bucket = newBucket(); attachCapture(page, bucket);
  await login(page, 'ADMIN');
  // clean up leftovers from earlier failed runs (test-prefixed accounts only)
  for (const e of await employeesApi(true)) {
    if (/^zz-e2e-|^zz-selfdel-/i.test(e.email || '')) await apiJson('/api/employees/' + e.id, { method: 'DELETE', token: adminToken });
  }

  await suite.t('E01', 'directory lists all personnel with role badges', async () => {
    await openEmployees();
    const count = (await employeesApi()).length;
    const cards = await page.locator('img[alt$="avatar"]').count();
    assert(cards >= count, 'card count ' + cards + ' < api count ' + count);
    const body = await page.locator('body').innerText();
    assertIncludes(body, 'Organization Directory', 'page heading');
    assertIncludes(body, 'Grace Wood Admin', 'admin card missing');
  });

  await suite.t('E02', 'search by name, ID, email and designation', async () => {
    const q = page.getByRole('textbox', { name: /Search employees/i });
    await q.fill('Arjun'); await page.waitForTimeout(700);
    let low = (await page.locator('body').innerText()).toLowerCase();
    assertIncludes(low, 'arjun patel', 'name search failed');
    assert(!low.includes('kavya nair'), 'name search returned unrelated');
    await q.fill('GW-1001'); await page.waitForTimeout(700);
    low = (await page.locator('body').innerText()).toLowerCase();
    assertIncludes(low, 'ramesh kumar', 'ID search failed');
    await q.fill('CNC Operator'); await page.waitForTimeout(700);
    low = (await page.locator('body').innerText()).toLowerCase();
    assertIncludes(low, 'cnc operator', 'designation search failed'); // regression: designation used to return 0
    await q.fill('design'); await page.waitForTimeout(700);
    low = (await page.locator('body').innerText()).toLowerCase();
    assertIncludes(low, 'design', 'department search failed');
    await q.fill('KAVYA'); await page.waitForTimeout(700);
    low = (await page.locator('body').innerText()).toLowerCase();
    assertIncludes(low, 'kavya nair', 'case-insensitive search failed');
    await q.fill(''); await page.waitForTimeout(600);
  });

  await suite.t('E03', 'search with no matches shows empty state', async () => {
    const q = page.getByRole('textbox', { name: /Search employees/i });
    await q.fill('zzzz-no-person'); await page.waitForTimeout(900);
    assertIncludes((await page.locator('body').innerText()).toLowerCase(), 'no matching personnel found', 'empty state missing');
    await q.fill(''); await page.waitForTimeout(500);
  });

  await suite.t('E04', 'refresh button re-renders directory without breaking', async () => {
    await page.getByRole('button', { name: 'Refresh employee directory' }).click();
    await page.waitForTimeout(1800);
    assert((await page.locator('img[alt$="avatar"]').count()) > 0, 'no cards after refresh');
    assertEq(bucket.pageerrors.length, 0, 'page errors after refresh');
  });

  await suite.t('E05', 'CSV and PDF exports download valid files', async () => {
    await clearSearch();
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.getByRole('button', { name: /^CSV$/ }).click()]);
    const p = '/tmp/emp-dir.csv'; await dl.saveAs(p);
    const content = fs.readFileSync(p, 'utf8');
    assertIncludes(content, '"Name","Email"', 'CSV header wrong');
    assert(content.trim().split('\n').length >= 3, 'CSV has too few rows');
    assertIncludes(dl.suggestedFilename(), '.csv', 'csv filename');
    const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 45000 }), page.getByRole('button', { name: /^PDF$/ }).click()]);
    const p2 = '/tmp/emp-dir.pdf'; await dl2.saveAs(p2);
    const buf = fs.readFileSync(p2);
    assertEq(buf.slice(0, 4).toString(), '%PDF', 'PDF magic bytes invalid');
    assert(buf.length > 2000, 'PDF too small');
  });

  await suite.t('E06', 'department filter popover select/clear all and scoped export', async () => {
    await openEmployees();
    await clearSearch();
    await page.getByRole('button', { name: /^Depts$/ }).click();
    await page.getByText(/Export Departments/).waitFor({ state: 'visible', timeout: 5000 });
    const txt = () => page.getByText(/Export Departments/).innerText();
    assertIncludes(await txt(), '(0/', 'starts with 0 selected');
    await page.getByRole('button', { name: 'Select All' }).click();
    assert(/\((\d+)\/\1\)/.test(await txt()), 'select all did not select all: ' + (await txt()));
    await page.getByRole('button', { name: 'Clear All' }).click();
    assertIncludes(await txt(), '(0/', 'clear all did not clear');
    await page.locator('div.animate-in button').filter({ hasText: /^Design/ }).first().click();
    assertIncludes(await txt(), '(1/', 'chip select failed');
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.getByRole('button', { name: /^CSV$/ }).click()]);
    assertIncludes(dl.suggestedFilename(), 'Design', 'dept-scoped filename');
    await page.getByRole('button', { name: /^(Depts|1 Dept)$/ }).first().click(); await page.waitForTimeout(500);
  });

  await suite.t('E07', 'employee card opens personnel profile modal and closes', async () => {
    await clearSearch();
    // Card is now a stretched native button for keyboard accessibility.
    await page.getByRole('button', { name: /View profile for Arjun Patel/i }).first().click();
    const modalClose = page.getByRole('button', { name: 'Close personnel profile' });
    await modalClose.waitFor({ state: 'visible', timeout: 5000 });
    assertIncludes(await page.locator('body').innerText(), 'Arjun Patel', 'profile modal missing name');
    await modalClose.click(); await page.waitForTimeout(400);
    assert(!(await modalClose.isVisible().catch(() => false)), 'modal did not close');
  });

  await suite.t('E08', 'deep-link #/employee/<id> opens profile modal', async () => {
    const emps = await employeesApi();
    const arjun = emps.find(e => e.name === 'Arjun Patel');
    await page.evaluate((id) => { location.hash = '#/employee/' + id; }, arjun.id);
    await page.waitForTimeout(1900);
    assert(await page.getByRole('button', { name: 'Close personnel profile' }).isVisible().catch(() => false), 'modal not opened by deep link');
    await page.getByRole('button', { name: 'Close personnel profile' }).click();
    await openEmployees();
  });

  await suite.t('E09', 'provision validation: empty, bad email, short password, duplicates', async () => {
    await page.getByRole('button', { name: /Provision New User/i }).click();
    await page.getByText('Provision Account', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    const submit = page.getByRole('button', { name: /Provision User/i });
    const formErr = () => page.locator('form [role=alert]').first().innerText();
    await submit.click(); await page.waitForTimeout(400);
    assertIncludes(await formErr(), 'Please fill in', 'empty submit message');
    await page.getByRole('textbox', { name: 'Full name' }).fill(NAME);
    await page.getByRole('textbox', { name: 'Official employee ID' }).fill(EMPID);
    await page.getByRole('textbox', { name: 'Work email' }).fill('not-an-email');
    await page.getByLabel('Initial login password').fill('short');
    await submit.click(); await page.waitForTimeout(300);
    assertIncludes(await formErr(), "doesn't look valid", 'bad email message');
    await page.getByRole('textbox', { name: 'Work email' }).fill(EMAIL);
    await submit.click(); await page.waitForTimeout(300);
    assertIncludes(await formErr(), 'at least 8 characters', 'short password message');
    await page.getByLabel('Initial login password').fill(PASS);
    await page.getByRole('textbox', { name: 'Work email' }).fill('admin@gracewood.example');
    await submit.click(); await page.waitForTimeout(300);
    assertIncludes(await formErr(), 'already exists', 'duplicate email message');
    await page.getByLabel('Initial login password').fill(PASS);
    await page.getByRole('textbox', { name: 'Work email' }).fill(EMAIL);
    await page.getByRole('textbox', { name: 'Official employee ID' }).fill('GW-1001');
    await submit.click(); await page.waitForTimeout(300);
    assertIncludes(await formErr(), 'already used', 'duplicate ID message');
  });

  await suite.t('E10', 'provision a new employee end-to-end', async () => {
    await page.getByRole('textbox', { name: 'Official employee ID' }).fill(EMPID);
    await page.locator('select[aria-label="Access level / role"]').selectOption('EMPLOYEE').catch(() => {});
    await page.locator('select[aria-label="Department"]').selectOption({ label: 'Design' }).catch(() => {});
    await page.locator('select[aria-label="Designation"]').selectOption({ label: 'Design Lead' }).catch(() => {});
    await page.locator('select[aria-label="Assigned team"]').selectOption({ index: 1 }).catch(() => {});
    await page.locator('select[aria-label="Reports to (line manager)"]').selectOption({ label: 'Deepa Iyer' }).catch(() => {});
    await page.getByLabel('Joining date').fill('2026-01-15');
    await page.getByRole('textbox', { name: 'Mobile number' }).fill('+91 90000 00001');
    const loc = page.getByRole('textbox', { name: 'Work location' }); if (await loc.count()) await loc.fill('Dhaka');
    await page.getByRole('button', { name: /Provision User/i }).click();
    await waitToast(page, 'provisioned successfully', 15000);
    await page.getByRole('button', { name: new RegExp('View profile for ' + NAME) }).first().waitFor({ state: 'visible', timeout: 15000 });
    const emps = await employeesApi();
    const created = emps.find(e => (e.email || '').toLowerCase() === EMAIL);
    assert(created, 'created employee not in API listing');
    newEmpId = created.id;
    assertIncludes(await page.locator('body').innerText(), NAME, 'new employee card not shown');
    const loginRes = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASS }) });
    assertEq(loginRes.status, 200, 'new employee cannot log in');
    const loginBody = await loginRes.json();
    assertEq(loginBody.user.role, 'EMPLOYEE', 'new employee role');
    assertEq(loginBody.user.department, 'Design', 'new employee department');
    await shot(page, 'employees-after-provision');
  });

  await suite.t('E11', 'edit employee persists all fields and never calls update-me (P0 regression)', async () => {
    const updateMeCalls = [];
    page.on('request', (r) => { if (r.url().includes('/api/auth/update-me')) updateMeCalls.push(r.url()); });
    await page.getByRole('button', { name: 'Edit ' + NAME }).click();
    await page.getByText('Modify Account', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    assertEq(await page.getByRole('textbox', { name: 'Full name' }).inputValue(), NAME, 'edit modal name not prefilled');
    await page.getByRole('textbox', { name: 'Full name' }).fill(NAME + ' Renamed');
    await page.getByRole('textbox', { name: 'Mobile number' }).fill('+91 90000 00002');
    await page.locator('select[aria-label="Designation"]').selectOption({ label: 'Finisher' }).catch(() => {});
    const patchReq = page.waitForRequest(r => /\/api\/employees\/[^/]+$/.test(new URL(r.url()).pathname) && r.method() === 'PATCH', { timeout: 12000 }).catch(() => null);
    await page.getByRole('button', { name: /Update Profile/i }).click();
    await patchReq;
    await waitToast(page, 'Profile updated successfully', 15000);
    await page.waitForTimeout(1800);
    assertEq(updateMeCalls.length, 0, 'P0 REGRESSION: update-me called during admin edit');
    const emps = await employeesApi();
    const emp = emps.find(e => (e.email || '').toLowerCase() === EMAIL);
    assertIncludes(emp.name, 'Renamed', 'name edit not persisted');
    assertEq(emp.mobile, '+91 90000 00002', 'mobile edit not persisted');
    assertEq(emp.designation, 'Finisher', 'designation edit not persisted');
    const admin = emps.find(e => e.email === 'admin@gracewood.example');
    assertEq(admin.name, 'Grace Wood Admin', 'P0 REGRESSION: admin was renamed by employee edit');
  });

  await suite.t('E12', 'admin password reset makes new password work and old one fail', async () => {
    const newPass = 'NewPass!9876';
    await page.getByRole('button', { name: 'Edit ' + NAME + ' Renamed' }).click();
    await page.getByLabel('Reset employee password').fill(newPass);
    await page.getByRole('button', { name: /Update Profile/i }).click();
    await waitToast(page, 'Profile updated successfully', 15000);
    await page.waitForTimeout(1500);
    const oldLogin = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASS }) });
    assertEq(oldLogin.status, 401, 'old password still accepted');
    const newLogin = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: newPass }) });
    assertEq(newLogin.status, 200, 'new password rejected');
  });

  await suite.t('E13', 'offboard employee revokes login, reactivate restores it', async () => {
    await page.getByRole('button', { name: 'Offboard ' + NAME + ' Renamed' }).click();
    await page.getByText('Offboard Employee', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    await page.getByRole('button', { name: /Confirm Offboard/i }).click();
    await waitToast(page, 'offboarded', 15000);
    await page.getByRole('button', { name: 'Reactivate ' + NAME + ' Renamed' }).waitFor({ state: 'visible', timeout: 15000 });
    let emps = await employeesApi(true); let emp = emps.find(e => (e.email || '').toLowerCase() === EMAIL);
    assert(emp, 'employee missing from includeInactive listing after offboard');
    assertEq(emp.status, 'INACTIVE', 'status not INACTIVE after offboard');
    const blocked = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: 'NewPass!9876' }) });
    assert(blocked.status === 401 || blocked.status === 403, 'offboarded account still logs in: ' + blocked.status);
    assertIncludes((await page.locator('body').innerText()).toLowerCase(), 'inactive', 'inactive badge missing');
    await page.getByRole('button', { name: 'Reactivate ' + NAME + ' Renamed' }).click();
    await page.getByText('Reactivate Employee', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    await page.getByRole('button', { name: /Confirm Reactivation/i }).click();
    await waitToast(page, 'reactivated', 15000);
    await page.getByRole('button', { name: 'Offboard ' + NAME + ' Renamed' }).waitFor({ state: 'visible', timeout: 15000 });
    emps = await employeesApi(); emp = emps.find(e => (e.email || '').toLowerCase() === EMAIL);
    assert(emp, 'employee missing from active listing after reactivate');
    assertEq(emp.status, 'ACTIVE', 'status not ACTIVE after reactivate');
    const ok = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: 'NewPass!9876' }) });
    assertEq(ok.status, 200, 'reactivated account cannot log in');
  });

  await suite.t('E14', 'delete requires confirmation; cancel keeps employee, confirm removes', async () => {
    await page.getByRole('button', { name: 'Delete ' + NAME + ' Renamed' }).click();
    await page.getByText('Delete Employee', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    assertIncludes((await page.locator('body').innerText()).toLowerCase(), 'irreversible', 'delete confirmation warning missing');
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click(); await page.waitForTimeout(500);
    let emps = await employeesApi(true);
    assert(emps.some(e => (e.email || '').toLowerCase() === EMAIL), 'employee deleted despite cancel');
    await page.getByRole('button', { name: 'Delete ' + NAME + ' Renamed' }).click();
    await page.getByRole('button', { name: /Delete Permanently/i }).click();
    await waitToast(page, 'permanently deleted', 15000);
    await page.waitForTimeout(2000);
    emps = await employeesApi(true);
    assert(!emps.some(e => (e.email || '').toLowerCase() === EMAIL), 'employee still exists after delete');
    assertEq(await page.locator('h3[title="' + NAME + ' Renamed"]').count(), 0, 'deleted card still rendered');
    const login = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: 'NewPass!9876' }) });
    assertEq(login.status, 401, 'deleted account can still log in');
    newEmpId = null;
  });

  await suite.t('E15', 'self-delete is prevented for an admin (throwaway account)', async () => {
    const email = ('zz-selfdel-' + Date.now() + '@example.com').toLowerCase();
    const created = await apiJson('/api/employees', { method: 'POST', token: adminToken, body: { name: 'zzSelfDelete', email, password: 'SelfDel!2345', role: 'ADMIN', employeeId: 'ZZ-SELF-' + (Date.now() % 100000) } });
    assertEq(created.status, 201, 'throwaway admin creation failed: ' + JSON.stringify(created.body).slice(0, 200));
    const selfId = created.body.employee.id;
    const selfLogin = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'SelfDel!2345' }) });
    const selfBody = await selfLogin.json();
    const del = await apiJson('/api/employees/' + selfId, { method: 'DELETE', token: selfBody.accessToken });
    await apiJson('/api/employees/' + selfId, { method: 'DELETE', token: adminToken }); // cleanup if still there
    assert(del.status >= 400, 'SECURITY: an admin can delete their own account (status ' + del.status + ') — last-admin lockout risk');
  });

  await suite.t('E16', 'self line-manager assignment rejected', async () => {
    const emps = await employeesApi();
    const admin = emps.find(e => e.email === 'admin@gracewood.example');
    const res = await apiJson('/api/employees/' + admin.id, { method: 'PATCH', token: adminToken, body: { lineManagerId: admin.id } });
    assertEq(res.status, 400, 'self-manager assignment not rejected: ' + res.status);
    assertIncludes(String(res.body && res.body.error), 'own line manager', 'wrong error message');
  });

  await suite.t('E17', 'manager sees team-only directory with no management actions', async () => {
    const c = await newContext(browser); const p = await c.newPage(); await login(p, 'MANAGER');
    await p.evaluate(() => { location.hash = '#/employees'; }); await p.waitForTimeout(1800);
    const body = await p.locator('body').innerText();
    assertIncludes(body, 'My Team & Reports', 'manager heading');
    assert(!body.includes('Provision New User'), 'manager sees provision button');
    assertEq(await p.getByRole('button', { name: /^Edit / }).count(), 0, 'manager sees edit buttons');
    await c.close();
  });

  await suite.t('E18', 'employee sees teammates directory without management actions', async () => {
    const c = await newContext(browser); const p = await c.newPage(); await login(p, 'EMPLOYEE');
    await p.evaluate(() => { location.hash = '#/employees'; }); await p.waitForTimeout(1800);
    const body = await p.locator('body').innerText();
    assertIncludes(body, 'My Teammates', 'employee heading');
    assert(!body.includes('Provision New User'), 'employee sees provision button');
    await c.close();
  });

  await suite.t('E19', 'no unexpected console errors on directory flows', async () => {
    assertEq(bucket.pageerrors.length, 0, 'pageerrors: ' + JSON.stringify(bucket.pageerrors));
    const unexpected = bucket.console.filter(t => !/Failed to load resource/.test(t));
    assertEq(unexpected.length, 0, 'console errors: ' + JSON.stringify(unexpected.slice(0, 5)));
  });

  const payload = await suite.done();
  await browser.close();
  process.exit(payload.counts.fail > 0 ? 1 : 0);
})().catch(async (e) => { console.error('FATAL', e); try { await browser.close(); } catch {} process.exit(1); });
