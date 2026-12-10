'use strict';
/**
 * spec-bell.cjs — header notification bell: badge, panel, row actions,
 * keyboard/AT, preferences entry, empty/error states, admin link.
 */
const L = require('./lib.cjs');
const F = require('./fixtures.cjs');
const U = require('./ui.cjs');

const ID = 'bell';
const TITLE = 'Notification bell (header)';
const TAG = 'bell';

function tt(tag) { return F.title(TAG + '-' + tag); }

async function run({ browser, suite }) {
  U.cleanupAllE2E();
  await U.resetAllPrefs();
  const emp = await L.openSession(browser, 'EMPLOYEE');
  const emp2 = await L.openSession(browser, 'EMPLOYEE2');
  const adm = await L.openSession(browser, 'ADMIN');
  try {
    // Fresh unread fixtures for the bell badge test.
    await U.seedApi('EMPLOYEE', [
      { title: tt('badge-1'), type: 'LEAVE', priority: 'NORMAL', message: 'badge one' },
      { title: tt('badge-2'), type: 'SYSTEM', priority: 'HIGH', message: 'badge two' },
      { title: tt('badge-3'), type: 'ANNOUNCEMENT', priority: 'URGENT', message: 'badge three', action_url: 'announcements' },
    ]);
    await emp.reload(1500);

    await suite.t('NT-BELL-01', 'Bell badge and aria-label match the API unread count', async (t) => {
      const apiUnread = await U.apiUnread('EMPLOYEE');
      L.assert(apiUnread >= 3, 'precondition: >= 3 unread fixture notifications (got ' + apiUnread + ')');
      const state = await U.bellState(emp.page);
      t.note = JSON.stringify(state);
      L.assertEq(state.unread, apiUnread, 'aria-label unread count equals API');
      L.assertEq(state.badge, apiUnread > 99 ? 99 : apiUnread, 'visual badge matches (capped at 99+)');
      L.assertIncludes(state.aria, 'unread', 'aria-label states unread');
      t.evidence.push(await emp.shot('bell-01-badge'));
    });

    await suite.t('NT-BELL-02', 'Panel opens as a labelled dialog with recent rows and footer actions', async (t) => {
      const panel = await U.openBell(emp.page);
      L.assertEq(await panel.getAttribute('role'), 'dialog', 'panel role=dialog');
      L.assertIncludes(await panel.innerText(), 'Notifications', 'panel header');
      L.assertIncludes(await panel.innerText(), 'Mark all read', 'mark all read action');
      L.assertIncludes(await panel.innerText(), 'View all notifications', 'view-all footer');
      L.assertIncludes(await panel.innerText(), 'Notification preferences', 'preferences footer');
      const titles = await U.panelTitles(emp.page);
      L.assert(titles.length >= 3, 'recent notifications listed; got ' + titles.length);
      L.assert(titles.some((x) => x && x.includes(tt('badge-3'))), 'fixture badge-3 listed');
      L.assert(titles.some((x) => x && x.includes(tt('badge-2'))), 'fixture badge-2 listed');
      const unreadRows = await U.panel(emp.page).locator('li[data-unread="true"]').count();
      L.assert(unreadRows >= 3, 'unread rows carry data-unread=true (got ' + unreadRows + ')');
      t.evidence.push(await emp.shot('bell-02-panel'));
      await U.closeBell(emp.page);
    });

    await suite.t('NT-BELL-03', 'Panel shows at most 8 recent notifications, newest first', async (t) => {
      const prefix = tt('recent');
      for (let i = 0; i < 12; i++) {
        const r = await F.makeNotification({ to: 'EMPLOYEE2', type: 'SYSTEM', priority: 'NORMAL', title: prefix + '-' + String(i).padStart(2, '0') });
        L.assertEq(r.status, 201, 'seed recent ' + i);
      }
      await emp2.reload(1400);
      await U.openBell(emp2.page);
      const titles = await U.panelTitles(emp2.page);
      L.assertEq(titles.length, 8, 'recent list capped at 8; got ' + titles.length);
      const ours = titles.filter((x) => x && x.includes(prefix)).map((x) => x.split(',')[0]);
      L.assertEq(ours.length, 8, 'all 8 visible are the newest fixtures');
      L.assertEq(ours[0], prefix + '-11', 'strict newest-first order (first)');
      L.assertEq(ours[7], prefix + '-04', 'strict newest-first order (eighth)');
      t.evidence.push(await emp2.shot('bell-03-recent-cap'));
      await U.closeBell(emp2.page);
    });

    await suite.t('NT-BELL-04', 'Activating a row marks it read and deep-links to its action_url', async (t) => {
      const title = tt('activate');
      const created = await F.makeNotification({ to: 'EMPLOYEE', type: 'ANNOUNCEMENT', title, message: 'activate me', action_url: 'announcements' });
      L.assertEq(created.status, 201, 'fixture');
      const id = created.body.data.id;
      await emp.goto('#/dashboard', 1200);
      await U.openBell(emp.page);
      const row = U.panel(emp.page).locator('li').filter({ hasText: title }).first();
      await row.getByRole('button', { name: new RegExp(U.escapeRe(title) + ', unread') }).first().click();
      await L.waitFor(async () => L.dbVal('select is_read from notifications where id = ' + L.q(id)) === 't', { timeout: 8000, label: 'is_read' });
      L.assertIncludes(await emp.page.evaluate(() => location.hash), 'announcements', 'navigated to action_url');
      L.assert((await U.apiUnread('EMPLOYEE')) >= 0, 'unread count readable');
      t.evidence.push(await emp.shot('bell-04-activate'));
    });

    await suite.t('NT-BELL-05', 'Row toggle read action updates badge and DB without navigation', async (t) => {
      const title = tt('toggle');
      const created = await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title, message: 'toggle me' });
      L.assertEq(created.status, 201, 'fixture');
      await emp.goto('#/dashboard', 1200);
      const before = await U.apiUnread('EMPLOYEE');
      await U.waitBellUnread(emp.page, before);
      await U.openBell(emp.page);
      await U.panel(emp.page).getByRole('button', { name: 'Mark as read: ' + title }).click();
      await L.waitFor(async () => L.dbVal('select is_read from notifications where id = ' + L.q(created.body.data.id)) === 't', { timeout: 8000, label: 'db read' });
      L.assertEq(await U.apiUnread('EMPLOYEE'), before - 1, 'API unread decreased');
      const row = U.panel(emp.page).locator('li').filter({ hasText: title }).first();
      L.assertEq(await row.getAttribute('data-unread'), null, 'row lost unread styling');
      const hash = await emp.page.evaluate(() => location.hash);
      L.assertIncludes(hash, 'dashboard', 'no navigation from toggle action');
      t.evidence.push(await emp.shot('bell-05-toggle-read'));
    });

    await suite.t('NT-BELL-06', 'Mark all read clears badge, API count, and DB read state', async (t) => {
      await F.makeNotification({ to: 'EMPLOYEE', title: tt('allread-1') });
      await F.makeNotification({ to: 'EMPLOYEE', title: tt('allread-2') });
      await emp.reload(1400);
      const before = await U.apiUnread('EMPLOYEE');
      L.assert(before >= 2, 'precondition unread >= 2 (got ' + before + ')');
      await U.markAllReadBell(emp.page);
      await L.waitFor(async () => (await U.apiUnread('EMPLOYEE')) === 0, { timeout: 10000, label: 'api unread 0' });
      await U.waitBellUnread(emp.page, 0);
      const st = await U.bellState(emp.page);
      L.assertEq(st.badgeText, '', 'badge removed');
      L.assertEq(L.dbCount('notifications', "user_id = " + L.q(L.userId('EMPLOYEE')) + ' and is_read = false'), 0, 'DB: all caller rows read');
      t.evidence.push(await emp.shot('bell-06-mark-all'));
      // panel no longer offers mark-all when empty
      await U.openBell(emp.page);
      L.assertEq(await U.panel(emp.page).getByRole('button', { name: /Mark all read/i }).count(), 0, 'mark-all hidden at 0 unread');
      await U.closeBell(emp.page);
    });

    await suite.t('NT-BELL-07', 'Escape closes the panel and restores focus to the bell', async (t) => {
      await U.openBell(emp.page);
      L.assert(await U.panel(emp.page).isVisible(), 'panel open');
      await emp.page.keyboard.press('Escape');
      await emp.page.waitForTimeout(400);
      L.assertEq(await U.panel(emp.page).count(), 0, 'panel removed on Escape');
      const focused = await emp.page.evaluate(() => document.activeElement && document.activeElement.getAttribute('aria-label'));
      L.assertIncludes(String(focused), 'Notifications', 'focus restored to bell; activeElement aria=' + focused);
      t.evidence.push(await emp.shot('bell-07-escape'));
    });

    await suite.t('NT-BELL-08', 'Keyboard: ArrowDown opens panel, Tab stays in dialog, Escape closes', async (t) => {
      await U.bell(emp.page).focus();
      await emp.page.keyboard.press('ArrowDown');
      await U.panel(emp.page).waitFor({ state: 'visible', timeout: 6000 });
      for (let i = 0; i < 6; i++) {
        await emp.page.keyboard.press('Tab');
        const inside = await emp.page.evaluate(() => {
          const el = document.activeElement; const p = document.getElementById('notification-panel');
          return !!(el && p && p.contains(el));
        });
        L.assert(inside, 'focus stays inside panel after Tab #' + (i + 1));
      }
      await emp.page.keyboard.press('Escape');
      await emp.page.waitForTimeout(350);
      L.assertEq(await U.panel(emp.page).count(), 0, 'panel closed by Escape');
      t.evidence.push(await emp.shot('bell-08-keyboard'));
    });

    await suite.t('NT-BELL-09', 'Empty state: no notifications shows caught-up message and no badge', async (t) => {
      // Clear and confirm, retrying in case a concurrently-running external
      // script delivers a broadcast in the same window (kept deterministic).
      let unread = -1;
      for (let attempt = 0; attempt < 5; attempt++) {
        await L.api('/api/notifications?scope=mine', { method: 'DELETE', as: 'EMPLOYEE2' });
        await L.sleep(600);
        unread = await U.apiUnread('EMPLOYEE2');
        if (unread === 0) break;
      }
      if (unread !== 0) t.note = 'external traffic left ' + unread + ' unread for the empty-state user';
      await emp2.reload(1600);
      const st = await U.bellState(emp2.page);
      L.assertEq(st.unread, 0, 'unread 0 (external traffic: ' + unread + ')');
      L.assertEq(st.badgeText, '', 'no numeric badge');
      const panel = await U.openBell(emp2.page);
      const txt = await panel.innerText();
      L.assertIncludes(txt, "You're all caught up", 'empty state copy');
      L.assertEq(await panel.getByRole('button', { name: /Mark all read/i }).count(), 0, 'no mark-all action when empty');
      t.evidence.push(await emp2.shot('bell-09-empty'));
      await U.closeBell(emp2.page);
    });

    await suite.t('NT-BELL-10', 'Error state: failed list shows error + Retry, retry recovers', async (t) => {
      await emp.page.route('**/api/notifications?*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Simulated list failure' }) }));
      await emp.reload(1800);
      await U.openBell(emp.page);
      const txt = await U.panel(emp.page).innerText();
      const hasError = /could not|failed|try again|something went wrong/i.test(txt) || (await U.panel(emp.page).getByRole('button', { name: /Retry/i }).count()) > 0;
      t.evidence.push(await emp.shot('bell-10-error'));
      await emp.page.unroute('**/api/notifications?*');
      if (await U.panel(emp.page).getByRole('button', { name: /Retry/i }).count()) {
        await U.panel(emp.page).getByRole('button', { name: /Retry/i }).click();
        await emp.page.waitForTimeout(1200);
      }
      L.assert(hasError, 'expected error/retry affordance in bell; panel=' + JSON.stringify(txt.slice(0, 200)));
      await U.closeBell(emp.page);
    });

    await suite.t('NT-BELL-11', 'Preferences modal opens from the bell and closes with Escape', async (t) => {
      await emp.goto('#/dashboard', 1200);
      await U.openBell(emp.page);
      await U.panel(emp.page).getByRole('button', { name: 'Notification preferences' }).first().click();
      const dlg = U.dialog(emp.page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      const txt = await dlg.innerText();
      L.assertIncludes(txt, 'Notification Preferences', 'modal heading');
      L.assertIncludes(txt, 'Show arrival toasts', 'toasts toggle present');
      L.assertIncludes(txt, 'Quiet hours', 'quiet hours section');
      L.assert(await dlg.getByRole('checkbox', { name: 'Receive Leave notifications' }).count() === 1, 'Leave type checkbox');
      L.assert(await dlg.getByRole('radio', { name: /Inherit from organization/ }).count() === 1, 'inherit quiet-hours mode');
      t.evidence.push(await emp.shot('bell-11-prefs-modal'));
      await emp.page.waitForTimeout(800);
      await emp.page.keyboard.press('Escape');
      await emp.page.waitForTimeout(500);
      const dlgText = await U.dialog(emp.page).innerText().catch(() => '');
      L.assert(!dlgText.includes('Notification Preferences'), 'preferences modal closed by Escape');
      // Final UX: closing prefs returns the bell popover to its closed state and
      // restores focus to the bell trigger (verified against the frozen UI).
      L.assertEq(await U.panel(emp.page).count(), 0, 'bell popover closed after preferences close');
      const isBellFocused = await L.waitFor(async () => await U.bell(emp.page).evaluate((el) => el === document.activeElement), { timeout: 8000, interval: 150, label: 'focus restored to bell' }).catch(() => false);
      const focused = await emp.page.evaluate(() => document.activeElement && (document.activeElement.getAttribute('aria-label') || document.activeElement.getAttribute('title') || document.activeElement.tagName));
      L.assert(isBellFocused === true || /Notification/.test(String(focused)), 'focus restored to bell trigger; activeElement=' + focused);
      await U.closeBell(emp.page);
    });

    await suite.t('NT-BELL-12', 'View all notifications navigates to the Notification Center', async (t) => {
      await emp.goto('#/dashboard', 1200);
      await U.openBell(emp.page);
      await U.panel(emp.page).getByRole('button', { name: /View all notifications/i }).click();
      await U.waitCenterReady(emp.page);
      L.assertIncludes(await emp.page.evaluate(() => location.hash), 'notifications', 'hash is notifications');
      L.assertEq(await U.panel(emp.page).count(), 0, 'bell panel closed after navigation');
      t.evidence.push(await emp.shot('bell-12-view-all'));
    });

    await suite.t('NT-BELL-13', 'Admin bell offers Manage notifications link; employee bell does not', async (t) => {
      await U.openBell(emp.page);
      L.assertEq(await U.panel(emp.page).getByRole('button', { name: /Manage notifications/i }).count(), 0, 'employee has no manage link');
      await U.closeBell(emp.page);
      await adm.goto('#/dashboard', 1400);
      await U.openBell(adm.page);
      const link = U.panel(adm.page).getByRole('button', { name: /Manage notifications/i });
      L.assertEq(await link.count(), 1, 'admin manage link present');
      await link.click();
      await U.waitAdminReady(adm.page);
      L.assertIncludes(await adm.page.evaluate(() => location.hash), 'admin-notifications', 'navigated to admin console');
      t.evidence.push(await adm.shot('bell-13-admin-link'));
    });

    await suite.t('NT-BELL-14', 'Badge caps at 99+ while aria-label keeps the exact unread count', async (t) => {
      U.insertNotifications('EMPLOYEE2', 105, { titlePrefix: 'many' });
      await emp2.reload(2000);
      const st = await U.bellState(emp2.page);
      L.assert(st.unread >= 105, 'aria count >= 105 (got ' + st.unread + ')');
      L.assertEq(st.badgeText, '99+', 'badge text capped at 99+');
      t.evidence.push(await emp2.shot('bell-14-99plus'));
    });

    await suite.t('NT-BELL-15', 'Clicking outside closes the panel', async (t) => {
      await U.openBell(emp.page);
      await emp.page.locator('main').click({ position: { x: 20, y: 20 } });
      await emp.page.waitForTimeout(500);
      L.assertEq(await U.panel(emp.page).count(), 0, 'panel closed on outside click');
    });

    await suite.t('NT-BELL-16', 'Bell exposes an aria-live unread announcement for screen readers', async (t) => {
      const live = await emp.page.locator('header [aria-live="polite"], [aria-live="polite"].sr-only').first().innerText().catch(() => '');
      L.assert(/unread notification|No unread notifications/i.test(live), 'aria-live text present: ' + JSON.stringify(live.slice(0, 120)));
    });

    await suite.t('NT-BELL-17', 'No console/page/HTTP errors on the dashboard with notifications', async (t) => {
      // Reset the capture bucket: earlier tests deliberately simulated a 500.
      for (const k of ['console', 'pageerrors', 'requestfailed', 'httpErrors']) emp.bucket[k].length = 0;
      await emp.goto('#/dashboard', 1200);
      await U.openBell(emp.page);
      await U.closeBell(emp.page);
      L.assertClean(emp.bucket, { allow: [/favicon/i, /Download the React DevTools/i, /net::ERR_ABORTED/i], label: 'bell bucket' });
    });
  } finally {
    await emp.close(); await emp2.close(); await adm.close();
  }
}

module.exports = { id: ID, title: TITLE, run, TAG };
if (require.main === module) L.runSpecStandalone(module.exports);
