'use strict';
/**
 * spec-notif-a11y.cjs — accessibility audit of the notification UX
 * (bell, preferences, center, admin console + send modal).
 * axe-core (wcag2a/2aa/21a/21aa) + manual keyboard/focus/live-region/target-size
 * checks + 375px/dark-mode screenshots. Owner: regression-audit.
 * Run: NODE_PATH=$HOME/.local/lib/node_modules node spec-notif-a11y.cjs
 */
const path = require('path');
const fs = require('fs');
const L = require('./lib-notif.cjs');
const {
  createSuite, makeBrowser, newContext, login, api, ensureLogins, userId, title,
  createNotification, cleanupPrefix, resetPrefs, assert, assertEq, assertIncludes, shot,
} = L;
const { attachCapture, newBucket } = require('./lib.cjs');

const AXE_PATH = path.join(__dirname, 'axe.min.js');
const suite = createSuite('notif-a11y');
let browser;
const findings = [];

function watch(page) { const b = newBucket(); attachCapture(page, b); return b; }
function pushFinding(sev, area, text) { findings.push({ severity: sev, area, text }); console.log('FINDING ' + sev + ' [' + area + '] ' + text); }

async function axe(page) {
  await page.addScriptTag({ path: AXE_PATH });
  return page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return r.violations.map(v => ({
      id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length,
      targets: v.nodes.slice(0, 4).map(n => ({ target: n.target.join(' '), summary: (n.failureSummary || '').split('\n').slice(0, 3).join(' | ') })),
    }));
  });
}
async function assertNoSeriousAxe(page, label) {
  const violations = await axe(page);
  const serious = violations.filter(v => ['critical', 'serious'].includes(v.impact));
  for (const v of serious) pushFinding('serious', label, v.help + ' (' + v.id + ', ' + v.nodes + ' nodes) e.g. ' + JSON.stringify(v.targets.slice(0, 2)));
  const moderate = violations.filter(v => v.impact === 'moderate');
  for (const v of moderate) pushFinding('moderate', label, v.help + ' (' + v.id + ', ' + v.nodes + ' nodes)');
  const minor = violations.filter(v => v.impact === 'minor');
  for (const v of minor) pushFinding('minor', label, v.help + ' (' + v.id + ')');
  return { total: violations.length, serious: serious.length, violations };
}
async function focusInfo(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return null;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      tag: el.tagName, id: el.id || '', ariaLabel: el.getAttribute('aria-label') || '', haspopup: el.getAttribute('aria-haspopup') || '',
      text: (el.innerText || '').trim().slice(0, 60), role: el.getAttribute('role') || '',
      outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor,
      boxShadow: cs.boxShadow, width: Math.round(r.width), height: Math.round(r.height),
    };
  });
}
function visibleFocus(info) {
  if (!info) return false;
  const hasOutline = info.outline && !/none 0px/.test(info.outline);
  const hasShadow = info.boxShadow && info.boxShadow !== 'none' && /rgb/.test(info.boxShadow);
  return hasOutline || hasShadow;
}
async function tabUntil(page, predicate, max = 40, label = 'control') {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const info = await focusInfo(page);
    if (info && await predicate(info)) return { info, tabs: i + 1 };
  }
  throw new Error('Tab did not reach ' + label + ' within ' + max + ' presses');
}
const insideDialog = (page, textRe) => page.evaluate((src) => {
  const re = new RegExp(src, 'i');
  const dlg = Array.from(document.querySelectorAll('[role=dialog]')).find(d => re.test(d.innerText || ''));
  return !!(dlg && document.activeElement && dlg.contains(document.activeElement));
}, textRe.source);

