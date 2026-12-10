'use strict';
/**
 * spec-notif-ux.cjs — independent functional audit of the notification UX
 * (bell, center, preferences, toasts, admin console, real-time delivery).
 * Owner: regression-audit. Black box only (Playwright + HTTP + psql).
 * Run: NODE_PATH=$HOME/.local/lib/node_modules node spec-notif-ux.cjs
 */
const L = require('./lib-notif.cjs');
const {
  createSuite, makeBrowser, newContext, login, api, ensureLogins, userId, title,
  createNotification, seedMany, cleanupPrefix, waitFor, dbRowByTitle, dbCountByTitle, getPrefs, setPrefs,
  resetPrefs, unreadCount, assert, assertEq, assertIncludes, shot,
} = L;
const path = require('path');
const { attachCapture, newBucket } = require('./lib.cjs');

const suite = createSuite('notif-ux');
let browser;

const TYPE_LABELS = {
  ANNOUNCEMENT: 'Announcements', LEAVE: 'Leave', ATTENDANCE: 'Attendance', REVIEW: 'Reviews',
  SYSTEM: 'System', NEW_REGISTRATION: 'New Registration', UPGRADE_REQUEST: 'Upgrade Request',
};
const ALL_TYPES = Object.keys(TYPE_LABELS);

function watch(page) {
  const bucket = newBucket();
  attachCapture(page, bucket);
  return bucket;
}
function appErrors(b) {
  return {
    pageerrors: b.pageerrors,
    console: b.console.filter(t => !/\[vite\]|favicon|DevTools|React Router Future/i.test(t)),
    requestfailed: b.requestfailed.filter(u => !/\/api\/app\/release/.test(u) && !/\/api\/notifications\/stream.*ERR_ABORTED/.test(u) && !(/ERR_ABORTED/.test(u) && /\/src\/|\?t=\d+/.test(u))),
    httpErrors: b.httpErrors.filter(u => !/\/api\/app\/release/.test(u) && !/\/downloads\//.test(u)),
  };
}
function assertClean(b, label) {
  const e = appErrors(b);
  assertEq(e.pageerrors.length, 0, label + ' pageerrors: ' + JSON.stringify(e.pageerrors.slice(0, 3)));
  assertEq(e.requestfailed.length, 0, label + ' requestfailed: ' + JSON.stringify(e.requestfailed.slice(0, 3)));
  assertEq(e.httpErrors.length, 0, label + ' httpErrors: ' + JSON.stringify(e.httpErrors.slice(0, 3)));
}
async function openBell(page) {
  await page.locator('button[title="Notifications"]').first().click();
  await page.waitForSelector('#notification-panel', { state: 'visible', timeout: 5000 });
}
async function closeBell(page) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
}
async function gotoHash(page, hash) {
  await page.evaluate(h => { location.hash = h; }, hash);
  await page.waitForTimeout(1600);
}
const bellBtn = (page) => page.locator('button[title="Notifications"]').first();
async function loginSafe(page, role) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await login(page, role); return; }
    catch (e) {
      if (attempt === 1) throw e;
      await page.goto(L.BASE + '/', { waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(1500);
    }
  }
}
const toasts = (page) => page.locator('[aria-label="New notifications"] [role=status]');

