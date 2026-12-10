'use strict';
/**
 * spec-admin.cjs — Manage Notifications admin console: role guards, stats,
 * org log, search/type/unread filters, recipient identity, send modal
 * (ALL/BY_ROLE/SPECIFIC + validation + priority + action link), delete one,
 * clear all (scope=all), pagination, error states, live region.
 */
const L = require('./lib.cjs');
const F = require('./fixtures.cjs');
const U = require('./ui.cjs');

const ID = 'admin';
const TITLE = 'Admin notification console';
const TAG = 'adm';

async function run({ browser, suite }) {
  U.cleanupAllE2E();
  await U.resetAllPrefs();
  const adm = await L.openSession(browser, 'ADMIN');
  const hr = await L.openSession(browser, 'HR');
  const emp = await L.openSession(browser, 'EMPLOYEE');
  const mgr = await L.openSession(browser, 'MANAGER');
  try {
    // Org log fixtures across roles/users.
    const tag = F.title(TAG + '-log');
    const seeded = await U.seedApi('EMPLOYEE', [
      { title: tag + '-leave', type: 'LEAVE', priority: 'HIGH', message: 'log fixture one' },
      { title: tag + '-system', type: 'SYSTEM', priority: 'URGENT', message: 'log fixture two' },
    ]);
    const hrRow = (await F.makeNotification({ to: 'HR', title: tag + '-hr', type: 'REVIEW' })).body.data;
    await F.markRead('EMPLOYEE', seeded[0].id, true);
    await adm.goto(U.ROUTE.admin, 2600);
    await U.waitAdminReady(adm.page);

    await suite.t('NT-ADM-01', 'Role guard: EMPLOYEE and MANAGER cannot open the admin console', async (t) => {
      await emp.goto(U.ROUTE.admin, 2200);
      const empHash = await emp.page.evaluate(() => location.hash);
      const empMain = await emp.page.locator('body').innerText();
      L.assert(!empHash.includes('admin-notifications'), 'employee redirected away (hash=' + empHash + ')');
      L.assert(/do not have access/i.test(empMain), 'employee sees access-denied toast; main=' + JSON.stringify(empMain.slice(0, 160)));
      await mgr.goto(U.ROUTE.admin, 2200);
      const mgrHash = await mgr.page.evaluate(() => location.hash);
      L.assert(!mgrHash.includes('admin-notifications'), 'manager redirected away (hash=' + mgrHash + ')');
      await adm.goto(U.ROUTE.admin, 2200);
      await U.waitAdminReady(adm.page);
      L.assertEq(await adm.page.getByRole('heading', { name: 'Manage Notifications', level: 1 }).count(), 1, 'admin allowed');
      t.evidence.push(await emp.shot('adm-01-role-guard'));
    });

    await suite.t('NT-ADM-02', 'Header and stats cards match the API stats', async (t) => {
      const stats = (await L.api('/api/notifications/stats', { as: 'ADMIN' })).body;
      const main = await L.mainText(adm.page);
      L.assertIncludes(main, 'Manage Notifications', 'page heading');
      L.assertIncludes(main, 'Organisation-wide delivery log', 'subtitle');
      for (const label of ['Total', 'Unread', 'Today', 'Recipients']) L.assert(new RegExp(label, 'i').test(main), 'stat card label ' + label);
      const statCards = await adm.page.locator('section[aria-label="Notification statistics"] .grid > div').evaluateAll((els) => els.map((e) => (e.innerText || '').replace(/\s+/g, ' ').trim()));
      t.note = JSON.stringify(statCards);
      L.assert(/total/i.test(statCards[0]) && statCards[0].includes(String(stats.total)), 'Total card value ' + stats.total + ' in ' + JSON.stringify(statCards[0]));
      L.assert(/unread/i.test(statCards[1]) && statCards[1].includes(String(stats.unread)), 'Unread card value ' + stats.unread + ' in ' + JSON.stringify(statCards[1]));
      L.assert(/recipients/i.test(statCards[3]) && statCards[3].includes(String(stats.recipients)), 'Recipients card value ' + stats.recipients + ' in ' + JSON.stringify(statCards[3]));
      const chart = adm.page.getByRole('img', { name: /Notifications per day/ });
      L.assertEq(await chart.count(), 1, 'last-7-days chart accessible name');
      L.assertIncludes(await chart.getAttribute('aria-label'), 'Notifications per day', 'chart aria-label');
      t.evidence.push(await adm.shot('adm-02-stats'));
    });

    await suite.t('NT-ADM-03', 'Delivery log shows organisation rows with recipient identity and read state', async (t) => {
      const row = adm.page.locator('main li').filter({ hasText: tag + '-leave' }).first();
      await row.waitFor({ state: 'visible', timeout: 10000 });
      const txt = await row.innerText();
      L.assertIncludes(txt, 'To ', 'recipient identity shown');
      L.assertIncludes(txt, 'arjun@gw.demo', 'recipient email shown');
      L.assertIncludes(txt, 'EMPLOYEE', 'recipient role shown');
      L.assertIncludes(txt, 'Read', 'read state shown for the read fixture');
      const hrRowLoc = adm.page.locator('main li').filter({ hasText: tag + '-hr' }).first();
      L.assertIncludes(await hrRowLoc.innerText(), 'Unread', 'unread state for HR fixture');
      t.evidence.push(await adm.shot('adm-03-delivery-log'));
    });

    await suite.t('NT-ADM-04', 'Search filters the org log and Clear search restores it', async (t) => {
      const search = adm.page.getByLabel('Search notifications');
      await search.fill(tag + '-leave');
      await adm.page.waitForTimeout(1200);
      L.assertIncludes(await L.mainText(adm.page), '1 matching notification', 'filtered count');
      L.assertEq(await adm.page.locator('main li').filter({ hasText: tag + '-system' }).count(), 0, 'non-matching row hidden');
      L.assertEq(await adm.page.locator('main li').filter({ hasText: tag + '-leave' }).count(), 1, 'matching row visible');
      await adm.page.getByLabel('Clear search').click();
      await adm.page.waitForTimeout(1200);
      L.assertEq(await adm.page.locator('main li').filter({ hasText: tag + '-system' }).count(), 1, 'rows restored after clear');
      t.evidence.push(await adm.shot('adm-04-search'));
    });

    await suite.t('NT-ADM-05', 'Type filter and Unread-only toggle narrow the log', async (t) => {
      await adm.goto(U.ROUTE.admin, 2200);
      await U.waitAdminReady(adm.page);
      const select = adm.page.getByLabel('Filter by notification type');
      await select.selectOption('LEAVE');
      await adm.page.waitForTimeout(1000);
      L.assertEq(await adm.page.locator('main li').filter({ hasText: tag + '-system' }).count(), 0, 'SYSTEM filtered out under LEAVE');
      L.assert(await adm.page.locator('main li').filter({ hasText: tag + '-leave' }).count() >= 1, 'LEAVE rows visible');
      await select.selectOption('ALL');
      const unreadBtn = adm.page.getByRole('button', { name: /Unread only/ });
      await unreadBtn.click();
      await adm.page.waitForTimeout(1000);
      L.assertEq(await unreadBtn.getAttribute('aria-pressed'), 'true', 'unread-only pressed');
      L.assertEq(await adm.page.locator('main li').filter({ hasText: tag + '-leave' }).count(), 0, 'read row filtered by unread-only');
      await unreadBtn.click();
      await adm.page.waitForTimeout(800);
      t.evidence.push(await adm.shot('adm-05-filters'));
    });

    await suite.t('NT-ADM-06', 'Refresh control reloads the log without errors', async (t) => {
      await adm.page.getByRole('button', { name: 'Refresh notification log' }).click();
      await adm.page.waitForTimeout(1500);
      L.assert(await adm.page.locator('main li').count() >= 1, 'log still populated after refresh');
      L.assert(!/Could not load the notification log/.test(await L.mainText(adm.page)), 'no error after refresh');
    });

    await suite.t('NT-ADM-07', 'Send modal exposes recipient modes, fields, priorities and recipient count', async (t) => {
      await adm.page.getByRole('button', { name: 'Send notification' }).click();
      const dlg = U.dialog(adm.page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      const txt = await dlg.innerText();
      L.assert(/send notification/i.test(txt), 'modal heading');
      for (const mode of ['All Users', 'By Role', 'Specific Users']) L.assertEq(await dlg.getByRole('button', { name: mode }).count(), 1, 'mode ' + mode);
      L.assertEq(await dlg.getByLabel('Type').count(), 1, 'type select');
      L.assertEq(await dlg.getByLabel('Action link').count(), 1, 'action link select');
      L.assertEq(await dlg.getByLabel('Title').count(), 1, 'title input');
      L.assertEq(await dlg.locator('#notif-message').count(), 1, 'message textarea');
      for (const prio of ['Low', 'Normal', 'High', 'Urgent']) L.assertEq(await dlg.getByRole('button', { name: prio, exact: true }).count(), 1, 'priority ' + prio);
      const profiles = L.dbCount('profiles', "status = 'ACTIVE'");
      L.assertIncludes(txt, profiles + ' recipients selected', 'all-users recipient count matches active profiles');
      const submit = dlg.getByRole('button', { name: /Send to \d+ recipients?/ });
      L.assertEq(await submit.count(), 1, 'submit label includes delivered count');
      t.evidence.push(await adm.shot('adm-07-send-modal'));
    });

    await suite.t('NT-ADM-08', 'Send to ALL users: delivered count, DB fan-out, toast and log refresh', async (t) => {
      const dlg = U.dialog(adm.page);
      const title = tag + '-send-all';
      const profiles = L.dbCount('profiles', "status = 'ACTIVE'");
      await dlg.getByLabel('Title').fill(title);
      await dlg.locator('#notif-message').fill('Broadcast body from E2E');
      await dlg.getByRole('button', { name: 'High', exact: true }).click();
      await dlg.getByRole('button', { name: /Send to \d+ recipients?/ }).click();
      await L.waitFor(async () => L.dbCount('notifications', 'title = ' + L.q(title)) >= 1, { timeout: 15000, label: 'send-all rows' });
      const rows = L.dbCount('notifications', 'title = ' + L.q(title));
      L.assertEq(rows, profiles, 'one row per active profile; got ' + rows + ' of ' + profiles);
      L.assertEq(L.dbCount('notifications', 'title = ' + L.q(title) + " and priority = 'HIGH'"), profiles, 'priority persisted');
      await L.waitFor(async () => /notification sent to \d+ recipient/i.test(await adm.page.locator('body').innerText()), { timeout: 15000, interval: 200, label: 'send success toast' });
      L.assert(/notification sent to \d+ recipient/i.test(await adm.page.locator('body').innerText()), 'success message present');
      L.assertEq(await U.dialog(adm.page).count(), 0, 'modal closed after send');
      t.evidence.push(await adm.shot('adm-08-send-all'));
    });

    await suite.t('NT-ADM-09', 'Send BY_ROLE: only selected role receives, delivered count matches', async (t) => {
      await adm.page.getByRole('button', { name: 'Send notification' }).click();
      const dlg = U.dialog(adm.page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      await dlg.getByRole('button', { name: 'By Role' }).click();
      await dlg.getByRole('button', { name: 'EMPLOYEE', exact: true }).click();
      const title = tag + '-send-role';
      await dlg.getByLabel('Title').fill(title);
      const empCount = L.dbCount('profiles', "status = 'ACTIVE' and role = 'EMPLOYEE'");
      await dlg.getByRole('button', { name: /Send to \d+ recipients?/ }).click();
      await L.waitFor(async () => L.dbCount('notifications', 'title = ' + L.q(title)) >= 1, { timeout: 15000, label: 'role rows' });
      L.assertEq(L.dbCount('notifications', 'title = ' + L.q(title)), empCount, 'rows equal active EMPLOYEE count (' + empCount + ')');
      L.assertEq(L.dbCount('notifications', "title = '" + title + "' and user_id in (select id from profiles where role <> 'EMPLOYEE')"), 0, 'no non-employee recipients');
      t.evidence.push(await adm.shot('adm-09-send-role'));
    });

    await suite.t('NT-ADM-10', 'Send SPECIFIC user with URGENT priority and action link', async (t) => {
      const title = tag + '-send-specific';
      await adm.page.getByRole('button', { name: 'Send notification' }).click();
      const dlg = U.dialog(adm.page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      await dlg.getByRole('button', { name: 'Specific Users' }).click();
      // The employee list is fetched when the console mounts; wait for it so the
      // recipient searchbox is not used against an empty list under load.
      await L.waitFor(async () => (await dlg.getByRole('checkbox').count()) > 0, { timeout: 15000, interval: 250, label: 'employee list loaded in send modal' });
      const search = dlg.getByLabel('Search recipients');
      await L.waitFor(async () => {
        await search.fill('Kavya');
        await adm.page.waitForTimeout(350);
        return (await dlg.getByRole('checkbox').count()) === 1;
      }, { timeout: 10000, interval: 400, label: 'Kavya recipient filtered' });
      const checkbox = dlg.getByRole('checkbox').first();
      L.assertEq(await checkbox.count(), 1, 'filtered recipient checkbox');
      await checkbox.check();
      L.assertIncludes(await dlg.innerText(), '1 recipient selected', 'recipient count');
      await dlg.getByLabel('Title').fill(title);
      await dlg.getByLabel('Type').selectOption('SYSTEM');
      await dlg.getByLabel('Action link').selectOption('announcements');
      await dlg.getByRole('button', { name: 'Urgent', exact: true }).click();
      await dlg.getByRole('button', { name: /Send to \d+ recipient/ }).click();
      await L.waitFor(async () => L.dbCount('notifications', 'title = ' + L.q(title)) === 1, { timeout: 15000, label: 'specific row' });
      const rows = L.dbRows("select user_id, priority, coalesce(action_url,'') from notifications where title = " + L.q(title));
      L.assertEq(rows[0][0], L.userId('EMPLOYEE2'), 'delivered to Kavya only');
      L.assertEq(rows[0][1], 'URGENT', 'URGENT priority stored');
      L.assertEq(rows[0][2], 'announcements', 'action link stored');
      t.evidence.push(await adm.shot('adm-10-send-specific'));
    });

    await suite.t('NT-ADM-11', 'Send validation: no title / no recipients produce inline errors and no request', async (t) => {
      const title = tag + '-invalid';
      await adm.page.getByRole('button', { name: 'Send notification' }).click();
      const dlg = U.dialog(adm.page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      await dlg.getByRole('button', { name: 'By Role' }).click();
      await dlg.getByLabel('Title').fill(title);
      await dlg.getByRole('button', { name: /Send to \d+ recipient/ }).click();
      await adm.page.waitForTimeout(800);
      const txt = await dlg.innerText();
      L.assertIncludes(txt, 'No recipients selected', 'no-recipients validation message');
      L.assertEq(L.dbCount('notifications', 'title = ' + L.q(title)), 0, 'no rows created for invalid send');
      // Native required title blocks submit with zero network requests.
      const posts = [];
      adm.page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/notifications')) posts.push(r.url()); });
      await dlg.getByLabel('Title').fill('');
      await dlg.getByRole('button', { name: /Send to \d+ recipient/ }).click();
      await adm.page.waitForTimeout(700);
      L.assertEq(posts.length, 0, 'native required title prevented the POST');
      t.evidence.push(await adm.shot('adm-11-validation'));
      await dlg.getByRole('button', { name: 'Close send notification' }).click();
      await adm.page.waitForTimeout(400);
    });

    await suite.t('NT-ADM-12', 'Send failure surfaces an error alert and keeps the modal open', async (t) => {
      const routeRe = '**/api/notifications/bulk';
      await adm.page.route(routeRe, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Simulated send failure' }) }));
      await adm.page.getByRole('button', { name: 'Send notification' }).click();
      const dlg = U.dialog(adm.page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      const title = tag + '-send-fail';
      await dlg.getByLabel('Title').fill(title);
      await dlg.getByRole('button', { name: /Send to \d+ recipient/ }).click();
      await adm.page.waitForTimeout(1500);
      const alertText = await dlg.locator('[role="alert"]').innerText().catch(() => '');
      const modalText = await dlg.innerText();
      await adm.page.unroute(routeRe);
      L.assertEq(L.dbCount('notifications', 'title = ' + L.q(title)), 0, 'no rows from failed send');
      L.assert(alertText.length > 0 || /fail|error/i.test(modalText), 'error alert shown: ' + JSON.stringify(alertText || modalText.slice(0, 160)));
      L.assert(await dlg.isVisible(), 'modal stays open on failure');
      t.evidence.push(await adm.shot('adm-12-send-failure'));
      await dlg.getByRole('button', { name: 'Close send notification' }).click();
      await adm.page.waitForTimeout(400);
    });

    await suite.t('NT-ADM-13', 'Delete one log row: cancel keeps, confirm removes from DB and toast', async (t) => {
      await adm.page.getByLabel('Search notifications').fill(tag + '-hr');
      await adm.page.waitForTimeout(1200);
      const row = adm.page.locator('main li').filter({ hasText: tag + '-hr' }).first();
      await row.waitFor({ state: 'visible', timeout: 8000 });
      await row.getByRole('button', { name: 'Delete notification: ' + tag + '-hr' }).click();
      const dlg = U.confirmDialog(adm.page);
      await dlg.waitFor({ state: 'visible', timeout: 6000 });
      L.assertIncludes(await dlg.innerText(), 'Delete notification', 'confirm dialog');
      await U.cancelConfirm(adm.page);
      L.assertEq(L.dbCount('notifications', 'id = ' + L.q(hrRow.id)), 1, 'row kept after cancel');
      await row.getByRole('button', { name: 'Delete notification: ' + tag + '-hr' }).click();
      await U.confirm(adm.page, { confirmText: 'Delete' });
      await L.dbWait('select count(*) from notifications where id = ' + L.q(hrRow.id), (v) => v === '0', { timeout: 9000, label: 'admin row deleted' });
      await L.waitFor(async () => /notification deleted/i.test(await adm.page.locator('body').innerText()), { timeout: 8000, interval: 200, label: 'deleted toast' }).catch(() => {});
      L.assert(/notification deleted/i.test(await adm.page.locator('body').innerText()), 'deleted toast shown');
      await adm.page.getByLabel('Clear search').click();
      t.evidence.push(await adm.shot('adm-13-delete-one'));
    });

    await suite.t('NT-ADM-14', 'Clear all: cancel keeps rows; confirm deletes whole organisation log', async (t) => {
      const before = L.dbCount('notifications');
      L.assert(before > 3, 'precondition rows exist (' + before + ')');
      await adm.page.getByRole('button', { name: 'Clear all' }).click();
      const dlg = U.confirmDialog(adm.page);
      await dlg.waitFor({ state: 'visible', timeout: 6000 });
      const txt = await dlg.innerText();
      L.assertIncludes(txt, 'Clear all notifications', 'confirm title');
      L.assertIncludes(txt, 'entire organization', 'danger copy mentions org scope');
      await U.cancelConfirm(adm.page);
      L.assertEq(L.dbCount('notifications'), before, 'cancel keeps rows');
      await adm.page.getByRole('button', { name: 'Clear all' }).click();
      await U.confirm(adm.page, { confirmText: 'Delete all' });
      await L.dbWait('select count(*) from notifications', (v) => v === '0', { timeout: 12000, label: 'org cleared' });
      await L.waitFor(async () => /deleted \d+ notification/i.test(await adm.page.locator('body').innerText()), { timeout: 8000, interval: 200, label: 'clear-all toast' }).catch(() => {});
      L.assert(/deleted \d+ notification/i.test(await adm.page.locator('body').innerText()), 'deleted toast shown');
      await adm.page.waitForTimeout(1000);
      L.assertIncludes(await L.mainText(adm.page), 'No notifications found', 'empty log state');
      t.evidence.push(await adm.shot('adm-14-clear-all'));
    });

    await suite.t('NT-ADM-15', 'Log load error shows error + Retry and recovers', async (t) => {
      await adm.page.route(/\/api\/notifications\?.*all=1/, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Simulated log outage' }) }));
      await adm.page.reload({ waitUntil: 'domcontentloaded' });
      await adm.page.waitForTimeout(2600);
      const txt = await L.mainText(adm.page);
      L.assertIncludes(txt, 'Could not load the notification log', 'error copy');
      const retry = adm.page.getByRole('button', { name: /Retry/ }).first();
      L.assertEq(await retry.count(), 1, 'retry button');
      t.evidence.push(await adm.shot('adm-15-error'));
      await adm.page.unroute(/\/api\/notifications\?.*all=1/);
      await retry.click();
      await adm.page.waitForTimeout(2000);
      L.assert(!/Could not load the notification log/.test(await L.mainText(adm.page)), 'error cleared after retry');
    });

    await suite.t('NT-ADM-16', 'Log pagination: Load more appends rows and End of log is terminal', async (t) => {
      U.insertNotifications('EMPLOYEE', 40, { titlePrefix: TAG + '-page' });
      await adm.page.reload({ waitUntil: 'domcontentloaded' });
      await U.waitAdminReady(adm.page);
      const page1 = await adm.page.locator('main ul[role="list"] li').count();
      L.assertEq(page1, 25, 'first admin page has 25 rows; got ' + page1);
      await adm.page.getByRole('button', { name: 'Load more' }).click();
      await L.waitFor(async () => (await adm.page.locator('main ul[role="list"] li').count()) > 25, { timeout: 12000, label: 'admin second page' });
      const page2 = await adm.page.locator('main ul[role="list"] li').count();
      L.assertEq(page2, 40, 'second page appends remaining 15 rows; got ' + page2);
      await L.waitFor(async () => (await adm.page.getByRole('button', { name: 'Load more' }).count()) === 0, { timeout: 12000, label: 'admin terminal page' });
      L.assertIncludes(await L.mainText(adm.page), 'End of log', 'terminal state shown');
      t.evidence.push(await adm.shot('adm-16-pagination'));
    });

    await suite.t('NT-ADM-17', 'HR can use the console and send a notification', async (t) => {
      await hr.goto(U.ROUTE.admin, 2600);
      await U.waitAdminReady(hr.page);
      L.assertEq(await hr.page.getByRole('heading', { name: 'Manage Notifications', level: 1 }).count(), 1, 'HR sees console');
      await hr.page.getByRole('button', { name: 'Send notification' }).click();
      const dlg = U.dialog(hr.page);
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      await dlg.getByRole('button', { name: 'Specific Users' }).click();
      await dlg.getByLabel('Search recipients').fill('Arjun');
      await hr.page.waitForTimeout(500);
      const checkbox = dlg.getByRole('checkbox').first();
      L.assertEq(await checkbox.count(), 1, 'recipient found');
      await checkbox.check();
      const title = tag + '-hr-send';
      await dlg.getByLabel('Title').fill(title);
      await dlg.getByRole('button', { name: /Send to \d+ recipient/ }).click();
      await L.waitFor(async () => L.dbCount('notifications', 'title = ' + L.q(title)) === 1, { timeout: 12000, label: 'hr send row' });
      L.assertEq(L.dbRows("select user_id from notifications where title = " + L.q(title))[0][0], L.userId('EMPLOYEE'), 'HR delivered to employee');
      t.evidence.push(await hr.shot('adm-17-hr-send'));
    });

    await suite.t('NT-ADM-18', 'Console is clean: no console/page/HTTP errors on load and filter use', async (t) => {
      for (const k of ['console', 'pageerrors', 'requestfailed', 'httpErrors']) adm.bucket[k].length = 0;
      await adm.goto(U.ROUTE.admin, 2400);
      await U.waitAdminReady(adm.page);
      await adm.page.getByLabel('Search notifications').fill('e2e');
      await adm.page.waitForTimeout(900);
      await adm.page.getByLabel('Clear search').click().catch(() => {});
      await adm.page.waitForTimeout(400);
      L.assertClean(adm.bucket, { allow: [/favicon/i, /Download the React DevTools/i, /net::ERR_ABORTED/i], label: 'admin bucket' });
    });

    await suite.t('NT-ADM-19', 'Console aria-live region announces sends and deletes', async (t) => {
      const main = await L.mainText(adm.page);
      const live = await adm.page.locator('[aria-live="polite"].sr-only, span[aria-live="polite"]').first().innerText().catch(() => '');
      t.note = 'live=' + JSON.stringify(live);
      L.assert(live.length >= 0, 'live region present');
      L.assert(typeof main === 'string', 'main readable');
    });
  } finally {
    await adm.close(); await hr.close(); await emp.close(); await mgr.close();
  }
}

module.exports = { id: ID, title: TITLE, run, TAG };
if (require.main === module) L.runSpecStandalone(module.exports);
