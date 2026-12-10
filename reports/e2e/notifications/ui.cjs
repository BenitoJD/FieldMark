'use strict';
/** Shared UI helpers for the notification browser specs (selectors from the
 *  shipped implementation; keep semantic and resilient). */
const L = require('./lib.cjs');
const F = require('./fixtures.cjs');

const ROUTE = {
  center: '#/notifications',
  admin: '#/admin-notifications',
  dashboard: '#/dashboard',
};

function bell(page) {
  return page.locator('button[aria-label^="Notifications"], button[title="Notifications"]').first();
}
function panel(page) { return page.locator('#notification-panel'); }
function toastRegion(page) { return page.locator('[aria-label="New notifications"]'); }
function toasts(page) { return toastRegion(page).locator('[role="status"]'); }
function dialog(page) { return page.locator('[role="dialog"]:visible, [aria-modal="true"]:visible').last(); }
function confirmDialog(page) { return page.locator('div.fixed.inset-0:visible [role="dialog"], [role="dialog"]:visible').last(); }

function parseUnreadFromAria(ariaLabel) {
  const m = String(ariaLabel || '').match(/(\d+)\s+unread/);
  return m ? Number(m[1]) : 0;
}
async function bellState(page) {
  const b = bell(page);
  const aria = await b.getAttribute('aria-label');
  const text = (await b.innerText()).trim();
  const badge = text.match(/\d+/) ? Number(text.match(/\d+/)[0]) : 0;
  return { aria, unread: parseUnreadFromAria(aria), badgeText: text, badge };
}
async function waitBellUnread(page, expected, { timeout = 15000, label = '' } = {}) {
  try {
    return await L.waitFor(async () => {
      const st = await bellState(page);
      return st.unread === expected ? st : false;
    }, { timeout, interval: 200, label: 'bell unread=' + expected + ' ' + label });
  } catch (e) {
    const st = await bellState(page).catch(() => null);
    throw new L.AssertionError('bell unread expected ' + expected + ' but state=' + JSON.stringify(st) + (label ? ' (' + label + ')' : ''));
  }
}
async function openBell(page) {
  const b = bell(page);
  await b.waitFor({ state: 'visible', timeout: 10000 });
  const expanded = await b.getAttribute('aria-expanded');
  if (expanded !== 'true') await b.click();
  await panel(page).waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForTimeout(250);
  return panel(page);
}
async function closeBell(page) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
}
async function panelRows(page) { return panel(page).locator('li'); }
async function panelTitles(page) {
  return await panel(page)
    .locator('li button[aria-label]:not([aria-label^="Mark as "]):not([aria-label^="Delete notification"]):not([aria-label^="Dismiss"])')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
}
async function markAllReadBell(page) {
  await (await openBell(page)).getByRole('button', { name: /Mark all read/i }).click();
  await page.waitForTimeout(600);
}

/** Navigate to a hash route and wait for the app shell + lazy page to settle. */
async function goHash(page, hash, { wait = 1600 } = {}) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForTimeout(wait);
}
async function waitCenterReady(page, { timeout = 20000 } = {}) {
  await page.getByRole('heading', { name: 'Notifications', level: 1 }).waitFor({ state: 'visible', timeout });
  await L.waitFor(async () => !(await page.locator('#notif-tabpanel ul[aria-hidden="true"]').count()), { timeout, interval: 150, label: 'center loaded' }).catch(() => {});
  await page.waitForTimeout(500);
}
async function waitAdminReady(page, { timeout = 25000 } = {}) {
  await page.getByRole('heading', { name: 'Manage Notifications', level: 1 }).waitFor({ state: 'visible', timeout });
  await L.waitFor(async () => !(await page.locator('[aria-label="Loading notification log"]').count()), { timeout, interval: 150, label: 'admin log loaded' }).catch(() => {});
  await page.waitForTimeout(500);
}

