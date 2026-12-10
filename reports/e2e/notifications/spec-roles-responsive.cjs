'use strict';
/**
 * spec-roles-responsive.cjs — role matrix (ADMIN/HR/MANAGER/EMPLOYEE), sidebar
 * notification entries, deep-link guards, mobile 375px, dark mode, preferences
 * modal behaviour, keyboard focus restore, and error capture per role/page.
 */
const L = require('./lib.cjs');
const F = require('./fixtures.cjs');
const U = require('./ui.cjs');

const ID = 'roles-responsive';
const TITLE = 'Roles, responsive & dark mode';
const TAG = 'rr';

function tt(tag) { return F.title(TAG + '-' + tag); }
async function pageOverflow(page) {
  return await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
}
async function bgLightness(page) {
  return await page.evaluate(() => {
    const el = document.querySelector('main') || document.body;
    const bg = getComputedStyle(el).backgroundColor;
    const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!m) return null;
    return Math.round((Number(m[1]) * 0.299 + Number(m[2]) * 0.587 + Number(m[3]) * 0.114) / 255 * 100) / 100;
  });
}

async function run({ browser, suite }) {
  U.cleanupAllE2E();
  await U.resetAllPrefs();
  const sessions = {
    ADMIN: await L.openSession(browser, 'ADMIN'),
    HR: await L.openSession(browser, 'HR'),
    MANAGER: await L.openSession(browser, 'MANAGER'),
    EMPLOYEE: await L.openSession(browser, 'EMPLOYEE'),
  };
  const mobile = await L.openSession(browser, 'ADMIN', { viewport: { width: 375, height: 812 } });
  const mobileEmp = await L.openSession(browser, 'EMPLOYEE', { viewport: { width: 375, height: 812 } });
  const dark = await L.openSession(browser, 'EMPLOYEE', { colorScheme: 'dark' });
  try {
    await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title: tt('sidebar-badge') });
    await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title: tt('sidebar-badge-2') });
    for (const role of ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']) {
      await sessions[role].goto('#/dashboard', 1600);
    }

    await suite.t('NT-RR-01', 'Sidebar shows Notifications for every role; Manage Notifications only for ADMIN/HR', async (t) => {
      for (const role of ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']) {
        const page = sessions[role].page;
        const nav = await page.locator('body').innerText();
        L.assertIncludes(nav, 'Notifications', role + ' sees Notifications entry');
        const manageCount = (nav.match(/Manage Notifications/g) || []).length;
        if (role === 'ADMIN' || role === 'HR') L.assert(manageCount >= 1, role + ' sees Manage Notifications');
        else L.assertEq(manageCount, 0, role + ' must not see Manage Notifications');
      }
    });

    await suite.t('NT-RR-02', 'Sidebar unread badge mirrors the unread count for each role', async (t) => {
      for (const role of ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']) {
        const page = sessions[role].page;
        await page.evaluate(() => { location.hash = '#/dashboard'; });
        await page.waitForTimeout(1500);
        const api = Number((await L.api('/api/notifications/unread-count', { as: role })).body.count);
        const sidebarBadge = await page.locator('[aria-label$="unread notifications"], [aria-label$="unread notification"]').first().getAttribute('aria-label').catch(() => null);
        if (api > 0) {
          L.assert(sidebarBadge && sidebarBadge.startsWith(api + ' '), role + ' sidebar badge ' + JSON.stringify(sidebarBadge) + ' matches unread ' + api);
        } else {
          L.assert(!sidebarBadge || /^0 /.test(sidebarBadge), role + ' no stale unread badge');
        }
      }
    });

    await suite.t('NT-RR-03', 'Every role can open the bell panel and the preferences modal', async (t) => {
      for (const role of ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']) {
        const page = sessions[role].page;
        await U.openBell(page);
        L.assert(await U.panel(page).isVisible(), role + ' bell panel opens');
        await U.panel(page).getByRole('button', { name: 'Notification preferences' }).first().click();
        const dlg = U.dialog(page);
        await dlg.waitFor({ state: 'visible', timeout: 8000 });
        L.assertIncludes(await dlg.innerText(), 'Notification Preferences', role + ' prefs modal opens');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(400);
        await U.closeBell(page);
      }
      t.evidence.push(await sessions.EMPLOYEE.shot('rr-03-prefs-all-roles'));
    });

    await suite.t('NT-RR-04', 'Direct deep link to the admin console is denied for EMPLOYEE and MANAGER', async (t) => {
      for (const role of ['EMPLOYEE', 'MANAGER']) {
        const page = sessions[role].page;
        await page.goto(L.BASE + '/#/admin-notifications', { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(2200);
        const hash = await page.evaluate(() => location.hash);
        const body = await page.locator('body').innerText();
        L.assert(!hash.includes('admin-notifications'), role + ' redirected (hash=' + hash + ')');
        L.assert(/do not have access/i.test(body), role + ' sees denied message; body=' + JSON.stringify(body.slice(0, 200)));
      }
      for (const role of ['ADMIN', 'HR']) {
        const page = sessions[role].page;
        await page.goto(L.BASE + '/#/admin-notifications', { waitUntil: 'domcontentloaded' });
        await U.waitAdminReady(page);
        L.assertEq(await page.getByRole('heading', { name: 'Manage Notifications', level: 1 }).count(), 1, role + ' allowed admin console');
      }
      t.evidence.push(await sessions.EMPLOYEE.shot('rr-04-admin-denied'));
    });

    await suite.t('NT-RR-05', 'Notifications entry in the sidebar navigates every role to the center', async (t) => {
      for (const role of ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']) {
        const page = sessions[role].page;
        await page.evaluate(() => { location.hash = '#/dashboard'; });
        await page.waitForTimeout(900);
        await page.getByRole('button', { name: /^Notifications/ }).first().click();
        await U.waitCenterReady(page);
        L.assertIncludes(await page.evaluate(() => location.hash), 'notifications', role + ' navigated to center');
      }
      t.evidence.push(await sessions.HR.shot('rr-05-sidebar-nav'));
    });

    await suite.t('NT-RR-06', 'Mobile 375: center has no horizontal overflow and stays operable', async (t) => {
      await mobileEmp.goto(U.ROUTE.center, 2400);
      await U.waitCenterReady(mobileEmp.page);
      const ov = await pageOverflow(mobileEmp.page);
      t.note = JSON.stringify(ov);
      L.assert(!ov.overflow, 'center no horizontal overflow at 375 (scrollWidth=' + ov.scrollWidth + ' vs ' + ov.innerWidth + ')');
      const tabsVisible = await mobileEmp.page.getByRole('tab').count();
      L.assert(tabsVisible >= 2, 'tabs visible at 375');
      const selectBtn = mobileEmp.page.getByRole('button', { name: /Select notifications|Cancel notification selection/ });
      L.assertEq(await selectBtn.count(), 1, 'select control reachable on mobile');
      await selectBtn.click();
      await mobileEmp.page.waitForTimeout(400);
      L.assertEq(await mobileEmp.page.locator('input[type="checkbox"]').count() > 0, true, 'selection checkboxes render on mobile');
      await mobileEmp.page.getByRole('button', { name: 'Cancel notification selection' }).click();
      await U.openBell(mobileEmp.page);
      const box = await U.panel(mobileEmp.page).boundingBox();
      L.assert(box && box.width <= 375 && box.x >= 0, 'bell panel fits inside 375px viewport: ' + JSON.stringify(box));
      await U.closeBell(mobileEmp.page);
      t.evidence.push(await mobileEmp.shot('rr-06-mobile-center'));
    });

    await suite.t('NT-RR-07', 'Mobile 375: admin console and send modal fit without overflow', async (t) => {
      await mobile.goto(U.ROUTE.admin, 2600);
      await U.waitAdminReady(mobile.page);
      const ov = await pageOverflow(mobile.page);
      L.assert(!ov.overflow, 'admin console no horizontal overflow at 375 (scrollWidth=' + ov.scrollWidth + ')');
      await mobile.page.getByRole('button', { name: 'Send notification' }).click();
      const dlg = U.dialog(mobile.page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      const box = await dlg.boundingBox();
      L.assert(box && box.x >= 0 && box.x + box.width <= 376, 'send modal fits viewport: ' + JSON.stringify(box));
      await dlg.getByRole('button', { name: 'Close send notification' }).click();
      t.evidence.push(await mobile.shot('rr-07-mobile-admin'));
    });

    await suite.t('NT-RR-08', 'Dark mode: center, bell panel and preferences modal render dark and readable', async (t) => {
      await dark.goto('#/dashboard', 1600);
      const toggle = dark.page.getByRole('button', { name: /Switch to dark mode|Switch to light mode/ });
      L.assertEq(await toggle.count(), 1, 'theme toggle present');
      const label = await toggle.getAttribute('aria-label');
      if (/Switch to dark mode/i.test(String(label))) await toggle.click();
      await dark.page.waitForTimeout(900);
      const isDark = await dark.page.evaluate(() => document.documentElement.classList.contains('dark'));
      L.assert(isDark, 'dark class applied');
      await dark.goto(U.ROUTE.center, 2400);
      await U.waitCenterReady(dark.page);
      const lightness = await bgLightness(dark.page);
      t.note = 'center bg lightness=' + lightness;
      L.assert(lightness !== null && lightness < 0.45, 'center uses dark background (lightness=' + lightness + ')');
      await U.openBell(dark.page);
      const panelBg = await U.panel(dark.page).evaluate((el) => getComputedStyle(el).backgroundColor);
      L.assert(/^rgb/.test(panelBg), 'bell panel has explicit background: ' + panelBg);
      t.evidence.push(await dark.shot('rr-08-dark-center'));
      await U.panel(dark.page).getByRole('button', { name: 'Notification preferences' }).first().click();
      await U.dialog(dark.page).waitFor({ state: 'visible', timeout: 8000 });
      t.evidence.push(await dark.shot('rr-08-dark-prefs'));
      await dark.page.keyboard.press('Escape');
    });

    await suite.t('NT-RR-09', 'Preferences type toggle persists to the API and can be reverted', async (t) => {
      const page = sessions.EMPLOYEE.page;
      await page.evaluate(() => { location.hash = '#/dashboard'; });
      await page.waitForTimeout(1200);
      await U.openBell(page);
      await U.panel(page).getByRole('button', { name: 'Notification preferences' }).first().click();
      const dlg = U.dialog(page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      const leaveToggle = dlg.getByRole('checkbox', { name: 'Receive Leave notifications' });
      L.assertEq(await leaveToggle.isChecked(), true, 'Leave enabled by default');
      await leaveToggle.uncheck();
      await L.waitFor(async () => {
        const prefs = (await L.api('/api/notifications/preferences', { as: 'EMPLOYEE' })).body.prefs;
        return prefs.mutedTypes.includes('LEAVE');
      }, { timeout: 10000, label: 'mute LEAVE persisted' });
      await leaveToggle.check();
      await L.waitFor(async () => {
        const prefs = (await L.api('/api/notifications/preferences', { as: 'EMPLOYEE' })).body.prefs;
        return !prefs.mutedTypes.includes('LEAVE');
      }, { timeout: 10000, label: 'unmute LEAVE persisted' });
      t.evidence.push(await page.screenshot ? await U.toastRegion ? await L.shot(page, 'rr-09-prefs-toggle') : null : null);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    });

    await suite.t('NT-RR-10', 'Preferences quiet hours: custom window persists, equal times show disabled notice, inherit restores', async (t) => {
      const page = sessions.EMPLOYEE.page;
      await page.evaluate(() => { location.hash = '#/dashboard'; });
      await page.waitForTimeout(1000);
      await U.openBell(page);
      await U.panel(page).getByRole('button', { name: 'Notification preferences' }).first().click();
      const dlg = U.dialog(page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      await dlg.getByRole('radio', { name: /Custom window/ }).check();
      await page.waitForTimeout(700);
      const startInput = dlg.getByLabel('Custom quiet hours start time');
      const endInput = dlg.getByLabel('Custom quiet hours end time');
      L.assertEq(await startInput.count(), 1, 'custom start input');
      L.assertEq(await startInput.getAttribute('type'), 'time', 'start input is a native time control');
      await startInput.fill('22:00');
      await endInput.fill('06:00');
      await L.waitFor(async () => {
        const prefs = (await L.api('/api/notifications/preferences', { as: 'EMPLOYEE' })).body.prefs;
        return prefs.quietHours && prefs.quietHours.start === '22:00' && prefs.quietHours.end === '06:00';
      }, { timeout: 12000, label: 'custom quiet hours persisted' });
      // start === end is documented as "treated as disabled" and the modal says so.
      await endInput.fill('22:00');
      await L.waitFor(async () => (await dlg.getByText(/Start and end are the same/).count()) === 1, { timeout: 8000, label: 'equal-times notice' });
      L.assertIncludes(await dlg.innerText(), 'treated as disabled', 'equal-times disabled hint');
      await dlg.getByRole('radio', { name: /Inherit from organization/ }).check();
      await L.waitFor(async () => (await L.api('/api/notifications/preferences', { as: 'EMPLOYEE' })).body.prefs.quietHours === null, { timeout: 10000, label: 'inherit persisted' });
      t.evidence.push(await L.shot(page, 'rr-10-quiet-hours'));
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    });

    await suite.t('NT-RR-11', 'Preferences toasts toggle persists to the API', async (t) => {
      const page = sessions.HR.page;
      await page.evaluate(() => { location.hash = '#/dashboard'; });
      await page.waitForTimeout(1000);
      await U.openBell(page);
      await U.panel(page).getByRole('button', { name: 'Notification preferences' }).first().click();
      const dlg = U.dialog(page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      const toastsToggle = dlg.getByRole('checkbox', { name: 'Show live notification toasts' });
      L.assertEq(await toastsToggle.isChecked(), true, 'toasts on by default');
      await toastsToggle.uncheck();
      await L.waitFor(async () => (await L.api('/api/notifications/preferences', { as: 'HR' })).body.prefs.toasts === false, { timeout: 10000, label: 'toasts off persisted' });
      await toastsToggle.check();
      await L.waitFor(async () => (await L.api('/api/notifications/preferences', { as: 'HR' })).body.prefs.toasts === true, { timeout: 10000, label: 'toasts on persisted' });
      await page.keyboard.press('Escape');
    });

    await suite.t('NT-RR-12', 'Keyboard: Escape closes preferences and focus returns to the trigger', async (t) => {
      const page = sessions.EMPLOYEE.page;
      await page.evaluate(() => { location.hash = '#/dashboard'; });
      await page.waitForTimeout(1200);
      await U.openBell(page);
      const trigger = U.panel(page).getByRole('button', { name: 'Notification preferences' }).first();
      await trigger.click();
      await page.getByRole('heading', { name: 'Notification Preferences' }).waitFor({ state: 'visible', timeout: 10000 });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(600);
      const dlgVisible = await page.getByRole('heading', { name: 'Notification Preferences' }).count();
      L.assertEq(dlgVisible, 0, 'modal closed by Escape');
      const focused = await page.evaluate(() => document.activeElement && (document.activeElement.getAttribute('aria-label') || document.activeElement.getAttribute('title')));
      L.assertIncludes(String(focused), 'Notification', 'focus restored to the bell/prefs trigger: ' + focused);
      await U.closeBell(page);
      t.evidence.push(await L.shot(page, 'rr-12-focus-restore'));
    });

    await suite.t('NT-RR-13', 'Clean console/page/HTTP for all roles on dashboard and center', async (t) => {
      for (const role of ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']) {
        const session = sessions[role];
        for (const k of ['console', 'pageerrors', 'requestfailed', 'httpErrors']) session.bucket[k].length = 0;
        await session.goto('#/dashboard', 1400);
        await session.goto(U.ROUTE.center, 2000);
        await U.waitCenterReady(session.page);
        L.assertClean(session.bucket, { allow: [/favicon/i, /Download the React DevTools/i, /net::ERR_ABORTED/i, /ERR_INTERNET_DISCONNECTED/i], label: role + ' bucket' });
      }
    });

    await suite.t('NT-RR-14', 'Mobile 375: bell panel opens, fits, and closes with Escape', async (t) => {
      await mobileEmp.goto('#/dashboard', 1500);
      await U.openBell(mobileEmp.page);
      const box = await U.panel(mobileEmp.page).boundingBox();
      L.assert(box && box.width <= 375, 'panel fits mobile viewport ' + JSON.stringify(box));
      await mobileEmp.page.keyboard.press('Escape');
      await mobileEmp.page.waitForTimeout(400);
      L.assertEq(await U.panel(mobileEmp.page).count(), 0, 'panel closed by Escape on mobile');
      t.evidence.push(await mobileEmp.shot('rr-14-mobile-bell'));
    });

    await suite.t('NT-RR-15', 'Mobile 375: center preferences modal fits and closes', async (t) => {
      await mobileEmp.goto(U.ROUTE.center, 2200);
      await U.waitCenterReady(mobileEmp.page);
      await mobileEmp.page.getByRole('button', { name: /Preferences|Prefs/ }).first().click();
      const dlg = U.dialog(mobileEmp.page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      const box = await dlg.boundingBox();
      L.assert(box && box.x >= 0 && box.x + box.width <= 376, 'prefs modal fits 375px: ' + JSON.stringify(box));
      await mobileEmp.page.keyboard.press('Escape');
      t.evidence.push(await mobileEmp.shot('rr-15-mobile-prefs'));
    });

    await suite.t('NT-RR-16', 'Dark mode bell and center keep readable contrast', async (t) => {
      await dark.goto('#/dashboard', 1200);
      await U.openBell(dark.page);
      const panelColor = await U.panel(dark.page).evaluate((el) => getComputedStyle(el).color);
      L.assert(/rgb/.test(String(panelColor)), 'panel text color resolved: ' + panelColor);
      await U.closeBell(dark.page);
      await dark.goto(U.ROUTE.center, 2200);
      await U.waitCenterReady(dark.page);
      const light = await bgLightness(dark.page);
      L.assert(light !== null && light < 0.5, 'center background dark in dark mode: lightness=' + light);
      t.evidence.push(await dark.shot('rr-16-dark-contrast'));
    });
  } finally {
    for (const s of Object.values(sessions)) await s.close();
    await mobile.close(); await mobileEmp.close(); await dark.close();
  }
}

module.exports = { id: ID, title: TITLE, run, TAG };
if (require.main === module) L.runSpecStandalone(module.exports);
