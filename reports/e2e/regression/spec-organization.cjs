'use strict';
const {
  makeBrowser, newContext, login, attachCapture, newBucket, shot, BASE, API,
  assert, assertEq, assertIncludes, createSuite, waitToast, apiLogin, apiJson, unique,
} = require('./lib.cjs');

const suite = createSuite('organization');
const TAG = unique('zzOrg');
let browser, ctx, page, bucket, adminToken, deptName, desigName, teamName, holidayName, shiftName, locName, empName;

const openTab = async (tab) => {
  await page.evaluate(() => { location.hash = '#/organization'; }); await page.waitForTimeout(1500);
  await page.getByRole('button', { name: tab, exact: true }).click(); await page.waitForTimeout(900);
};
const modal = () => page.locator('div.fixed.inset-0 form');
const confirmDelete = async () => {
  const heading = page.getByRole('heading', { name: 'Confirm Deletion' });
  await heading.waitFor({ state: 'visible', timeout: 5000 });
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await waitToast(page, 'Deleted successfully', 8000);
  await page.waitForTimeout(1000);
};
const cleanupLeftovers = async () => {
  // remove test-prefixed org entries through the API settings endpoint if any survived
};

(async () => {
  browser = await makeBrowser(); adminToken = await apiLogin('ADMIN');
  ctx = await newContext(browser); page = await ctx.newPage(); bucket = newBucket(); attachCapture(page, bucket);
  await login(page, 'ADMIN');
  const settings = await apiJson('/api/settings', { token: adminToken });
  const employees = (await apiJson('/api/employees', { token: adminToken })).body.employees || [];

  await suite.t('O01', 'all nine organization tabs render', async () => {
    const tabs = { STRUCTURE: 'Departments', TEAMS: 'Management Teams', PLACEMENT: 'Office Geofences', SHIFTS: 'Shift Definitions', WORKFLOW: 'Approval Route', LEAVES: 'Global Defaults', HOLIDAYS: 'Holiday Calendar', NOTIFICATIONS: 'Automatic notification types', SYSTEM: 'Organization Name' };
    for (const [tab, marker] of Object.entries(tabs)) {
      await openTab(tab);
      assertIncludes((await page.locator('body').innerText()).toLowerCase(), marker.toLowerCase(), 'tab ' + tab + ' missing ' + marker);
    }
  });

  await suite.t('O02', 'add + edit + delete department persists and is confirmed', async () => {
    deptName = TAG + ' Dept';
    await openTab('STRUCTURE');
    await page.getByRole('button', { name: 'Add department' }).click();
    await page.getByText('DEPT Configuration', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    await modal().locator('input').first().fill(deptName);
    await modal().getByRole('button', { name: /Confirm/ }).click();
    await waitToast(page, 'Created successfully', 8000); await page.waitForTimeout(900);
    assertIncludes(await page.locator('body').innerText(), deptName, 'new department not listed');
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500);
    await openTab('STRUCTURE');
    assertIncludes(await page.locator('body').innerText(), deptName, 'department not persisted after reload');
    // edit
    await page.getByRole('button', { name: 'Edit department ' + deptName }).click();
    await page.getByText('DEPT Configuration', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    await modal().locator('input').first().fill(deptName + ' Renamed');
    await modal().getByRole('button', { name: /Confirm/ }).click();
    await waitToast(page, 'Changes saved successfully', 8000); await page.waitForTimeout(800);
    assertIncludes(await page.locator('body').innerText(), deptName + ' Renamed', 'department rename not shown');
    deptName = deptName + ' Renamed';
    // delete (regression: delete used to be a no-op)
    await page.getByRole('button', { name: 'Delete department ' + deptName }).click();
    await confirmDelete();
    assert(!(await page.locator('body').innerText()).includes(deptName), 'deleted department still listed');
  });

  await suite.t('O03', 'add + delete designation persists with confirm', async () => {
    desigName = TAG + ' Desig';
    await openTab('STRUCTURE');
    await page.getByRole('button', { name: 'Add designation' }).click();
    await page.getByText('DESIG Configuration', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    await modal().locator('input').first().fill(desigName);
    await modal().getByRole('button', { name: /Confirm/ }).click();
    await waitToast(page, 'Created successfully', 8000); await page.waitForTimeout(800);
    assertIncludes(await page.locator('body').innerText(), desigName, 'designation not created');
    await page.getByRole('button', { name: 'Delete designation ' + desigName }).click();
    await confirmDelete();
    assert(!(await page.locator('body').innerText()).includes(desigName), 'designation not deleted');
  });

  await suite.t('O04', 'team create/edit/delete with confirmation', async () => {
    teamName = TAG + ' Team';
    await openTab('TEAMS');
    await page.getByRole('button', { name: /Create Team/i }).click();
    await page.getByText('TEAM Configuration', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    await modal().locator('input').first().fill(teamName);
    const selects = modal().locator('select');
    await selects.nth(0).selectOption({ index: 1 }).catch(() => {});
    await selects.nth(1).selectOption({ label: 'Deepa Iyer' }).catch(() => {});
    await modal().getByText('Arjun Patel', { exact: true }).click().catch(() => {});
    await modal().getByRole('button', { name: /Confirm/ }).click();
    await waitToast(page, 'Created successfully', 8000); await page.waitForTimeout(1000);
    assertIncludes(await page.locator('body').innerText(), teamName, 'team not created');
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500); await openTab('TEAMS');
    assertIncludes(await page.locator('body').innerText(), teamName, 'team not persisted');
    // delete must ask for confirmation (regression: used to delete instantly)
    await page.getByRole('button', { name: 'Delete team ' + teamName }).click();
    await page.getByRole('heading', { name: 'Confirm Deletion' }).waitFor({ state: 'visible', timeout: 5000 });
    await page.getByRole('button', { name: 'Cancel', exact: true }).click(); await page.waitForTimeout(500);
    assertIncludes(await page.locator('body').innerText(), teamName, 'team deleted after cancelling');
    await page.getByRole('button', { name: 'Delete team ' + teamName }).click();
    await confirmDelete();
    assert(!(await page.locator('body').innerText()).includes(teamName), 'team still listed after delete');
  });

  await suite.t('O05', 'holiday add + delete', async () => {
    holidayName = TAG + ' Holiday';
    await openTab('HOLIDAYS');
    await page.getByRole('button', { name: 'Add holiday' }).click();
    await page.getByText('HOLIDAY Configuration', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    await modal().locator('input').first().fill(holidayName);
    await modal().locator('input[type=date]').fill('2026-12-25');
    await modal().locator('select').selectOption('FESTIVAL').catch(() => {});
    await modal().getByRole('button', { name: /Confirm/ }).click();
    await waitToast(page, 'Created successfully', 8000); await page.waitForTimeout(1000);
    assertIncludes(await page.locator('body').innerText(), holidayName, 'holiday not listed');
    await page.getByRole('button', { name: 'Delete holiday ' + holidayName }).click();
    await confirmDelete();
    assert(!(await page.locator('body').innerText()).includes(holidayName), 'holiday still listed');
  });

  await suite.t('O06', 'shift add + delete', async () => {
    shiftName = TAG + ' Shift';
    await openTab('SHIFTS');
    await page.getByRole('button', { name: 'Add shift' }).click();
    await page.getByText('SHIFT Configuration', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    await modal().locator('input').first().fill(shiftName);
    const times = modal().locator('input[type=time]');
    await times.nth(0).fill('09:00'); await times.nth(1).fill('18:00');
    await modal().getByRole('button', { name: /Confirm/ }).click();
    await waitToast(page, 'Created successfully', 8000); await page.waitForTimeout(1000);
    assertIncludes(await page.locator('body').innerText(), shiftName, 'shift not listed');
    await page.getByRole('button', { name: 'Delete shift ' + shiftName }).click();
    await confirmDelete();
    assert(!(await page.locator('body').innerText()).includes(shiftName), 'shift still listed');
  });

  await suite.t('O07', 'office geofence add + delete', async () => {
    locName = TAG + ' Office';
    await openTab('PLACEMENT');
    await page.getByRole('button', { name: 'Add office geofence' }).click();
    await page.getByText('LOCATION Configuration', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    await modal().locator('input').first().fill(locName);
    const nums = modal().locator('input[type=number]');
    await nums.nth(0).fill('23.8103'); await nums.nth(1).fill('90.4125'); await nums.nth(2).fill('150');
    await modal().getByRole('button', { name: /Confirm/ }).click();
    await waitToast(page, 'Created successfully', 8000); await page.waitForTimeout(1000);
    assertIncludes(await page.locator('body').innerText(), locName, 'geofence not listed');
    await page.getByRole('button', { name: 'Delete office location ' + locName }).click();
    await confirmDelete();
    assert(!(await page.locator('body').innerText()).includes(locName), 'geofence still listed');
  });

  await suite.t('O08', 'leave defaults autosave and custom override does not touch global defaults', async () => {
    await openTab('LEAVES');
    const annual = page.getByRole('spinbutton', { name: /Default Annual Leave days per year/ });
    const original = await annual.inputValue();
    await annual.fill('16'); await page.waitForTimeout(1800);
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500); await openTab('LEAVES');
    assertEq(await page.getByRole('spinbutton', { name: /Default Annual Leave days per year/ }).inputValue(), '16', 'annual default did not persist');
    await page.getByRole('spinbutton', { name: /Default Annual Leave days per year/ }).fill(original); await page.waitForTimeout(1800);
    // custom override
    await page.getByRole('button', { name: /Add Custom Policy/i }).click();
    await page.getByText('OVERRIDE Configuration', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
    await modal().locator('select').first().selectOption({ index: 1 });
    const numInputs = modal().locator('input[type=number]');
    await numInputs.first().fill('20');
    await modal().getByRole('button', { name: /Confirm/ }).click();
    await waitToast(page, 'Created successfully', 8000); await page.waitForTimeout(1200);
    assertIncludes((await page.locator('body').innerText()).toLowerCase(), 'employee overrides', 'override section missing');
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500); await openTab('LEAVES');
    assertEq(await page.getByRole('spinbutton', { name: /Default Annual Leave days per year/ }).inputValue(), original, 'custom override changed the global default (regression)');
    const remove = page.getByRole('button', { name: /Remove custom leave policy for/ }).first();
    assert(await remove.count(), 'override row not persisted');
    await remove.click();
    await page.getByRole('heading', { name: 'Remove Custom Policy' }).waitFor({ state: 'visible', timeout: 5000 });
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await waitToast(page, 'Custom policy removed', 8000);
  });

  await suite.t('O09', 'notification settings save and persist', async () => {
    await openTab('NOTIFICATIONS');
    // v2 UI (docs/NOTIFICATIONS.md): org quiet hours are toast-only and use the
    // "Enable organization quiet hours" switch; the save button lives in the
    // sticky footer and only appears once there are changes.
    const quiet = page.getByRole('checkbox', { name: 'Enable organization quiet hours' });
    const before = await quiet.isChecked();
    if (!before) await quiet.check();
    await page.getByRole('button', { name: 'Save notification settings' }).click();
    await waitToast(page, 'saved', 10000);
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500); await openTab('NOTIFICATIONS');
    assert(await page.getByRole('checkbox', { name: 'Enable organization quiet hours' }).isChecked(), 'quiet hours setting not persisted');
    if (!before) { await page.getByRole('checkbox', { name: 'Enable organization quiet hours' }).uncheck(); await page.getByRole('button', { name: 'Save notification settings' }).click(); await page.waitForTimeout(1500); }
  });

  await suite.t('O10', 'organization name save and restore', async () => {
    await openTab('SYSTEM');
    const nameInput = page.getByRole('textbox', { name: 'Organization name' });
    const original = await nameInput.inputValue();
    await nameInput.fill(original + ' Test');
    await page.getByRole('button', { name: /Save Organization/i }).click();
    await waitToast(page, 'updated successfully', 10000); await page.waitForTimeout(1200);
    let org = await apiJson('/api/organizations/current', { token: adminToken });
    assertIncludes(String((org.body.data || {}).name), 'Test', 'org name not saved: ' + JSON.stringify(org.body));
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500); await openTab('SYSTEM');
    await page.getByRole('textbox', { name: 'Organization name' }).fill(original);
    await page.getByRole('button', { name: /Save Organization/i }).click();
    await waitToast(page, 'updated successfully', 10000); await page.waitForTimeout(1200);
    org = await apiJson('/api/organizations/current', { token: adminToken });
    assertEq((org.body.data || {}).name, original, 'org name not restored');
  });

  await suite.t('O11', 'workflow approval route change persists and restores', async () => {
    await openTab('WORKFLOW');
    const selects = page.locator('select[aria-label$="leave approval route"]');
    assert(await selects.count() > 0, 'no approval route selects');
    const sel = selects.first(); const before = await sel.inputValue();
    const options = await sel.locator('option').evaluateAll(os => os.map(o => o.value));
    const next = options.find(o => o && o !== before);
    await sel.selectOption(next); await page.waitForTimeout(1500);
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500); await openTab('WORKFLOW');
    assertEq(await page.locator('select[aria-label$="leave approval route"]').first().inputValue(), next, 'approval route not persisted');
    await page.locator('select[aria-label$="leave approval route"]').first().selectOption(before); await page.waitForTimeout(1500);
  });

  await suite.t('O12', 'no console errors during organization edits', async () => {
    assertEq(bucket.pageerrors.length, 0, 'pageerrors: ' + JSON.stringify(bucket.pageerrors.slice(0, 4)));
    const unexpected = bucket.console.filter(t => !/Failed to load resource/.test(t));
    assertEq(unexpected.length, 0, 'console errors: ' + JSON.stringify(unexpected.slice(0, 5)));
  });

  const payload = await suite.done();
  await browser.close();
  process.exit(payload.counts.fail > 0 ? 1 : 0);
})().catch(async (e) => { console.error('FATAL', e); try { await browser.close(); } catch {} process.exit(1); });
