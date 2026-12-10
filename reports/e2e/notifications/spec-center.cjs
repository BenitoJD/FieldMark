'use strict';
/**
 * spec-center.cjs — Notification Center page: tabs, type chips, search,
 * grouping, row actions, selection/bulk, pagination, empty/loading/error,
 * preferences entry, live-region and keyboard behaviour.
 */
const L = require('./lib.cjs');
const F = require('./fixtures.cjs');
const U = require('./ui.cjs');

const ID = 'center';
const TITLE = 'Notification Center';
const TAG = 'ctr';

async function run({ browser, suite }) {
  U.cleanupAllE2E();
  await U.resetAllPrefs();
  const emp = await L.openSession(browser, 'EMPLOYEE');
  const emp2 = await L.openSession(browser, 'EMPLOYEE2');
  try {
    // Deterministic fixture set for the center (owned by EMPLOYEE).
    const tag = F.title(TAG + '-base');
    const fixtures = [];
    fixtures.push((await F.makeNotification({ to: 'EMPLOYEE', type: 'LEAVE', priority: 'HIGH', title: tag + '-leave-high', message: 'Leave message alpha', action_url: 'leave' })).body.data);
    fixtures.push((await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', priority: 'URGENT', title: tag + '-system-urgent', message: 'System message beta', action_url: 'notifications' })).body.data);
    fixtures.push((await F.makeNotification({ to: 'EMPLOYEE', type: 'ANNOUNCEMENT', priority: 'NORMAL', title: tag + '-announce', message: 'Announcement gamma', action_url: 'announcements' })).body.data);
    fixtures.push((await F.makeNotification({ to: 'EMPLOYEE', type: 'ATTENDANCE', priority: 'LOW', title: tag + '-attendance', message: 'Attendance delta' })).body.data);
    const read1 = (await F.makeNotification({ to: 'EMPLOYEE', type: 'REVIEW', priority: 'NORMAL', title: tag + '-read-one', message: 'Read one' })).body.data;
    const read2 = (await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', priority: 'NORMAL', title: tag + '-read-two', message: 'Read two' })).body.data;
    await F.markRead('EMPLOYEE', read1.id, true);
    await F.markRead('EMPLOYEE', read2.id, true);
    await emp.goto(U.ROUTE.center, 2200);
    await U.waitCenterReady(emp.page);

    await suite.t('NT-CTR-01', 'Center header and summary counts match the API', async (t) => {
      const counts = (await L.api('/api/notifications/counts', { as: 'EMPLOYEE' })).body;
      const main = await L.mainText(emp.page);
      L.assertIncludes(main, 'Notifications', 'page heading region');
      L.assertIncludes(main, counts.total + (counts.total === 1 ? ' notification' : ' notifications'), 'total summary');
      L.assertIncludes(main, counts.unread + ' unread', 'unread summary');
      L.assert(await emp.page.getByRole('heading', { name: 'Notifications', level: 1 }).count() === 1, 'h1 present');
      t.evidence.push(await emp.shot('ctr-01-header'));
    });

    await suite.t('NT-CTR-02', 'Rows are grouped under day headings with counts', async (t) => {
      const main = await L.mainText(emp.page);
      L.assert(/TODAY/i.test(main), 'Today group rendered');
      const groups = await emp.page.locator('#notif-tabpanel section h2').count();
      L.assert(groups >= 1, 'at least one day group');
      const firstGroup = await emp.page.locator('#notif-tabpanel section').first().innerText();
      L.assert(/\d+/.test(firstGroup), 'group heading shows a count: ' + JSON.stringify(firstGroup.slice(0, 80)));
      t.evidence.push(await emp.shot('ctr-02-groups'));
    });

    await suite.t('NT-CTR-03', 'Row renders title, message, priority badge, type label and action link label', async (t) => {
      const row = U.centerRow(emp.page, tag + '-system-urgent');
      await row.waitFor({ state: 'visible', timeout: 8000 });
      const txt = await row.innerText();
      L.assertIncludes(txt, 'System message beta', 'message rendered');
      L.assert(/Urgent/i.test(txt), 'priority badge: ' + JSON.stringify(txt.slice(0, 120)));
      L.assertIncludes(txt, 'System', 'type label');
      L.assertIncludes(txt, 'Notification Center', 'action link label');
      L.assertIncludes(txt, 'Just now', 'relative time');
      const high = await U.centerRow(emp.page, tag + '-leave-high').innerText();
      L.assert(/High/i.test(high), 'HIGH priority badge: ' + JSON.stringify(high.slice(0, 120)));
      t.evidence.push(await emp.shot('ctr-03-rows'));
    });

    await suite.t('NT-CTR-04', 'All/Unread tabs filter rows and expose aria-selected', async (t) => {
      const allTab = emp.page.getByRole('tab', { name: /^All/ });
      const unreadTab = emp.page.getByRole('tab', { name: /^Unread/ });
      L.assertEq(await allTab.getAttribute('aria-selected'), 'true', 'All tab selected initially');
      await unreadTab.click();
      await emp.page.waitForTimeout(900);
      L.assertEq(await unreadTab.getAttribute('aria-selected'), 'true', 'Unread tab selected');
      L.assertEq(await U.centerRow(emp.page, tag + '-read-one').count(), 0, 'read row hidden on Unread tab');
      L.assertEq(await U.centerRow(emp.page, tag + '-leave-high').count(), 1, 'unread row visible');
      const summary = await L.mainText(emp.page);
      L.assertIncludes(summary, 'Unread notifications', 'unread summary label');
      await allTab.click();
      await emp.page.waitForTimeout(900);
      L.assertEq(await U.centerRow(emp.page, tag + '-read-one').count(), 1, 'read row back on All tab');
      t.evidence.push(await emp.shot('ctr-04-tabs'));
    });

    await suite.t('NT-CTR-05', 'Type chips show counts and filter the list', async (t) => {
      const counts = (await L.api('/api/notifications/counts', { as: 'EMPLOYEE' })).body.byType;
      const chip = emp.page.getByRole('group', { name: 'Filter by notification type' }).getByRole('button', { name: /^Leave/ }).first();
      const chipText = await chip.innerText();
      if (counts.LEAVE) L.assertIncludes(chipText.replace(/\s+/g, ''), String(counts.LEAVE), 'Leave chip count');
      await chip.click();
      await emp.page.waitForTimeout(900);
      L.assertEq(await chip.getAttribute('aria-pressed'), 'true', 'chip pressed');
      L.assertEq(await U.centerRow(emp.page, tag + '-system-urgent').count(), 0, 'non-LEAVE row filtered out');
      L.assertEq(await U.centerRow(emp.page, tag + '-leave-high').count(), 1, 'LEAVE row visible');
      const summary = await L.mainText(emp.page);
      L.assertIncludes(summary, '· Leave', 'filtered summary mentions Leave');
      await chip.click();
      await emp.page.waitForTimeout(900);
      L.assertEq(await U.centerRow(emp.page, tag + '-system-urgent').count(), 1, 'chip toggle restores list');
      t.evidence.push(await emp.shot('ctr-05-chips'));
    });

    await suite.t('NT-CTR-06', 'Search is debounced, filters rows, and Clear restores them', async (t) => {
      const token = 'Tok' + Math.random().toString(36).slice(2, 8);
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title: tag + '-search-' + token, message: 'searchable ' + token });
      await emp.page.reload({ waitUntil: 'domcontentloaded' });
      await U.waitCenterReady(emp.page);
      await emp.page.getByLabel('Search notifications').fill(token);
      await emp.page.waitForTimeout(1200);
      const rows = emp.page.locator('#notif-tabpanel li');
      L.assertEq(await rows.count(), 1, 'single search result; got ' + await rows.count());
      L.assertIncludes(await rows.first().innerText(), token, 'result contains token');
      const summary = await L.mainText(emp.page);
      L.assertIncludes(summary, 'matching "' + token + '"', 'summary echoes query');
      await emp.page.getByLabel('Clear notification search').click();
      await emp.page.waitForTimeout(1200);
      L.assert((await emp.page.locator('#notif-tabpanel li').count()) > 1, 'list restored after clear');
      t.evidence.push(await emp.shot('ctr-06-search'));
    });

    await suite.t('NT-CTR-07', 'No-hit search shows filtered empty state and Clear filters resets', async (t) => {
      await emp.page.getByLabel('Search notifications').fill('zzz-no-such-notification');
      await L.waitFor(async () => /matching "zzz-no-such-notification"/.test(await L.mainText(emp.page)), { timeout: 8000, label: 'search query applied' }).catch(async () => {
        await emp.page.getByLabel('Search notifications').fill('zzz-no-such-notification');
        await emp.page.waitForTimeout(1500);
      });
      const main = await L.mainText(emp.page);
      L.assertIncludes(main, 'No notifications match those filters', 'filtered empty state');
      const clear = emp.page.getByRole('button', { name: 'Clear filters' }).last();
      await clear.click();
      await L.waitFor(async () => (await emp.page.locator('#notif-tabpanel ul[role="list"] li').count()) > 1, { timeout: 10000, interval: 200, label: 'filters cleared and list restored' });
      L.assert((await emp.page.locator('#notif-tabpanel ul[role="list"] li').count()) > 1, 'filters cleared and list restored');
      L.assert(!/matching "/.test(await L.mainText(emp.page)), 'search query cleared from summary');
      t.evidence.push(await emp.shot('ctr-07-empty-filtered'));
    });

    await suite.t('NT-CTR-08', 'Activating a row marks it read and follows its action_url', async (t) => {
      const title = tag + '-announce';
      const row = U.centerRow(emp.page, title);
      await row.getByRole('button', { name: new RegExp('^' + U.escapeRe(title) + ', unread') }).click();
      await L.waitFor(async () => L.dbVal('select is_read from notifications where id = ' + L.q(fixtures[2].id)) === 't', { timeout: 8000, label: 'announce read' });
      L.assertIncludes(await emp.page.evaluate(() => location.hash), 'announcements', 'deep link followed');
      await emp.goto(U.ROUTE.center, 1800);
      await U.waitCenterReady(emp.page);
      t.evidence.push(await emp.shot('ctr-08-activate'));
    });

    await suite.t('NT-CTR-09', 'Row toggle read/unread updates DB, UI and live region', async (t) => {
      const title = tag + '-attendance';
      const fixture = fixtures[3];
      const before = await U.apiUnread('EMPLOYEE');
      await emp.page.evaluate((h) => { location.hash = h; }, U.ROUTE.center);
      await U.waitCenterReady(emp.page);
      await emp.page.getByRole('button', { name: 'Mark as read: ' + title }).click();
      await L.waitFor(async () => L.dbVal('select is_read from notifications where id = ' + L.q(fixture.id)) === 't', { timeout: 8000, label: 'row read' });
      L.assertEq(await U.apiUnread('EMPLOYEE'), before - 1, 'unread dropped');
      await L.waitFor(async () => /marked as read/i.test(await L.mainText(emp.page)), { timeout: 6000, label: 'live region text' }).catch(() => {});
      L.assert(/marked as read/i.test(await L.mainText(emp.page)), 'aria-live announces read');
      await emp.page.getByRole('button', { name: 'Mark as unread: ' + title }).click();
      await L.waitFor(async () => L.dbVal('select is_read from notifications where id = ' + L.q(fixture.id)) === 'f', { timeout: 8000, label: 'row unread' });
      t.evidence.push(await emp.shot('ctr-09-toggle'));
    });

    await suite.t('NT-CTR-10', 'Row delete asks for confirmation; cancel keeps, confirm removes', async (t) => {
      const title = tag + '-read-two';
      const id = read2.id;
      await U.rowDeleteButton(emp.page, title).click();
      const dlg = U.confirmDialog(emp.page);
      await dlg.waitFor({ state: 'visible', timeout: 6000 });
      L.assertIncludes(await dlg.innerText(), 'Delete notification', 'confirm dialog title');
      await U.cancelConfirm(emp.page);
      L.assertEq(L.dbCount('notifications', 'id = ' + L.q(id)), 1, 'row kept after cancel');
      L.assertEq(await U.centerRow(emp.page, title).count(), 1, 'row still listed');
      await U.rowDeleteButton(emp.page, title).click();
      await U.confirm(emp.page, { confirmText: 'Delete' });
      await L.dbWait('select count(*) from notifications where id = ' + L.q(id), (v) => v === '0', { timeout: 8000, label: 'row deleted' });
      await emp.page.waitForTimeout(600);
      L.assertEq(await U.centerRow(emp.page, title).count(), 0, 'row removed from list');
      t.evidence.push(await emp.shot('ctr-10-delete'));
    });

    await suite.t('NT-CTR-11', 'Mark all read clears unread state and disables when nothing unread', async (t) => {
      L.assertEq(await emp.page.getByRole('button', { name: 'Mark all read' }).last().isEnabled(), true, 'mark all enabled while unread exist');
      await emp.page.getByRole('button', { name: 'Mark all read' }).last().click();
      await L.waitFor(async () => (await U.apiUnread('EMPLOYEE')) === 0, { timeout: 10000, label: 'unread 0' });
      await emp.page.waitForTimeout(1000);
      L.assertEq(L.dbCount('notifications', 'user_id = ' + L.q(L.userId('EMPLOYEE')) + ' and is_read = false'), 0, 'DB all read');
      const btn = emp.page.getByRole('button', { name: 'Mark all read' }).last();
      L.assertEq(await btn.isEnabled(), false, 'mark all disabled at 0 unread');
      t.evidence.push(await emp.shot('ctr-11-mark-all'));
    });

    await suite.t('NT-CTR-12', 'Selection mode: select rows and bulk mark read', async (t) => {
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title: tag + '-bulk-read-1' });
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title: tag + '-bulk-read-2' });
      await emp.page.reload({ waitUntil: 'domcontentloaded' });
      await U.waitCenterReady(emp.page);
      await emp.page.getByRole('button', { name: 'Select notifications' }).click();
      await emp.page.waitForTimeout(400);
      L.assertEq(await U.rowSelectCheckbox(emp.page, tag + '-bulk-read-1').count(), 1, 'checkboxes appear');
      await U.rowSelectCheckbox(emp.page, tag + '-bulk-read-1').check();
      await U.rowSelectCheckbox(emp.page, tag + '-bulk-read-2').check();
      L.assertIncludes(await L.mainText(emp.page), '2 selected', 'selected counter');
      await emp.page.getByRole('button', { name: /Mark read/, exact: false }).first().click();
      await L.waitFor(async () => L.dbCount('notifications', 'title like ' + L.q(tag + '-bulk-read-%') + ' and is_read = false') === 0, { timeout: 8000, label: 'bulk read db' });
      L.assertEq(L.dbCount('notifications', 'title like ' + L.q(tag + '-bulk-read-%') + ' and read_at is not null'), 2, 'read_at set by bulk');
      t.evidence.push(await emp.shot('ctr-12-bulk-read'));
    });

    await suite.t('NT-CTR-13', 'Bulk delete: cancel keeps selection, confirm deletes rows', async (t) => {
      await emp.page.getByRole('button', { name: 'Select notifications' }).click().catch(() => {});
      await emp.page.waitForTimeout(300);
      if (!(await U.rowSelectCheckbox(emp.page, tag + '-bulk-read-1').count())) {
        await emp.page.getByRole('button', { name: 'Select notifications' }).click();
        await emp.page.waitForTimeout(300);
      }
      await U.rowSelectCheckbox(emp.page, tag + '-bulk-read-1').check();
      await U.rowSelectCheckbox(emp.page, tag + '-bulk-read-2').check();
      await emp.page.getByRole('button', { name: /^Delete$/ }).last().click();
      const dlg = U.confirmDialog(emp.page);
      await dlg.waitFor({ state: 'visible', timeout: 6000 });
      L.assertIncludes(await dlg.innerText(), 'Delete selected notifications', 'bulk confirm title');
      await U.cancelConfirm(emp.page);
      L.assertEq(L.dbCount('notifications', 'title like ' + L.q(tag + '-bulk-read-%')), 2, 'rows kept after cancel');
      await emp.page.getByRole('button', { name: /^Delete$/ }).last().click();
      await U.confirm(emp.page, { confirmText: 'Delete' });
      await L.dbWait('select count(*) from notifications where title like ' + L.q(tag + '-bulk-read-%'), (v) => v === '0', { timeout: 9000, label: 'bulk deleted' });
      t.evidence.push(await emp.shot('ctr-13-bulk-delete'));
    });

    await suite.t('NT-CTR-14', 'Cursor pagination: Load more appends pages in order', async (t) => {
      await L.api('/api/notifications?scope=mine', { method: 'DELETE', as: 'EMPLOYEE2' });
      const prefix = F.title(TAG + '-page');
      for (let i = 0; i < 25; i++) {
        const r = await F.makeNotification({ to: 'EMPLOYEE2', type: 'SYSTEM', title: prefix + '-' + String(i).padStart(2, '0') });
        L.assertEq(r.status, 201, 'seed page row ' + i);
        await L.sleep(12);
      }
      await emp2.goto('#/dashboard', 800);
      await emp2.goto(U.ROUTE.center, 2400);
      await U.waitCenterReady(emp2.page);
      const page1 = await emp2.page.locator('#notif-tabpanel ul[role="list"] li').count();
      L.assertEq(page1, 20, 'first page has 20 rows; got ' + page1);
      L.assertEq(await emp2.page.getByRole('button', { name: 'Load more' }).count(), 1, 'Load more visible with more pages');
      await emp2.page.getByRole('button', { name: 'Load more' }).click();
      await L.waitFor(async () => (await emp2.page.locator('#notif-tabpanel ul[role="list"] li').count()) > 20, { timeout: 12000, label: 'second page appended' });
      const page2 = await emp2.page.locator('#notif-tabpanel ul[role="list"] li').count();
      L.assertEq(page2, 25, 'second page appended remaining 5 rows; got ' + page2);
      await L.waitFor(async () => (await emp2.page.getByRole('button', { name: 'Load more' }).count()) === 0, { timeout: 12000, label: 'terminal page' });
      const terminalText = await L.mainText(emp2.page);
      L.assert(/You're all caught up|reached the end of your inbox/i.test(terminalText), 'terminal state shown: ' + JSON.stringify(terminalText.slice(0, 120)));
      const titles = await emp2.page.locator('#notif-tabpanel li').evaluateAll((els) => els.map((e) => (e.innerText || '').split('\n')[0]));
      L.assertEq(titles[0], prefix + '-24', 'newest first');
      L.assertEq(titles[titles.length - 1], prefix + '-00', 'oldest last');
      t.evidence.push(await emp2.shot('ctr-14-load-more'));
    });

    await suite.t('NT-CTR-22', 'Burst rows created in one transaction paginate fully (same-millisecond cursor)', async (t) => {
      await L.api('/api/notifications?scope=mine', { method: 'DELETE', as: 'EMPLOYEE2' });
      U.insertNotifications('EMPLOYEE2', 45, { titlePrefix: TAG + '-burst' });
      await emp2.goto('#/dashboard', 800);
      await emp2.goto(U.ROUTE.center, 2400);
      await U.waitCenterReady(emp2.page);
      const page1 = await emp2.page.locator('#notif-tabpanel ul[role="list"] li').count();
      L.assertEq(page1, 20, 'first page 20 rows; got ' + page1);
      await emp2.page.getByRole('button', { name: 'Load more' }).click();
      await L.waitFor(async () => (await emp2.page.locator('#notif-tabpanel ul[role="list"] li').count()) > 20, { timeout: 12000, label: 'second page appended' });
      const page2 = await emp2.page.locator('#notif-tabpanel ul[role="list"] li').count();
      t.evidence.push(await emp2.shot('ctr-22-burst'));
      L.assertEq(page2, 40, 'burst rows: second page appended 20 more (got ' + page2 + ' of 45; same-millisecond rows dropped by cursor)');
      await emp2.page.getByRole('button', { name: 'Load more' }).click();
      await L.waitFor(async () => (await emp2.page.locator('#notif-tabpanel ul[role="list"] li').count()) >= 45, { timeout: 12000, label: 'final page appended' });
      L.assertEq(await emp2.page.locator('#notif-tabpanel ul[role="list"] li').count(), 45, 'all 45 burst rows reachable');
    });

    await suite.t('NT-CTR-15', 'Empty state for a user with no notifications', async (t) => {
      await L.api('/api/notifications?scope=mine', { method: 'DELETE', as: 'EMPLOYEE2' });
      await emp2.goto(U.ROUTE.center, 2200);
      await U.waitCenterReady(emp2.page);
      const main = await L.mainText(emp2.page);
      L.assertIncludes(main, 'No notifications yet', 'empty state copy');
      L.assert(!/mark all read/i.test(main) || (await emp2.page.getByRole('button', { name: 'Mark all read' }).last().isDisabled()), 'mark-all disabled/absent when empty');
      t.evidence.push(await emp2.shot('ctr-15-empty'));
    });

    await suite.t('NT-CTR-16', 'List error shows error + Retry; retry recovers', async (t) => {
      await emp2.page.route('**/api/notifications?**', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Simulated outage' }) }));
      await emp2.page.reload({ waitUntil: 'domcontentloaded' });
      await emp2.page.waitForTimeout(2200);
      const main = await L.mainText(emp2.page);
      L.assertIncludes(main, 'Could not load notifications', 'error state copy');
      const retry = emp2.page.getByRole('button', { name: /Retry/ }).first();
      L.assertEq(await retry.count(), 1, 'Retry action present');
      t.evidence.push(await emp2.shot('ctr-16-error'));
      await emp2.page.unroute('**/api/notifications?**');
      await retry.click();
      await emp2.page.waitForTimeout(1800);
      L.assert(!/Could not load notifications/.test(await L.mainText(emp2.page)), 'error cleared after retry');
    });

    await suite.t('NT-CTR-17', 'Loading skeleton is shown while the first page is in flight', async (t) => {
      await emp2.goto('#/dashboard', 1000);
      await emp2.page.route('**/api/notifications?**', async (route) => {
        await new Promise((r) => setTimeout(r, 1500));
        await route.continue().catch(() => {});
      });
      await emp2.page.evaluate((h) => { location.hash = h; }, U.ROUTE.center);
      await emp2.page.waitForTimeout(500);
      const skeletons = await emp2.page.locator('#notif-tabpanel ul[aria-hidden="true"] li').count();
      t.evidence.push(await emp2.shot('ctr-17-skeleton'));
      L.assert(skeletons >= 3, 'skeleton rows rendered (' + skeletons + ')');
      await emp2.page.unroute('**/api/notifications?**');
      await U.waitCenterReady(emp2.page).catch(() => {});
    });

    await suite.t('NT-CTR-18', 'Preferences button opens the preferences modal from the center', async (t) => {
      await emp.goto(U.ROUTE.center, 1800);
      await U.waitCenterReady(emp.page);
      await emp.page.getByRole('button', { name: /Preferences/ }).first().click();
      const dlg = U.dialog(emp.page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      L.assertIncludes(await dlg.innerText(), 'Notification Preferences', 'modal opened');
      await emp.page.keyboard.press('Escape');
      await emp.page.waitForTimeout(500);
      L.assertEq(await emp.page.getByRole('heading', { name: 'Notification Preferences' }).count(), 0, 'modal closed');
      t.evidence.push(await emp.shot('ctr-18-prefs'));
    });

    await suite.t('NT-CTR-19', 'Keyboard: rows are reachable and activatable with Enter', async (t) => {
      const unread = await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title: tag + '-kbd', message: 'keyboard row' });
      L.assertEq(unread.status, 201, 'fixture');
      await emp.page.reload({ waitUntil: 'domcontentloaded' });
      await U.waitCenterReady(emp.page);
      const btn = U.rowActivateButton(emp.page, tag + '-kbd');
      await btn.focus();
      const focusedLabel = await emp.page.evaluate(() => document.activeElement && document.activeElement.getAttribute('aria-label'));
      L.assertIncludes(String(focusedLabel), tag + '-kbd', 'row activation button focusable');
      await emp.page.keyboard.press('Enter');
      await L.waitFor(async () => L.dbVal('select is_read from notifications where id = ' + L.q(unread.body.data.id)) === 't', { timeout: 8000, label: 'kbd read' });
      t.evidence.push(await emp.shot('ctr-19-keyboard'));
    });

    await suite.t('NT-CTR-20', 'Deep links: direct #/notifications renders; browser Back returns to the previous page', async (t) => {
      await emp.page.goto(L.BASE + '/#/dashboard', { waitUntil: 'domcontentloaded' });
      await emp.page.waitForTimeout(1200);
      await emp.page.evaluate(() => { location.hash = '#/notifications'; });
      await U.waitCenterReady(emp.page);
      L.assertIncludes(await emp.page.evaluate(() => location.hash), 'notifications', 'deep link hash');
      L.assertEq(await emp.page.getByRole('heading', { name: 'Notifications', level: 1 }).count(), 1, 'center rendered from deep link');
      await emp.page.goBack({ waitUntil: 'domcontentloaded' });
      await emp.page.waitForTimeout(1800);
      const afterBack = await emp.page.evaluate(() => location.hash);
      L.assert(!afterBack.includes('notifications'), 'Back leaves the center (hash=' + afterBack + ')');
      t.evidence.push(await emp.shot('ctr-20-deeplink'));
    });

    await suite.t('NT-CTR-23', 'Document title carries the unread prefix and clears when read', async (t) => {
      await L.api('/api/notifications?scope=mine', { method: 'DELETE', as: 'EMPLOYEE' });
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title: tag + '-title-prefix-1' });
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title: tag + '-title-prefix-2' });
      await emp.goto('#/dashboard', 2400);
      await L.waitFor(async () => /^\(2\) /.test(await emp.page.title()), { timeout: 12000, label: 'title prefix (2)' }).catch(() => {});
      const withPrefix = await emp.page.title();
      t.note = withPrefix;
      L.assertMatch(withPrefix, /^\(2\) .+/, 'document title starts with "(2) ": ' + JSON.stringify(withPrefix));
      await L.api('/api/notifications/read-all', { method: 'POST', as: 'EMPLOYEE' });
      await L.waitFor(async () => !/^\(\d+\) /.test(await emp.page.title()), { timeout: 12000, label: 'title prefix cleared' }).catch(() => {});
      const cleared = await emp.page.title();
      L.assert(!/^\(\d+\) /.test(cleared), 'title prefix cleared after read-all: ' + JSON.stringify(cleared));
      t.evidence.push(await emp.shot('ctr-23-doc-title'));
    });

    await suite.t('NT-CTR-21', 'Center page has no console/page/HTTP errors', async (t) => {
      for (const k of ['console', 'pageerrors', 'requestfailed', 'httpErrors']) emp.bucket[k].length = 0;
      await emp.goto(U.ROUTE.center, 1500);
      await U.waitCenterReady(emp.page);
      await emp.page.getByLabel('Search notifications').fill('e2e');
      await emp.page.waitForTimeout(900);
      await emp.page.getByLabel('Clear notification search').click().catch(() => {});
      await emp.page.waitForTimeout(600);
      L.assertClean(emp.bucket, { allow: [/favicon/i, /Download the React DevTools/i, /net::ERR_ABORTED/i], label: 'center bucket' });
    });
  } finally {
    await emp.close(); await emp2.close();
  }
}

module.exports = { id: ID, title: TITLE, run, TAG };
if (require.main === module) L.runSpecStandalone(module.exports);
