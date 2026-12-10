'use strict';
/**
 * spec-realtime.cjs — live delivery over SSE in the browser: toasts (visible /
 * hidden tab / muted / quiet hours / URGENT / pause / dismiss / view / max 3),
 * cross-tab badge + read sync, multi-user isolation, reconnect resync.
 */
const L = require('./lib.cjs');
const F = require('./fixtures.cjs');
const U = require('./ui.cjs');

const ID = 'realtime';
const TITLE = 'Live delivery & realtime UI';
const TAG = 'rt';

function tt(tag) { return F.title(TAG + '-' + tag); }

async function run({ browser, suite }) {
  U.cleanupAllE2E();
  await U.resetAllPrefs();
  const adm = await L.openSession(browser, 'ADMIN');
  const emp = await L.openSession(browser, 'EMPLOYEE');
  let emp2 = await L.openSession(browser, 'EMPLOYEE2');
  try {
    await emp.goto('#/dashboard', 1200);

    await suite.t('NT-RT-01', 'Live notification reaches an open tab: toast, badge and bell list without reload', async (t) => {
      const title = tt('live-basic');
      const before = await U.apiUnread('EMPLOYEE');
      const res = await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', priority: 'NORMAL', title, message: 'live arrival' });
      L.assertEq(res.status, 201, 'send');
      await U.waitToast(emp.page, title, { timeout: 12000 });
      await U.waitBellUnread(emp.page, before + 1, { label: 'badge after live delivery' });
      await U.openBell(emp.page);
      L.assert((await U.panelTitles(emp.page)).some((x) => x && x.includes(title)), 'bell list contains live notification');
      await U.closeBell(emp.page);
      t.evidence.push(await emp.shot('rt-01-live-toast'));
    });

    await suite.t('NT-RT-02', 'Toast exposes title, message, type, View and Dismiss actions in a live region', async (t) => {
      const title = tt('toast-content');
      await F.makeNotification({ to: 'EMPLOYEE', type: 'LEAVE', priority: 'NORMAL', title, message: 'toast body text', action_url: 'leave' });
      await U.waitToast(emp.page, title, { timeout: 12000 });
      const region = U.toastRegion(emp.page);
      L.assertEq(await region.getAttribute('aria-live'), 'polite', 'toast region aria-live polite');
      const toast = region.locator('[role="status"]').filter({ hasText: title }).first();
      const txt = await toast.innerText();
      L.assertIncludes(txt, 'toast body text', 'message rendered');
      L.assertIncludes(txt, 'Leave', 'type label rendered');
      L.assertEq(await toast.getByRole('button', { name: 'View notification: ' + title }).count(), 1, 'View action');
      L.assertEq(await toast.getByRole('button', { name: 'Dismiss notification: ' + title }).count(), 1, 'Dismiss action');
      t.evidence.push(await emp.shot('rt-02-toast-content'));
    });

    await suite.t('NT-RT-03', 'Toast auto-dismisses after its timeout', async (t) => {
      const title = tt('toast-timeout');
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title });
      await U.waitToast(emp.page, title, { timeout: 12000 });
      await L.waitFor(async () => {
        const all = await U.toasts(emp.page).allInnerTexts();
        return !all.some((x) => x.includes(title));
      }, { timeout: 15000, interval: 300, label: 'toast auto-dismiss' });
      t.evidence.push(await emp.shot('rt-03-toast-dismissed'));
    });

    await suite.t('NT-RT-04', 'Toast View action deep-links and marks the notification read', async (t) => {
      const title = tt('toast-view');
      const created = await F.makeNotification({ to: 'EMPLOYEE', type: 'ANNOUNCEMENT', title, action_url: 'announcements' });
      L.assertEq(created.status, 201, 'send');
      await U.waitToast(emp.page, title, { timeout: 12000 });
      await U.toastRegion(emp.page).getByRole('button', { name: 'View notification: ' + title }).click();
      await L.waitFor(async () => L.dbVal('select is_read from notifications where id = ' + L.q(created.body.data.id)) === 't', { timeout: 9000, label: 'view marked read' });
      L.assertIncludes(await emp.page.evaluate(() => location.hash), 'announcements', 'deep link followed');
      L.assert(!(await U.toastRegion(emp.page).allInnerTexts()).some((x) => x.includes(title)), 'toast dismissed after view');
      t.evidence.push(await emp.shot('rt-04-toast-view'));
    });

    await suite.t('NT-RT-05', 'Toast Dismiss action removes it without navigating', async (t) => {
      const title = tt('toast-dismiss');
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title, action_url: 'dashboard' });
      await U.waitToast(emp.page, title, { timeout: 12000 });
      const hashBefore = await emp.page.evaluate(() => location.hash);
      await U.toastRegion(emp.page).getByRole('button', { name: 'Dismiss notification: ' + title }).click();
      await emp.page.waitForTimeout(500);
      L.assert(!(await U.toastRegion(emp.page).allInnerTexts()).some((x) => x.includes(title)), 'toast removed');
      L.assertEq(await emp.page.evaluate(() => location.hash), hashBefore, 'no navigation on dismiss');
    });

    await suite.t('NT-RT-06', 'At most three toasts stack for a burst of arrivals', async (t) => {
      const burst = tt('toast-max');
      for (let i = 0; i < 5; i++) {
        await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title: burst + '-' + i });
        await L.sleep(60);
      }
      await L.waitFor(async () => (await U.toasts(emp.page).count()) > 0, { timeout: 12000, label: 'burst toasts' });
      await emp.page.waitForTimeout(1200);
      const count = await U.toasts(emp.page).count();
      L.assert(count <= 3, 'toasts capped at 3; got ' + count);
      t.evidence.push(await emp.shot('rt-06-toast-max'));
    });

    await suite.t('NT-RT-07', 'Muted type does not toast or appear in the inbox, but the row exists', async (t) => {
      await F.putPrefs('EMPLOYEE', { mutedTypes: ['REVIEW'], quietHours: null, toasts: true });
      await emp.page.waitForTimeout(400);
      const title = tt('muted-live');
      const res = await F.makeNotification({ to: 'EMPLOYEE', type: 'REVIEW', title });
      L.assertEq(res.status, 201, 'send');
      await U.expectNoToast(emp.page, title, { hold: 3000 });
      const list = await L.api('/api/notifications?q=' + encodeURIComponent(title), { as: 'EMPLOYEE' });
      L.assertEq(list.body.data.length, 0, 'muted row hidden from inbox');
      L.assertEq(L.dbCount('notifications', 'id = ' + L.q(res.body.data.id)), 1, 'row still stored');
      await F.putPrefs('EMPLOYEE', { mutedTypes: [], quietHours: null, toasts: true });
      t.evidence.push(await emp.shot('rt-07-muted-live'));
    });

    await suite.t('NT-RT-08', 'Toasts disabled in preferences: badge updates but no toast', async (t) => {
      await F.putPrefs('EMPLOYEE', { mutedTypes: [], quietHours: null, toasts: false });
      await emp.page.waitForTimeout(400);
      const title = tt('toasts-off');
      const before = await U.apiUnread('EMPLOYEE');
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title });
      await U.waitBellUnread(emp.page, before + 1, { label: 'badge while toasts off' });
      await U.expectNoToast(emp.page, title, { hold: 2500 });
      await F.putPrefs('EMPLOYEE', { mutedTypes: [], quietHours: null, toasts: true });
      t.evidence.push(await emp.shot('rt-08-toasts-off'));
    });

    await suite.t('NT-RT-09', 'Quiet hours silence NORMAL toasts but URGENT still shows', async (t) => {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const start = new Date(now.getTime() - 120000);
      const end = new Date(now.getTime() + 180000);
      const window = { start: pad(start.getHours()) + ':' + pad(start.getMinutes()), end: pad(end.getHours()) + ':' + pad(end.getMinutes()) };
      await F.putPrefs('EMPLOYEE', { mutedTypes: [], quietHours: window, toasts: true });
      await emp.page.waitForTimeout(500);
      const normalTitle = tt('quiet-normal');
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', priority: 'NORMAL', title: normalTitle });
      await U.expectNoToast(emp.page, normalTitle, { hold: 2500 });
      const urgentTitle = tt('quiet-urgent');
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', priority: 'URGENT', title: urgentTitle });
      await U.waitToast(emp.page, urgentTitle, { timeout: 12000 });
      await F.putPrefs('EMPLOYEE', { mutedTypes: [], quietHours: null, toasts: true });
      t.evidence.push(await emp.shot('rt-09-quiet-hours'));
    });

    await suite.t('NT-RT-10', 'A hidden document suppresses arrival toasts (runs in its own context)', async (t) => {
      const hiddenCtx = await L.newContext(browser);
      await hiddenCtx.addInitScript(() => {
        Object.defineProperty(document, 'hidden', { get: () => true, configurable: true });
        Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
      });
      const hiddenPage = await hiddenCtx.newPage();
      const hiddenBucket = L.newBucket();
      L.attachCapture(hiddenPage, hiddenBucket);
      await L.login(hiddenPage, 'EMPLOYEE');
      await hiddenPage.waitForTimeout(2500);
      const hidden = await hiddenPage.evaluate(() => document.hidden);
      t.note = 'document.hidden=' + hidden;
      L.assertEq(hidden, true, 'page reports hidden');
      const title = tt('hidden-tab');
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title });
      await hiddenPage.waitForTimeout(3200);
      const toastsWhileHidden = await U.toasts(hiddenPage).allInnerTexts().catch(() => []);
      L.assert(!toastsWhileHidden.some((x) => x.includes(title)), 'no toast while document hidden; toasts=' + JSON.stringify(toastsWhileHidden.map((x) => x.slice(0, 60))));
      const list = await L.api('/api/notifications?q=' + encodeURIComponent(title), { as: 'EMPLOYEE' });
      L.assertEq(list.body.data.length, 1, 'arrival still stored server-side and fetchable later');
      await hiddenCtx.close();
      t.evidence.push(await emp.shot('rt-10-hidden-tab'));
    });

    await suite.t('NT-RT-11', 'Cross-tab read propagation updates the badge without reload', async (t) => {
      await L.api('/api/notifications/read-all', { method: 'POST', as: 'EMPLOYEE2' });
      await F.makeNotification({ to: 'EMPLOYEE2', type: 'SYSTEM', title: tt('xtab-1') });
      await F.makeNotification({ to: 'EMPLOYEE2', type: 'SYSTEM', title: tt('xtab-2') });
      const tabA = emp2;
      await tabA.goto('#/dashboard', 1500);
      await U.waitBellUnread(tabA.page, 2, { label: 'tab A unread 2' });
      const tabBPage = await emp2.ctx.newPage();
      await tabBPage.goto(L.BASE + '/#/notifications', { waitUntil: 'domcontentloaded' });
      await U.waitCenterReady(tabBPage);
      await tabBPage.getByRole('button', { name: 'Mark all read' }).last().click();
      await L.waitFor(async () => (await U.apiUnread('EMPLOYEE2')) === 0, { timeout: 12000, label: 'all read' });
      await U.waitBellUnread(tabA.page, 0, { timeout: 15000, label: 'tab A badge live sync' });
      L.assertEq(L.dbCount('notifications', 'user_id = ' + L.q(L.userId('EMPLOYEE2')) + ' and is_read = false'), 0, 'DB read state');
      await tabBPage.close();
      t.evidence.push(await tabA.shot('rt-11-cross-tab'));
    });

    await suite.t('NT-RT-12', 'Multi-user isolation: live delivery only reaches the addressed user', async (t) => {
      await emp2.goto('#/dashboard', 1200);
      const kavyaBefore = await U.bellState(emp2.page);
      const arjunBefore = await U.bellState(emp.page);
      const title = tt('isolation');
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title });
      await U.waitToast(emp.page, title, { timeout: 12000 });
      await emp2.page.waitForTimeout(2000);
      const kavyaAfter = await U.bellState(emp2.page);
      L.assertEq(kavyaAfter.unread, kavyaBefore.unread, 'other user badge unchanged');
      L.assert(!(await U.toasts(emp2.page).allInnerTexts()).some((x) => x.includes(title)), 'no toast on other user');
      await U.waitBellUnread(emp.page, arjunBefore.unread + 1, { label: 'target badge' });
      t.evidence.push(await emp2.shot('rt-12-isolation'));
    });

    await suite.t('NT-RT-13', 'Reconnect after offline resyncs notifications and badge', async (t) => {
      await L.api('/api/notifications/read-all', { method: 'POST', as: 'EMPLOYEE2' });
      const title = tt('offline-missed');
      await emp2.page.evaluate(() => { location.hash = '#/dashboard'; });
      await emp2.page.waitForTimeout(1500);
      await emp2.ctx.setOffline(true);
      await F.makeNotification({ to: 'EMPLOYEE2', type: 'SYSTEM', title });
      await emp2.page.waitForTimeout(1500);
      await emp2.ctx.setOffline(false);
      await L.waitFor(async () => {
        const st = await U.bellState(emp2.page);
        return st.unread >= 1 ? st : false;
      }, { timeout: 30000, interval: 500, label: 'badge resync after reconnect' });
      const list = await L.api('/api/notifications?q=' + encodeURIComponent(title), { as: 'EMPLOYEE2' });
      L.assertEq(list.body.data.length, 1, 'missed notification resynced server-side');
      t.evidence.push(await emp2.shot('rt-13-reconnect'));
    });

    await suite.t('NT-RT-14', 'Hovering a toast pauses its auto-dismiss timer', async (t) => {
      const title = tt('toast-pause');
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title });
      await U.waitToast(emp.page, title, { timeout: 12000 });
      const toast = U.toastRegion(emp.page).locator('[role="status"]').filter({ hasText: title }).first();
      await toast.hover();
      await emp.page.waitForTimeout(7500);
      const still = (await U.toasts(emp.page).allInnerTexts()).some((x) => x.includes(title));
      t.note = 'visible after 7.5s hover=' + still;
      L.assert(still, 'toast stays while hovered past the 6s timer');
      await emp.page.mouse.move(10, 10);
      await L.waitFor(async () => !(await U.toasts(emp.page).allInnerTexts()).some((x) => x.includes(title)), { timeout: 10000, interval: 300, label: 'dismiss after unhover' });
      t.evidence.push(await emp.shot('rt-14-toast-pause'));
    });

    await suite.t('NT-RT-15', 'Document title unread prefix updates live on arrival', async (t) => {
      await L.api('/api/notifications/read-all', { method: 'POST', as: 'EMPLOYEE2' });
      await emp2.page.evaluate(() => { location.hash = '#/dashboard'; });
      await emp2.page.waitForTimeout(2200);
      const title = tt('title-live');
      await F.makeNotification({ to: 'EMPLOYEE2', type: 'SYSTEM', title });
      await L.waitFor(async () => /^\(1\) /.test(await emp2.page.title()), { timeout: 15000, label: 'live title prefix' }).catch(() => {});
      const docTitle = await emp2.page.title();
      t.note = docTitle;
      L.assert(/^\(\d+\) /.test(docTitle), 'title got unread prefix live: ' + JSON.stringify(docTitle));
      await L.api('/api/notifications/read-all', { method: 'POST', as: 'EMPLOYEE2' });
      await L.waitFor(async () => !/^\(\d+\) /.test(await emp2.page.title()), { timeout: 15000, label: 'title prefix cleared live' }).catch(() => {});
      L.assert(!/^\(\d+\) /.test(await emp2.page.title()), 'title prefix cleared live');
      t.evidence.push(await emp2.shot('rt-15-live-title'));
    });

    await suite.t('NT-RT-16', 'No console/page/HTTP errors during realtime delivery', async (t) => {
      for (const k of ['console', 'pageerrors', 'requestfailed', 'httpErrors']) emp.bucket[k].length = 0;
      await F.makeNotification({ to: 'EMPLOYEE', type: 'SYSTEM', title: tt('clean-check') });
      await emp.page.waitForTimeout(2500);
      L.assertClean(emp.bucket, { allow: [/favicon/i, /Download the React DevTools/i, /net::ERR_ABORTED/i, /ERR_INTERNET_DISCONNECTED/i, /Failed to load resource/i], label: 'realtime bucket' });
    });
  } finally {
    await adm.close(); await emp.close(); await emp2.close();
  }
}

module.exports = { id: ID, title: TITLE, run, TAG };
if (require.main === module) L.runSpecStandalone(module.exports);