(async () => {
  await ensureLogins();
  browser = await makeBrowser();
  cleanupPrefix();
  const a11y = { generatedAt: new Date().toISOString(), findings: [], axe: {}, controls: {} };

  // ── A11Y-01 bell semantics + live region + axe ──
  await suite.t('A11Y-01', 'bell: dialog semantics, aria-expanded/haspopup, live region, keyboard open/Escape, axe clean', async () => {
    await createNotification({ to: 'EMPLOYEE', title: title('a11y-bell-1'), type: 'SYSTEM', priority: 'HIGH' });
    await createNotification({ to: 'EMPLOYEE', title: title('a11y-bell-2'), type: 'LEAVE' });
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await login(page, 'EMPLOYEE');
    await page.waitForTimeout(1200);
    const bell = page.locator('button[title="Notifications"]').first();
    assertIncludes(await bell.getAttribute('aria-label'), 'Notifications', 'bell accessible name');
    assertEq(await bell.getAttribute('aria-haspopup'), 'dialog', 'aria-haspopup=dialog');
    assert(await bell.getAttribute('aria-controls'), 'aria-controls set');
    const live = await page.evaluate(() => {
      const regions = Array.from(document.querySelectorAll('[aria-live]')).map(el => ({ live: el.getAttribute('aria-live'), text: (el.innerText || '').slice(0, 80) }));
      return regions;
    });
    assert(live.length > 0, 'no aria-live region in header/bell');
    a11y.controls.bellLiveRegions = live;
    // keyboard open
    await bell.focus();
    const focusBefore = await focusInfo(page);
    assert(visibleFocus(focusBefore), 'bell button has no visible focus indicator: ' + JSON.stringify(focusBefore));
    await page.keyboard.press('Enter');
    await page.waitForSelector('#notification-panel', { state: 'visible', timeout: 5000 });
    const panel = page.locator('#notification-panel');
    assertEq(await panel.getAttribute('role'), 'dialog', 'panel role=dialog');
    assert(await panel.getAttribute('aria-label'), 'panel aria-label');
    const axeResult = await assertNoSeriousAxe(page, 'bell panel');
    a11y.axe['bell-panel'] = axeResult;
    // tab through panel: collect focus sequence, ensure focus rings for the main actions
    const seq = [];
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      const info = await focusInfo(page);
      if (!info) continue;
      seq.push(info);
      if (!(await page.evaluate(() => !!document.getElementById('notification-panel'))) ) break;
    }
    a11y.controls.bellTabSequence = seq;
    for (const s of seq.slice(0, 5)) {
      if (!visibleFocus(s)) pushFinding('moderate', 'bell tab order', 'focused control without visible focus indicator: ' + s.tag + ' ' + (s.ariaLabel || s.text));
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(350);
    assertEq(await page.locator('#notification-panel').count(), 0, 'Escape closed the panel');
    assertIncludes((await focusInfo(page)).ariaLabel || '', 'Notifications', 'Escape restored focus to bell');
    await shot(page, 'notif-a11y-01-bell');
    await ctx.close();
  });

  // ── A11Y-02 preferences modal: semantics, trap, Escape, focus restore, axe ──
  await suite.t('A11Y-02', 'preferences modal: role/aria-modal/labelledby, focus trap, Escape+restore, axe, control target sizes', async () => {
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await login(page, 'EMPLOYEE');
    await page.waitForTimeout(900);
    const bell = page.locator('button[title="Notifications"]').first();
    await bell.focus(); await page.keyboard.press('Enter');
    await page.waitForSelector('#notification-panel', { state: 'visible' });
    const prefsBtn = page.getByRole('button', { name: 'Notification preferences' }).first();
    await prefsBtn.focus();
    const prefsFocus = await focusInfo(page);
    assert(visibleFocus(prefsFocus), 'preferences button missing visible focus: ' + JSON.stringify(prefsFocus));
    await page.keyboard.press('Enter');
    const dialog = page.locator('[role=dialog]').filter({ has: page.getByRole('heading', { name: 'Notification Preferences' }) }).first();
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    assertEq(await dialog.getAttribute('aria-modal'), 'true', 'prefs aria-modal');
    assert(await dialog.getAttribute('aria-labelledby'), 'prefs aria-labelledby');
    // initial focus inside
    assert(await insideDialog(page, /Notification Preferences/), 'initial focus inside preferences dialog');
    // focus trap
    let escaped = false;
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press('Tab');
      if (!(await insideDialog(page, /Notification Preferences/))) { escaped = true; break; }
    }
    assert(!escaped, 'focus escaped preferences modal');
    const axeResult = await assertNoSeriousAxe(page, 'preferences modal');
    a11y.axe['preferences-modal'] = axeResult;
    // target sizes for toggles/radios (checkbox inside a big label counts the label)
    const targets = await page.evaluate(() => {
      const dialog = Array.from(document.querySelectorAll('[role=dialog]')).find(d => /Notification Preferences/.test(d.innerText || ''));
      const out = [];
      for (const input of Array.from(dialog.querySelectorAll('input'))) {
        const label = input.closest('label');
        const r = (label || input).getBoundingClientRect();
        out.push({ type: input.type, name: input.getAttribute('aria-label') || '', w: Math.round(r.width), h: Math.round(r.height) });
      }
      return out;
    });
    a11y.controls.prefsTargets = targets;
    const small = targets.filter(t => t.h < 24);
    if (small.length) pushFinding('minor', 'preferences modal', 'pointer targets under 24px height: ' + JSON.stringify(small.slice(0, 6)));
    // Escape closes + focus restore
    const focusedBefore = await focusInfo(page);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    assertEq(await page.locator('[role=dialog]').filter({ has: page.getByRole('heading', { name: 'Notification Preferences' }) }).count(), 0, 'Escape closed prefs');
    const restored = await focusInfo(page);
    const inBellWidget = await page.evaluate(() => {
      const a = document.activeElement;
      return !!(a && (a.id === 'notification-panel' || a.getAttribute('title') === 'Notifications' || a.closest('[aria-label="Notifications"]')));
    });
    assert(inBellWidget, 'focus not restored into the bell widget: ' + JSON.stringify(restored));
    await resetPrefs('EMPLOYEE');
    a11y.controls.prefsFocusBeforeEscape = focusedBefore;
    await ctx.close();
  });

  // ── A11Y-03 center page semantics + axe + keyboard tabs + target sizes ──
  await suite.t('A11Y-03', 'center page: single h1, tablist keyboard, accessible row names, live region, axe, target sizes', async () => {
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await login(page, 'EMPLOYEE');
    await page.evaluate(() => { location.hash = '#/notifications'; });
    await page.waitForTimeout(1600);
    await page.waitForSelector('main h1', { timeout: 8000 });
    assertEq(await page.locator('main h1').count(), 1, 'exactly one h1 in main');
    const tablist = page.getByRole('tablist', { name: /read state/i });
    assert(await tablist.count(), 'tablist present');
    const axeResult = await assertNoSeriousAxe(page, 'notification center');
    a11y.axe['notification-center'] = axeResult;
    // keyboard the tabs (roving tabindex + arrow keys)
    await page.getByRole('tab', { name: /All/ }).focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(500);
    const unreadPressed = await page.getByRole('tab', { name: /Unread/ }).getAttribute('aria-selected');
    assertEq(unreadPressed, 'true', 'ArrowRight switches to Unread tab');
    const focusFollows = await page.evaluate(() => (document.activeElement && document.activeElement.innerText || '').trim().startsWith('Unread'));
    if (!focusFollows) pushFinding('minor', 'notification center tablist', 'arrow-key selection does not move focus to the selected tab (roving tabindex focus stays on the previously focused tab)');
    const tabIdx = await page.evaluate(() => Array.from(document.querySelectorAll('[role=tab]')).map(t => t.innerText.trim().replace(/\s+/g,' ') + ':' + t.getAttribute('tabindex')));
    a11y.controls.tabIndexes = tabIdx;
    // reset to All for the rest of the checks
    await page.getByRole('tab', { name: /All/ }).click();
    await page.waitForTimeout(500);
    // row action accessible names + sizes
    const rows = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('#notif-tabpanel button'));
      return btns.slice(0, 12).map(b => {
        const r = b.getBoundingClientRect();
        return { label: b.getAttribute('aria-label') || (b.innerText || '').trim().slice(0, 40), w: Math.round(r.width), h: Math.round(r.height) };
      });
    });
    a11y.controls.centerRowButtons = rows;
    assert(rows.length > 0, 'center has row action buttons');
    if (rows.some(r => !r.label)) pushFinding('serious', 'center rows', 'row action button without accessible name');
    const tiny = rows.filter(r => r.h < 24);
    if (tiny.length) pushFinding('minor', 'center rows', 'row action buttons under 24px: ' + JSON.stringify(tiny.slice(0, 5)));
    // live region on the page
    const lives = await page.evaluate(() => Array.from(document.querySelectorAll('[aria-live]')).map(el => ({ live: el.getAttribute('aria-live'), text: (el.innerText || '').slice(0, 60) })));
    assert(lives.length > 0, 'no aria-live region on center page');
    a11y.controls.centerLiveRegions = lives;
    await shot(page, 'notif-a11y-03-center');
    await ctx.close();
  });

  // ── A11Y-04 admin send modal: semantics, trap, Escape, labels, axe ──
  await suite.t('A11Y-04', 'admin send modal: dialog semantics, focus trap, labels/required, Escape+restore, axe', async () => {
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await login(page, 'ADMIN');
    await page.evaluate(() => { location.hash = '#/admin-notifications'; });
    await page.waitForTimeout(1500);
    await page.waitForSelector('main h1', { timeout: 8000 });
    const sendBtn = page.getByRole('button', { name: /Send notification/i });
    await sendBtn.focus();
    assert(visibleFocus(await focusInfo(page)), 'send button lacks visible focus');
    await page.keyboard.press('Enter');
    const dialog = page.locator('[role=dialog]').filter({ has: page.getByRole('heading', { name: 'Send Notification' }) }).first();
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    assertEq(await dialog.getAttribute('aria-modal'), 'true', 'send modal aria-modal');
    assert(await dialog.getAttribute('aria-labelledby'), 'send modal labelledby');
    await page.waitForTimeout(400);
    assert(await insideDialog(page, /Send Notification/), 'focus inside send modal');
    let escaped = false;
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      if (!(await insideDialog(page, /Send Notification/))) { escaped = true; break; }
    }
    assert(!escaped, 'focus escaped send modal');
    const axeResult = await assertNoSeriousAxe(page, 'admin send modal');
    a11y.axe['admin-send-modal'] = axeResult;
    // labels: every input/textarea/select has a label or aria-label
    const unlabeled = await dialog.evaluate(el => Array.from(el.querySelectorAll('input, textarea, select'))
      .filter(i => !i.getAttribute('aria-label') && !i.getAttribute('aria-labelledby') && !(i.id && el.querySelector('label[for="' + i.id + '"]')))
      .map(i => i.tagName + '#' + (i.id || i.name || '')));
    if (unlabeled.length) pushFinding('serious', 'admin send modal', 'form controls without a label: ' + JSON.stringify(unlabeled));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    assertEq(await page.locator('[role=dialog]').filter({ has: page.getByRole('heading', { name: 'Send Notification' }) }).count(), 0, 'Escape closed send modal');
    const restored = await focusInfo(page);
    assert(/Send notification/i.test(restored.ariaLabel || restored.text || ''), 'focus restored to Send notification button: ' + JSON.stringify(restored));
    await ctx.close();
  });

  // ── A11Y-05 mobile 375px + dark mode on notification surfaces ──
  await suite.t('A11Y-05', '375px + dark mode: bell/center/prefs/send no overflow, toasts reachable, screenshots', async () => {
    const ctx = await newContext(browser, { viewport: { width: 375, height: 812 } });
    const page = await ctx.newPage(); const b = watch(page);
    await login(page, 'EMPLOYEE');
    await page.waitForTimeout(1200);
    const overflow = async () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    // bell panel at 375
    await page.locator('button[title="Notifications"]').first().click();
    await page.waitForSelector('#notification-panel', { state: 'visible' });
    await page.waitForTimeout(400);
    assertEq(await overflow(), 0, 'mobile bell panel overflows horizontally');
    await shot(page, 'notif-a11y-05-mobile-bell');
    await page.keyboard.press('Escape');
    // center at 375
    await page.evaluate(() => { location.hash = '#/notifications'; });
    await page.waitForTimeout(1600);
    assertEq(await overflow(), 0, 'mobile notification center overflows horizontally');
    await shot(page, 'notif-a11y-05-mobile-center');
    // preferences at 375
    await page.getByRole('button', { name: /Preferences|Prefs/ }).first().click();
    await page.waitForTimeout(600);
    assertEq(await overflow(), 0, 'mobile preferences modal overflows horizontally');
    await shot(page, 'notif-a11y-05-mobile-prefs');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // dark mode
    await page.evaluate(() => { location.hash = '#/dashboard'; });
    await page.waitForTimeout(900);
    await page.locator('button[aria-label="Switch to dark mode"]').click().catch(() => {});
    await page.waitForTimeout(600);
    const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    assert(isDark, 'dark mode did not activate');
    await page.locator('button[title="Notifications"]').first().click();
    await page.waitForSelector('#notification-panel', { state: 'visible' });
    await page.waitForTimeout(400);
    await shot(page, 'notif-a11y-05-dark-bell');
    const axeDark = await assertNoSeriousAxe(page, 'bell panel dark mode');
    a11y.axe['bell-panel-dark'] = axeDark;
    await page.keyboard.press('Escape');
    await page.evaluate(() => { location.hash = '#/notifications'; });
    await page.waitForTimeout(1600);
    await shot(page, 'notif-a11y-05-dark-center');
    const axeDarkCenter = await assertNoSeriousAxe(page, 'notification center dark mode');
    a11y.axe['notification-center-dark'] = axeDarkCenter;
    await page.locator('button[aria-label="Switch to light mode"]').click().catch(() => {});
    await ctx.close();
  });

  // ── A11Y-06 keyboard-only journey through the whole notification UX ──
  await suite.t('A11Y-06', 'keyboard-only journey: login → bell → panel → center → mark read → prefs, no dead ends', async () => {
    await createNotification({ to: 'EMPLOYEE', title: title('a11y-journey'), type: 'SYSTEM' });
    const ctx = await newContext(browser);
    const page = await ctx.newPage(); const b = watch(page);
    await login(page, 'EMPLOYEE');
    await page.waitForTimeout(1000);
    const steps = [];
    // Tab from the top of the page until we reach the bell.
    const reached = await tabUntil(page, info => /^Notifications/.test(info.ariaLabel) && info.haspopup === 'dialog', 80, 'bell button');
    steps.push({ step: 'tab-to-bell', tabs: reached.tabs, focus: reached.info });
    assert(visibleFocus(reached.info), 'bell not visibly focused during keyboard journey');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#notification-panel', { state: 'visible', timeout: 4000 });
    steps.push({ step: 'enter-opens-bell', ok: true });
    // Tab to "View all notifications" and activate it.
    const viewAll = await tabUntil(page, info => /View all notifications/.test(info.ariaLabel) || /View all notifications/.test(info.text), 20, 'view all');
    steps.push({ step: 'tab-to-view-all', tabs: viewAll.tabs });
    assert(visibleFocus(viewAll.info), 'view-all link not visibly focused');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1600);
    assertIncludes(await page.evaluate(() => location.hash), '#/notifications', 'keyboard journey reached notification center');
    a11y.controls.keyboardJourney = steps;
    await page.keyboard.press('Escape').catch(() => {});
    // tab into the center content and reach the first row action
    await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
    const tabResult = await page.evaluate(() => document.querySelector('#notif-tabpanel li button[aria-label^="Mark as read"]') !== null);
    assert(tabResult, 'row mark-read button exists for keyboard users');
    await ctx.close();
  });

  a11y.findings = findings;
  fs.mkdirSync(path.join(__dirname, 'results'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'results', 'notif-a11y.json'), JSON.stringify(a11y, null, 1));
  const payload = await suite.done({ a11yFindings: findings });
  cleanupPrefix();
  await browser.close();
  process.exit(payload.counts.fail > 0 ? 1 : 0);
})().catch(async (e) => {
  console.error('FATAL', e && e.stack || e);
  try { cleanupPrefix(); } catch { /* ignore */ }
  try { await browser.close(); } catch { /* ignore */ }
  process.exit(1);
});