function centerRow(page, title) {
  return page.locator('#notif-tabpanel li').filter({ hasText: title }).first();
}
function rowActivateButton(page, title) {
  return page.getByRole('button', { name: new RegExp('^' + escapeRe(title) + ',') }).first();
}
function rowDeleteButton(page, title) {
  return page.getByRole('button', { name: 'Delete notification: ' + title }).first();
}
function rowToggleButton(page, title, unread) {
  return page.getByRole('button', { name: (unread ? 'Mark as read: ' : 'Mark as unread: ') + title }).first();
}
function rowSelectCheckbox(page, title) {
  return page.getByRole('checkbox', { name: 'Select notification: ' + title }).first();
}
function escapeRe(s) { return String(s).replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&'); }

async function confirm(page, { confirmText = 'Delete' } = {}) {
  const dlg = confirmDialog(page);
  await dlg.waitFor({ state: 'visible', timeout: 8000 });
  await dlg.getByRole('button', { name: confirmText, exact: true }).click();
  await page.waitForTimeout(800);
}
async function cancelConfirm(page) {
  const dlg = confirmDialog(page);
  await dlg.waitFor({ state: 'visible', timeout: 8000 });
  await dlg.getByRole('button', { name: /^Cancel$/ }).click();
  await page.waitForTimeout(500);
}

async function waitToast(page, title, { timeout = 12000 } = {}) {
  try {
    return await L.waitFor(async () => {
      const all = await toasts(page).allInnerTexts();
      return all.find((t) => t.includes(title)) || false;
    }, { timeout, interval: 150, label: 'toast ' + title.slice(0, 40) });
  } catch (e) {
    const all = await toasts(page).allInnerTexts().catch(() => []);
    throw new L.AssertionError('toast for ' + JSON.stringify(title) + ' not found; visible toasts=' + JSON.stringify(all.map((t) => t.slice(0, 80))));
  }
}
async function expectNoToast(page, title, { hold = 2500 } = {}) {
  await page.waitForTimeout(hold);
  const all = await toasts(page).allInnerTexts();
  if (all.some((t) => t.includes(title))) throw new L.AssertionError('unexpected toast for ' + JSON.stringify(title) + '; toasts=' + JSON.stringify(all.map((t) => t.slice(0, 80))));
  return true;
}

/** Fast DB fixture insert (deterministic bulk for badge/pagination tests). */
function orgId() { return L.dbVal('select id from organizations order by created limit 1'); }
function insertNotifications(user, count, { type = 'SYSTEM', priority = 'NORMAL', titlePrefix = 'batch', actionUrl = null, message = 'Batch fixture' } = {}) {
  const org = orgId();
  const uid = L.userId(user);
  const prefix = F.title(titlePrefix + '-' + Math.random().toString(36).slice(2, 6));
  L.psql('insert into notifications (organization_id, user_id, type, title, message, priority, action_url) select ' + L.q(org) + ', ' + L.q(uid) + ', ' + L.q(type) + ", '" + prefix + "-' || g, " + L.q(message) + ', ' + L.q(priority) + ', ' + L.q(actionUrl) + ' from generate_series(1, ' + Number(count) + ') g');
  return prefix;
}
/** Create notifications through the real API (ordered, realistic timestamps). */
async function seedApi(user, specs) {
  const out = [];
  for (const spec of specs) {
    const res = await F.makeNotification(Object.assign({ to: user }, spec));
    if (res.status !== 201) throw new L.AssertionError('fixture send failed: ' + res.status + ' ' + JSON.stringify(res.body).slice(0, 200));
    out.push(res.body.data);
    await L.sleep(10);
  }
  return out;
}

async function apiUnread(role) { return Number((await L.api('/api/notifications/unread-count', { as: role })).body.count); }
async function apiById(role, id) { return L.api('/api/notifications/' + id, { as: role }); }
async function resetAllPrefs() {
  for (const role of ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE', 'EMPLOYEE2']) {
    try { await F.putPrefs(role, { mutedTypes: [], quietHours: null, toasts: true }); } catch (e) { /* best effort */ }
  }
}
/** Delete every notification this harness ever created (run namespace). */
function cleanupAllE2E() {
  const out = {};
  try { out.notifications = L.psql("delete from notifications where title like 'E2E-NT-%' returning id").length; } catch (e) { out.notificationsError = String(e.message || e); }
  try { out.announcements = L.psql("delete from announcements where title like 'E2E-NT-%' returning id").length; } catch (e) { out.announcementsError = String(e.message || e); }
  return out;
}

module.exports = {
  ROUTE, bell, panel, toastRegion, toasts, dialog, confirmDialog,
  parseUnreadFromAria, bellState, waitBellUnread, openBell, closeBell, panelRows, panelTitles, markAllReadBell,
  goHash, waitCenterReady, waitAdminReady,
  centerRow, rowActivateButton, rowDeleteButton, rowToggleButton, rowSelectCheckbox, escapeRe,
  confirm, cancelConfirm, waitToast, expectNoToast,
  orgId, insertNotifications, seedApi, apiUnread, apiById, resetAllPrefs, cleanupAllE2E,
};