(async () => {
  await ensureLogins();
  browser = await makeBrowser();
  cleanupPrefix();

  // ── UX-01 bell on every role: accessible name, badge, panel, Escape/focus ──
  await suite.t('UX-01', 'bell: all four roles show an accessible bell with unread badge; panel opens, Escape closes and restores focus', async () => {
    for (const role of ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']) {
      const uid = userId(role);
      await createNotification({ userId: uid, title: title('bell-' + role), type: 'SYSTEM' });
      const ctx = await newContext(browser);
      const page = await ctx.newPage(); const b = watch(page);
      await loginSafe(page, role);
      await page.waitForTimeout(900);
      const bell = bellBtn(page);
      const aria = await bell.getAttribute('aria-label');
      assertIncludes(aria, 'Notifications', role + ' bell aria-label');
      assertIncludes(aria, 'unread', role + ' bell unread in accessible name');
      assertEq(await bell.getAttribute('aria-haspopup'), 'dialog', role + ' aria-haspopup');
      const txt = await bell.innerText();
      assert(/\d/.test(txt), role + ' badge shows a count, got ' + JSON.stringify(txt));
      await bell.focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('#notification-panel', { state: 'visible', timeout: 5000 });
      assertEq(await bell.getAttribute('aria-expanded'), 'true', role + ' aria-expanded true');
      assertIncludes(await page.locator('#notification-panel').innerText(), title('bell-' + role), role + ' panel shows recent notification');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(350);
      assertEq(await page.locator('#notification-panel').count(), 0, role + ' panel closed on Escape');
      const focused = await page.evaluate(() => (document.activeElement && document.activeElement.getAttribute('title')) || '');
      assertEq(focused, 'Notifications', role + ' Escape restored focus to bell');
      assertClean(b, role);
      await shot(page, 'notif-ux-01-' + role.toLowerCase() + '-bell');
      await ctx.close();
    }
  });

  // ── UX-02 bell keyboard path + row activation/deep link ──
  await suite.t('UX-02', 'bell keyboard: ArrowDown opens, Tab reaches controls, row activation follows deep link and marks read', async () => {
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    const r = await createNotification({ to: 'EMPLOYEE', title: title('deep-overtime'), type: 'ATTENDANCE', actionUrl: 'overtime', priority: 'HIGH' });
    await loginSafe(page, 'EMPLOYEE');
    await page.waitForTimeout(700);
    await bellBtn(page).focus();
    await page.keyboard.press('ArrowDown');
    await page.waitForSelector('#notification-panel', { state: 'visible', timeout: 5000 });
    await page.waitForTimeout(300);
    const panelFocused = await page.evaluate(() => document.activeElement && document.activeElement.id);
    assertEq(panelFocused, 'notification-panel', 'focus moved into panel');
    // Tab from the panel must reach an interactive control inside the dialog.
    await page.keyboard.press('Tab');
    const inPanel = await page.evaluate(() => {
      const el = document.activeElement; const panel = document.getElementById('notification-panel');
      return !!(el && panel && panel.contains(el));
    });
    assert(inPanel, 'Tab focus escaped the bell panel immediately');
    // Activate our row via its accessible label (works regardless of tab order).
    await page.locator('#notification-panel button[aria-label*="' + title('deep-overtime') + '"]').first().click();
    await page.waitForTimeout(1600);
    assertIncludes(await page.evaluate(() => location.hash), '#/overtime', 'row deep link navigated to overtime');
    const dbRow = await dbRowByTitle('deep-overtime');
    assertEq(dbRow.is_read, true, 'opening the notification marked it read in DB');
    assertClean(b, 'bell keyboard');
    await ctx.close();
  });

  // ── UX-03 preferences modal: semantics, auto-save, validation, Escape ──
  await suite.t('UX-03', 'preferences: dialog semantics, live save (toasts/mute/quiet hours), validation, Escape focus restore', async () => {
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await loginSafe(page, 'EMPLOYEE');
    await page.waitForTimeout(700);
    const before = await getPrefs('EMPLOYEE');
    await openBell(page);
    await page.getByRole('button', { name: 'Notification preferences' }).first().click();
    const dialog = page.locator('[role=dialog]').filter({ has: page.getByRole('heading', { name: 'Notification Preferences' }) }).first();
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    assertEq(await dialog.getAttribute('aria-modal'), 'true', 'prefs modal aria-modal');
    assertIncludes(await dialog.innerText(), 'Quiet hours', 'prefs modal content');
    // focus must be inside the dialog
    const focusInside = await page.evaluate(() => {
      const d = Array.from(document.querySelectorAll('[role=dialog]')).find(x => /Notification Preferences/.test(x.innerText || ''));
      return !!(d && document.activeElement && d.contains(document.activeElement));
    });
    assert(focusInside, 'focus did not enter preferences dialog');
    // Focus trap: 15 Tabs must stay inside.
    let escaped = false;
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => {
        const d = Array.from(document.querySelectorAll('[role=dialog]')).find(x => /Notification Preferences/.test(x.innerText || ''));
        return !!(d && document.activeElement && d.contains(document.activeElement));
      });
      if (!inside) { escaped = true; break; }
    }
    assert(!escaped, 'Tab escaped the preferences modal (focus trap)');
    // Toggle toasts off → auto-saves.
    const toastToggle = page.getByRole('checkbox', { name: 'Show live notification toasts' });
    const isOn = await toastToggle.isChecked();
    await toastToggle.click();
    await page.waitForTimeout(1200);
    let after = await getPrefs('EMPLOYEE');
    assertEq(after.toasts, !isOn, 'toasts preference saved via API');
    // Mute System type.
    await page.getByRole('checkbox', { name: 'Receive System notifications' }).click();
    await page.waitForTimeout(1200);
    after = await getPrefs('EMPLOYEE');
    assert(after.mutedTypes.includes('SYSTEM'), 'SYSTEM muted persisted, got ' + JSON.stringify(after.mutedTypes));
    // Quiet hours custom + invalid validation.
    await page.getByRole('radio', { name: /Custom window/i }).click();
    await page.waitForTimeout(400);
    const timeInputs = page.locator('[role=dialog] input[type=time]');
    if (await timeInputs.count() >= 2) {
      // input[type=time] rejects malformed values through fill(); drive the
      // native setter + input event so React's controlled state receives it.
      await page.evaluate(() => {
        const input = document.querySelector('[role=dialog] input[type=time]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, '99:99');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.waitForTimeout(800);
      const alertCount = await dialog.locator('[role=alert]').count();
      assert(alertCount > 0, 'invalid quiet-hours time did not surface a validation alert');
      await timeInputs.nth(0).fill('22:00');
      await timeInputs.nth(1).fill('07:00');
      await page.waitForTimeout(1200);
    }
    after = await getPrefs('EMPLOYEE');
    assert(after.quietHours && typeof after.quietHours === 'object', 'custom quiet hours persisted: ' + JSON.stringify(after.quietHours));
    // Escape closes and returns focus to the bell.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    assertEq(await page.locator('[role=dialog]').filter({ has: page.getByRole('heading', { name: 'Notification Preferences' }) }).count(), 0, 'prefs modal closed on Escape');
    // Documented behaviour: focus returns to the bell widget (the popover panel
    // container is focused by the bell's own focus effect, which then wins over
    // the bell button). Either target is inside the notification widget.
    const focusCtx = await page.evaluate(() => {
      const a = document.activeElement;
      if (!a) return { where: 'none', id: '', title: '' };
      const inWidget = !!a.closest('[aria-label="Notifications"]') || a.getAttribute('title') === 'Notifications' || a.id === 'notification-panel';
      return { where: inWidget ? 'bell-widget' : a.tagName, id: a.id || '', title: a.getAttribute('title') || '' };
    });
    assertEq(focusCtx.where, 'bell-widget', 'focus restored into the bell widget after prefs close: ' + JSON.stringify(focusCtx));
    // Restore original preferences.
    await setPrefs('EMPLOYEE', { mutedTypes: before.mutedTypes || [], quietHours: before.quietHours ?? null, toasts: before.toasts !== false });
    assertClean(b, 'preferences');
    await ctx.close();
  });

  // ── UX-04 center page structure, filters, pagination ──
  await suite.t('UX-04', 'center page: h1, tabs, type chips+counts, search, day grouping, cursor Load more, counts consistency', async () => {
    const seeded = await seedMany('EMPLOYEE2', 26, 'center');
    assertEq(seeded.length, 26, 'seeded 26 notifications');
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await loginSafe(page, 'EMPLOYEE2');
    await gotoHash(page, '#/notifications');
    await page.waitForTimeout(1200);
    assertIncludes(await page.locator('h1').first().innerText(), 'Notifications', 'center h1');
    const tablist = page.getByRole('tablist', { name: /read state/i });
    assert(await tablist.count(), 'tablist present');
    const tabs = page.getByRole('tab');
    assertEq(await tabs.count(), 2, 'two tabs');
    assertIncludes((await page.locator('main').innerText()).toLowerCase(), 'today', 'day grouping label Today');
    const rows = page.locator('#notif-tabpanel li');
    const firstCount = await rows.count();
    assertEq(firstCount, 20, 'first page shows 20 rows (limit), got ' + firstCount);
    const loadMore = page.getByRole('button', { name: /Load more/i });
    assert(await loadMore.count(), 'Load more button present for >20 rows');
    await loadMore.click();
    await page.waitForTimeout(1600);
    const afterCount = await rows.count();
    assert(afterCount > 20, 'Load more appended rows, got ' + afterCount);
    // search filter (debounced)
    const unique = title('center-13');
    await page.getByRole('searchbox', { name: 'Search notifications' }).fill(unique);
    await page.waitForTimeout(1500);
    assertEq(await rows.count(), 1, 'search narrowed to one row');
    assertIncludes(await page.locator('#notif-tabpanel').innerText(), unique, 'search result row');
    // clear search via button
    await page.getByRole('button', { name: 'Clear notification search' }).click();
    await page.waitForTimeout(1400);
    // type chip filter (scope to the chip group; row buttons can also mention "Leave")
    const chipGroup = page.getByRole('group', { name: 'Filter by notification type' });
    const leaveChip = chipGroup.getByRole('button', { name: /^Leave/ });
    await leaveChip.click();
    await page.waitForTimeout(1400);
    assertEq(await leaveChip.getAttribute('aria-pressed'), 'true', 'type chip pressed state');
    assert(await page.getByRole('button', { name: /Clear filters/i }).count(), 'clear filters link appears');
    await page.getByRole('button', { name: /Clear filters/i }).click();
    await page.waitForTimeout(1300);
    // unread tab shows only unread rows
    await page.getByRole('tab', { name: /Unread/ }).click();
    await page.waitForTimeout(1300);
    const unreadDots = await page.locator('#notif-tabpanel li[data-unread="true"]').count();
    const allRows = await rows.count();
    assertEq(unreadDots, allRows, 'unread tab shows only unread rows');
    // Mark all read (header action) clears the unread state for this user.
    await page.getByRole('button', { name: 'Mark all read' }).first().click();
    await page.waitForTimeout(1800);
    const unreadAfter = await unreadCount('EMPLOYEE2');
    assertEq(unreadAfter, 0, 'Mark all read cleared the unread count');
    assertClean(b, 'center');
    await shot(page, 'notif-ux-04-center');
    await ctx.close();
  });

  // ── UX-05 center actions: mark read/unread, delete confirm, bulk, empty/error ──
  await suite.t('UX-05', 'center actions: mark read/unread, delete confirm cancel/confirm, bulk select mark read, filtered empty state, error+retry', async () => {
    await createNotification({ to: 'EMPLOYEE2', title: title('actions-a'), type: 'SYSTEM' });
    await createNotification({ to: 'EMPLOYEE2', title: title('actions-b'), type: 'SYSTEM' });
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await loginSafe(page, 'EMPLOYEE2');
    await gotoHash(page, '#/notifications');
    const rowFor = (t) => page.locator('#notif-tabpanel li').filter({ hasText: t }).first();
    // mark read
    await rowFor(title('actions-a')).getByRole('button', { name: /^Mark as read:/ }).click();
    await page.waitForTimeout(900);
    assertEq((await dbRowByTitle('actions-a')).is_read, true, 'row marked read in DB');
    // mark unread
    await rowFor(title('actions-a')).getByRole('button', { name: /^Mark as unread:/ }).click();
    await page.waitForTimeout(900);
    assertEq((await dbRowByTitle('actions-a')).is_read, false, 'row marked unread in DB');
    // delete: cancel then confirm
    await rowFor(title('actions-b')).getByRole('button', { name: /^Delete notification:/ }).click();
    await page.getByRole('button', { name: /^Cancel$/ }).last().click();
    await page.waitForTimeout(700);
    assertEq(await dbCountByTitle('actions-b'), 1, 'delete cancelled kept the row');
    await rowFor(title('actions-b')).getByRole('button', { name: /^Delete notification:/ }).click();
    await page.getByRole('button', { name: /^(Delete|Delete notification)$/ }).last().click();
    await page.waitForTimeout(1100);
    assertEq(await dbCountByTitle('actions-b'), 0, 'delete confirmed removed the row');
    // bulk selection + bulk mark read
    await page.getByRole('button', { name: /^(Select notifications|Select)$/ }).click();
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: /Select all visible/i }).click();
    await page.waitForTimeout(300);
    assertIncludes(await page.locator('body').innerText(), 'selected', 'selection count shown');
    await page.getByRole('button', { name: /^Mark read$/ }).click();
    await page.waitForTimeout(1400);
    const remainingUnread = await page.locator('#notif-tabpanel li[data-unread="true"]').count();
    assertEq(remainingUnread, 0, 'bulk mark read cleared all visible unread rows');
    // filtered empty state
    await page.evaluate(() => { const i = document.querySelector('input[type=search]'); if (i) { i.focus(); } });
    await page.getByRole('searchbox', { name: 'Search notifications' }).fill('zzz-no-such-notification-zzz');
    await page.waitForTimeout(1500);
    assertIncludes(await page.locator('#notif-tabpanel').innerText(), 'No notifications match those filters', 'filtered empty state');
    // error + retry
    await ctx.route('**/api/notifications?**', r => r.abort());
    await page.getByRole('searchbox', { name: 'Search notifications' }).fill('');
    await page.waitForTimeout(1600);
    assertIncludes(await page.locator('body').innerText(), 'Could not load notifications', 'error state after aborted request');
    await ctx.unroute('**/api/notifications?**');
    await page.getByRole('button', { name: /^Retry$/ }).first().click();
    await page.waitForTimeout(1800);
    assert(!(await page.locator('body').innerText()).includes('Could not load notifications'), 'retry recovered the center');
    // The aborted request above was deliberate; drop it before the clean-console assertion.
    b.requestfailed = b.requestfailed.filter(u => !/\/api\/notifications\?/.test(u));
    assertClean(b, 'center actions');
    await ctx.close();
  });

  // ── UX-06 admin console UI: stats, filters, send modes, recipient identity, delete ──
  await suite.t('UX-06', 'admin console: stats cards, filters, send ALL/BY_ROLE/SPECIFIC with recipient counts, validation, log identity, delete', async () => {
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await loginSafe(page, 'ADMIN');
    await gotoHash(page, '#/admin-notifications');
    await page.waitForTimeout(2600);
    const body = (await page.locator('body').innerText()).toLowerCase();
    for (const label of ['total', 'unread', 'today', 'recipients']) assertIncludes(body, label, 'stats card ' + label);
    assertIncludes(body, 'manage notifications', 'admin h1');
    // Send dialog + recipient-count modes
    await page.getByRole('button', { name: /Send notification/i }).click();
    const modal = page.locator('[role=dialog]').filter({ has: page.getByRole('heading', { name: 'Send Notification' }) }).first();
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    assertEq(await modal.getAttribute('aria-modal'), 'true', 'send modal aria-modal');
    const recipientsText = async () => (await modal.locator('text=/\\d+ recipients? selected/').first().innerText()).trim();
    assert(/\d+ recipients? selected/.test(await recipientsText()), 'ALL recipient count shown: ' + await recipientsText());
    await modal.getByRole('button', { name: 'By Role', exact: true }).click();
    await page.waitForTimeout(400);
    await modal.getByRole('button', { name: 'EMPLOYEE', exact: true }).click();
    await page.waitForTimeout(400);
    assert(/\d+ recipients? selected/.test(await recipientsText()), 'BY_ROLE recipient count shown');
    await modal.getByRole('button', { name: 'Specific Users', exact: true }).click();
    await page.waitForTimeout(300);
    assertIncludes(await recipientsText(), '0 recipients', 'SPECIFIC starts at zero recipients');
    // validation: title present but no recipients -> inline error (title has a
    // native required attribute, so it must be filled before the submit handler runs)
    await modal.locator('#notif-title').fill(title('admin-validate'));
    await modal.getByRole('button', { name: /^Send to 0 recipients?$/ }).click();
    await page.waitForTimeout(700);
    assert(await modal.locator('[role=alert]').count(), 'validation alert when no recipients selected');
    assertIncludes(await modal.locator('[role=alert]').first().innerText(), 'No recipients', 'recipient validation message');
    // choose Kavya, set fields
    await modal.getByRole('searchbox', { name: 'Search recipients' }).fill('Kavya');
    await page.waitForTimeout(400);
    await modal.getByRole('checkbox').first().check();
    await page.waitForTimeout(300);
    assertIncludes(await recipientsText(), '1 recipient selected', 'specific recipient count 1');
    await modal.locator('#notif-title').fill(title('admin-send'));
    await modal.locator('#notif-message').fill('Sent from the admin console during the regression audit.');
    await modal.getByRole('button', { name: /^High$/ }).click();
    await modal.locator('#notif-action').selectOption('overtime');
    await page.waitForTimeout(200);
    await modal.getByRole('button', { name: /Send to 1 recipient/i }).click();
    await waitFor(async () => (await page.locator('body').innerText()).includes('Notification sent to 1 recipient'), { timeout: 8000, label: 'send success toast' });
    // log shows recipient identity + our row
    await page.waitForTimeout(1500);
    const logBody = await page.locator('body').innerText();
    assertIncludes(logBody, title('admin-send'), 'sent notification appears in admin log');
    assertIncludes(logBody, 'To ', 'recipient identity shown in log');

    // BY_ROLE send mode: choose EMPLOYEE role, send, verify rows created
    await page.getByRole('button', { name: /Send notification/i }).click();
    const modal2 = page.locator('[role=dialog]').filter({ has: page.getByRole('heading', { name: 'Send Notification' }) }).first();
    await modal2.waitFor({ state: 'visible', timeout: 5000 });
    await modal2.getByRole('button', { name: 'By Role', exact: true }).click();
    await page.waitForTimeout(300);
    await modal2.getByRole('button', { name: 'EMPLOYEE', exact: true }).click();
    const roleCount = Number((await modal2.locator('text=/\\d+ recipients? selected/').first().innerText()).match(/\d+/)[0]);
    assert(roleCount >= 1, 'BY_ROLE recipient count ' + roleCount);
    await modal2.locator('#notif-title').fill(title('admin-role-send'));
    await modal2.getByRole('button', { name: new RegExp('Send to ' + roleCount + ' recipients?') }).click();
    await waitFor(async () => (await page.locator('body').innerText()).includes('Notification sent to ' + roleCount + ' recipient'), { timeout: 8000, label: 'by-role send toast' });
    await page.waitForTimeout(1200);
    assertEq(await dbCountByTitle('admin-role-send'), roleCount, 'BY_ROLE delivered one row per recipient');

    // ALL send mode
    await page.getByRole('button', { name: /Send notification/i }).click();
    const modal3 = page.locator('[role=dialog]').filter({ has: page.getByRole('heading', { name: 'Send Notification' }) }).first();
    await modal3.waitFor({ state: 'visible', timeout: 5000 });
    const allCount = Number((await modal3.locator('text=/\\d+ recipients? selected/').first().innerText()).match(/\d+/)[0]);
    assert(allCount >= 10, 'ALL recipient count ' + allCount);
    await modal3.locator('#notif-title').fill(title('admin-all-send'));
    await modal3.getByRole('button', { name: new RegExp('Send to ' + allCount + ' recipients?') }).click();
    await waitFor(async () => (await page.locator('body').innerText()).includes('Notification sent to ' + allCount + ' recipient'), { timeout: 10000, label: 'all send toast' });
    await page.waitForTimeout(1500);
    assertEq(await dbCountByTitle('admin-all-send'), allCount, 'ALL delivered one row per recipient');
    // search + unread filter
    await page.getByRole('searchbox', { name: 'Search notifications' }).fill(title('admin-send'));
    await page.waitForTimeout(1500);
    assertIncludes(await page.locator('body').innerText(), title('admin-send'), 'admin search finds row');
    assert(await page.getByRole('button', { name: /Unread only/ }).count(), 'unread-only filter present');
    await page.getByRole('button', { name: /Unread only/ }).click();
    await page.waitForTimeout(1300);
    assert(await page.getByRole('button', { name: /Unread only/ }).getAttribute('aria-pressed') === 'true', 'unread filter pressed');
    // delete the row with confirmation
    const adminRow = page.locator('li').filter({ hasText: title('admin-send') }).first();
    await adminRow.getByRole('button', { name: /^Delete notification:/ }).click();
    await page.getByRole('button', { name: /^(Delete|Delete notification)$/ }).last().click();
    await page.waitForTimeout(1400);
    assertEq(await dbCountByTitle('admin-send'), 0, 'admin delete removed row from DB');
    assertClean(b, 'admin console');
    await shot(page, 'notif-ux-06-admin-console');
    await ctx.close();
  });

  // ── UX-07 real-time delivery across two contexts + toast behaviours ──
  await suite.t('UX-07', 'real-time: admin send reaches employee bell/inbox/toast; View navigates+marks read; max 3 toasts; cross-tab unread sync', async () => {
    // Separate browser instances keep the employee page visible while the admin
    // page is being operated (background tabs intentionally skip toasts).
    const empBrowser = await makeBrowser();
    const empCtx = await newContext(empBrowser);
    const emp = await empCtx.newPage(); const bEmp = watch(emp);
    await loginSafe(emp, 'EMPLOYEE2');
    await gotoHash(emp, '#/dashboard');
    await emp.waitForTimeout(1800); // let the SSE stream connect
    const admBrowser = await makeBrowser();
    const admCtx = await newContext(admBrowser);
    const adm = await admCtx.newPage(); const bAdm = watch(adm);
    await loginSafe(adm, 'ADMIN');
    await gotoHash(adm, '#/admin-notifications');
    await adm.waitForTimeout(2200);
    // send via UI to EMPLOYEE2 (Kavya)
    await adm.getByRole('button', { name: /Send notification/i }).click();
    const modal = adm.locator('[role=dialog]').filter({ has: adm.getByRole('heading', { name: 'Send Notification' }) }).first();
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    await modal.getByRole('button', { name: 'Specific Users', exact: true }).click();
    await modal.getByRole('searchbox', { name: 'Search recipients' }).fill('Kavya');
    await adm.waitForTimeout(500);
    await modal.getByRole('checkbox').first().check();
    const sentTitle = title('live-' + Date.now().toString(36).slice(-5));
    await modal.locator('#notif-title').fill(sentTitle);
    await modal.locator('#notif-message').fill('Real-time delivery audit message.');
    await modal.locator('#notif-action').selectOption('overtime');
    await modal.getByRole('button', { name: /Send to 1 recipient/i }).click();
    // admin side must confirm delivery before we assert on the employee side
    await waitFor(async () => (await adm.locator('body').innerText()).includes('Notification sent to 1 recipient'), { timeout: 10000, label: 'admin delivery toast' });
    await waitFor(async () => (await dbCountByTitle('live-')) >= 1, { timeout: 6000, label: 'notification row in DB' });
    // employee side: toast + badge
    const toast = toasts(emp).filter({ hasText: sentTitle }).first();
    await toast.waitFor({ state: 'visible', timeout: 15000 });
    assertIncludes(await toast.innerText(), 'Real-time delivery audit message', 'toast shows message');
    const badgeText = await bellBtn(emp).innerText();
    assert(/\d/.test(badgeText), 'badge appeared for real-time notification');
    // toast View → navigates to overtime + marks read
    await toast.getByRole('button', { name: /^View notification:/ }).click();
    await emp.waitForTimeout(1600);
    assertIncludes(await emp.evaluate(() => location.hash), '#/overtime', 'toast View followed deep link');
    const dbLive = await dbRowByTitle('live-');
    assertEq(dbLive.is_read, true, 'toast View marked notification read');
    await shot(emp, 'notif-ux-07-employee-toast');
    // max 3 toasts + auto-dismiss (employee page stays foreground). Park the
    // pointer away from the bottom-right toast stack: hover pauses dismissal by
    // design and Playwright leaves the mouse where "View" was clicked.
    await gotoHash(emp, '#/dashboard');
    await emp.mouse.move(5, 5);
    await emp.waitForTimeout(1200);
    for (let i = 0; i < 4; i++) {
      await createNotification({ to: 'EMPLOYEE2', title: title('burst-' + i), type: 'LEAVE' });
      await emp.waitForTimeout(250);
    }
    await emp.waitForTimeout(2200);
    const toastCount = await toasts(emp).count();
    assert(toastCount >= 1 && toastCount <= 3, '1-3 toasts stacked (max 3), got ' + toastCount);
    // Auto-dismiss after ~6s; poll rather than assume a single fixed deadline.
    await emp.mouse.move(5, 5);
    await waitFor(async () => (await toasts(emp).count()) === 0, { timeout: 18000, interval: 400, label: 'toasts auto-dismiss' });
    // cross-tab unread sync: a second tab in the same browser context (shared
    // session storage) marks all read; the first tab re-focuses and resyncs.
    const emp2 = await empCtx.newPage();
    await emp2.goto(L.BASE + '/', { waitUntil: 'domcontentloaded' });
    await emp2.waitForFunction(() => location.hash.startsWith('#/dashboard'), null, { timeout: 20000 });
    await gotoHash(emp2, '#/notifications');
    await emp2.waitForTimeout(1400);
    const unreadBefore = (await unreadCount('EMPLOYEE2')) || 0;
    if (unreadBefore > 0) {
      await emp2.getByRole('button', { name: 'Mark all read' }).first().click();
      await emp2.waitForTimeout(1500);
      await emp.bringToFront();
      await emp.waitForTimeout(3500);
      const badgeAfter = await bellBtn(emp).innerText();
      assert(!/\d/.test(badgeAfter), 'cross-tab unread badge cleared after tab focus (got ' + JSON.stringify(badgeAfter) + ')');
    }
    assertClean(bEmp, 'real-time employee'); assertClean(bAdm, 'real-time admin');
    await empCtx.close(); await admCtx.close();
    await empBrowser.close(); await admBrowser.close();
  });

  // ── UX-08 quiet hours + muted types suppress toasts but not inbox ──
  await suite.t('UX-08', 'quiet hours: NORMAL silent (no toast, inbox updates), URGENT still toasts; muted type hidden from inbox+toasts', async () => {
    const now = new Date();
    const hhmm = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const win = { start: hhmm(new Date(now.getTime() - 3600e3)), end: hhmm(new Date(now.getTime() + 3600e3)) };
    await setPrefs('EMPLOYEE2', { mutedTypes: [], quietHours: win, toasts: true });
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await loginSafe(page, 'EMPLOYEE2');
    await gotoHash(page, '#/dashboard');
    await page.waitForTimeout(1600);
    const quietTitle = title('quiet-normal-' + Date.now().toString(36).slice(-4));
    await createNotification({ to: 'EMPLOYEE2', title: quietTitle, type: 'LEAVE', priority: 'NORMAL' });
    await page.waitForTimeout(3000);
    assertEq(await toasts(page).filter({ hasText: quietTitle }).count(), 0, 'NORMAL toast suppressed during quiet hours');
    const unreadNow = await unreadCount('EMPLOYEE2');
    assert(unreadNow > 0, 'inbox/badge still updated during quiet hours');
    const urgentTitle = title('quiet-urgent-' + Date.now().toString(36).slice(-4));
    await createNotification({ to: 'EMPLOYEE2', title: urgentTitle, type: 'LEAVE', priority: 'URGENT' });
    await toasts(page).filter({ hasText: urgentTitle }).first().waitFor({ state: 'visible', timeout: 8000 });
    // muted SYSTEM: hidden from inbox + no toast
    await setPrefs('EMPLOYEE2', { mutedTypes: ['SYSTEM'], quietHours: null, toasts: true });
    const mutedTitle = title('muted-system-' + Date.now().toString(36).slice(-4));
    await createNotification({ to: 'EMPLOYEE2', title: mutedTitle, type: 'SYSTEM' });
    await page.waitForTimeout(2600);
    assertEq(await toasts(page).filter({ hasText: mutedTitle }).count(), 0, 'muted type produced no toast');
    await gotoHash(page, '#/notifications');
    await page.waitForTimeout(1400);
    assert(!(await page.locator('body').innerText()).includes(mutedTitle), 'muted type hidden from inbox list');
    // restore
    await resetPrefs('EMPLOYEE2');
    assertClean(b, 'quiet hours');
    await ctx.close();
  });

  // ── UX-09 deep links + title + sidebar badge ──
  await suite.t('UX-09', 'deep links from center rows, unread document-title prefix, sidebar notification entry', async () => {
    await createNotification({ to: 'EMPLOYEE', title: title('dl-leave'), type: 'LEAVE', actionUrl: 'leave' });
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await loginSafe(page, 'EMPLOYEE');
    await gotoHash(page, '#/dashboard');
    await page.waitForTimeout(1400);
    const titleText = await page.title();
    assert(/^\(\d+\)\s/.test(titleText), 'unread prefix in document.title, got ' + JSON.stringify(titleText));
    // navigate to center and click the row with the leave deep link
    await gotoHash(page, '#/notifications');
    const row = page.locator('#notif-tabpanel li').filter({ hasText: title('dl-leave') }).first();
    await row.getByRole('button', { name: /^dl-|^RUX-/ }).first().click();
    await page.waitForTimeout(1600);
    assertIncludes(await page.evaluate(() => location.hash), '#/leaves', 'center row deep link navigated to leave');
    assertEq((await dbRowByTitle('dl-leave')).is_read, true, 'deep-linked row marked read');
    // sidebar exposes the notification entry for a normal employee
    const navText = await page.locator('nav, aside, [role=navigation]').first().innerText().catch(() => '');
    assertIncludes(navText, 'Notifications', 'employee sidebar has Notifications entry');
    assertClean(b, 'deep links');
    await ctx.close();
  });

  // ── UX-10 empty states ──
  await suite.t('UX-10', 'empty states: mute-all inbox shows empty state; bell shows all-caught-up', async () => {
    await setPrefs('EMPLOYEE', { mutedTypes: ALL_TYPES, quietHours: null, toasts: true });
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await loginSafe(page, 'EMPLOYEE');
    await gotoHash(page, '#/notifications');
    await waitFor(async () => (await page.locator('#notif-tabpanel').innerText().catch(() => '')).trim().length > 10, { timeout: 10000, label: 'center empty state render' });
    assertIncludes(await page.locator('#notif-tabpanel').innerText(), 'No notifications yet', 'center empty state');
    await openBell(page);
    assertIncludes(await page.locator('#notification-panel').innerText(), "You're all caught up", 'bell empty state');
    await closeBell(page);
    await resetPrefs('EMPLOYEE');
    assertClean(b, 'empty state');
    await shot(page, 'notif-ux-10-empty-state');
    await ctx.close();
  });

  // ── UX-11 role gating for #/admin-notifications ──
  await suite.t('UX-11', 'role gating: ADMIN/HR see admin console, MANAGER/EMPLOYEE redirected; #/notifications open to all roles', async () => {
    for (const role of ['MANAGER', 'EMPLOYEE']) {
      const ctx = await newContext(browser);
      const page = await ctx.newPage(); const b = watch(page);
      await loginSafe(page, role);
      await gotoHash(page, '#/admin-notifications');
      assertIncludes(await page.evaluate(() => location.hash), '#/dashboard', role + ' redirected from admin console');
      const body = await page.locator('body').innerText();
      assert(!body.includes('Send notification'), role + ' should not see admin send UI');
      await gotoHash(page, '#/notifications');
      assertIncludes(await page.evaluate(() => location.hash), '#/notifications', role + ' can open notification center');
      assertClean(b, role + ' gating');
      await ctx.close();
    }
    for (const role of ['ADMIN', 'HR']) {
      const ctx = await newContext(browser);
      const page = await ctx.newPage(); const b = watch(page);
      await loginSafe(page, role);
      await gotoHash(page, '#/admin-notifications');
      await page.waitForTimeout(1200);
      assertIncludes(await page.evaluate(() => location.hash), '#/admin-notifications', role + ' keeps admin console');
      assertIncludes((await page.locator('body').innerText()).toLowerCase(), 'manage notifications', role + ' admin console heading');
      assertClean(b, role + ' admin console');
      await ctx.close();
    }
  });

  // ── UX-12 organization notification settings (ADMIN/HR) save + persist ──
  await suite.t('UX-12', 'org settings: enabled automatic types + org quiet hours save and persist across reload (new v2 UI)', async () => {
    const before = await api('/api/settings/notification_config');
    const beforeValue = before.body && before.body.value ? JSON.parse(before.body.value) : { enabledTypes: ['ANNOUNCEMENT', 'LEAVE', 'ATTENDANCE', 'REVIEW', 'SYSTEM'], quietHours: null };
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await loginSafe(page, 'ADMIN');
    await gotoHash(page, '#/organization');
    await page.getByRole('button', { name: 'NOTIFICATIONS', exact: true }).click();
    await page.waitForTimeout(1200);
    assertIncludes(await page.locator('body').innerText(), 'Automatic notification types', 'v2 org notification section');
    // toggle the SYSTEM automatic type off
    const systemToggle = page.getByRole('checkbox', { name: 'Create automatic System notifications' });
    const wasSystem = await systemToggle.isChecked();
    if (wasSystem) await systemToggle.uncheck();
    const quietToggle = page.getByRole('checkbox', { name: 'Enable organization quiet hours' });
    const wasQuiet = await quietToggle.isChecked();
    if (!wasQuiet) await quietToggle.check();
    await page.waitForTimeout(400);
    const start = page.getByLabel('Organization quiet hours start time');
    const end = page.getByLabel('Organization quiet hours end time');
    if (await start.count()) { await start.fill('21:00'); await end.fill('06:00'); }
    await page.getByRole('button', { name: 'Save notification settings' }).click();
    await waitFor(async () => (await page.locator('body').innerText()).includes('Notification settings saved'), { timeout: 8000, label: 'org notification save toast' });
    // reload and verify persisted from the UI + API
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await page.evaluate(() => { location.hash = '#/organization'; });
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'NOTIFICATIONS', exact: true }).click();
    await page.waitForTimeout(1200);
    assertEq(await page.getByRole('checkbox', { name: 'Create automatic System notifications' }).isChecked(), !wasSystem, 'SYSTEM enabled state persisted');
    assertEq(await page.getByRole('checkbox', { name: 'Enable organization quiet hours' }).isChecked(), true, 'org quiet hours persisted');
    const startAfter = await page.getByLabel('Organization quiet hours start time').inputValue();
    assertEq(startAfter, '21:00', 'org quiet-hours start persisted');
    const apiAfter = JSON.parse((await api('/api/settings/notification_config')).body.value);
    assert(!apiAfter.enabledTypes.includes('SYSTEM'), 'API org config SYSTEM disabled: ' + JSON.stringify(apiAfter.enabledTypes));
    assert(apiAfter.quietHours && apiAfter.quietHours.start === '21:00' && apiAfter.quietHours.end === '06:00', 'API org quiet hours persisted: ' + JSON.stringify(apiAfter.quietHours));
    // restore the original organisation config
    await api('/api/settings/notification_config', { method: 'PUT', body: { value: JSON.stringify(beforeValue) } });
    assertClean(b, 'org settings');
    await ctx.close();
  });

  const payload = await suite.done();
  cleanupPrefix();
  await browser.close();
  process.exit(payload.counts.fail > 0 ? 1 : 0);
})().catch(async (e) => {
  console.error('FATAL', e && e.stack || e);
  try { cleanupPrefix(); } catch { /* ignore */ }
  try { await browser.close(); } catch { /* ignore */ }
  process.exit(1);
});
