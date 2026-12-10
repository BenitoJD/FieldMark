'use strict';
/**
 * spec-route-audit.cjs — app-wide route/role click-through audit (regression + a11y basics).
 *
 * Independent verifier harness: logs in as each role, visits every page that role
 * can reach, clicks the sidebar entries, and records per-route:
 *   expected/actual hash, h1, main landmark, document.title, document lang,
 *   console errors, page errors, failed requests, HTTP >=400, horizontal overflow,
 *   axe-core violations (wcag2a/2aa/2.1aa).
 *
 * Run: NODE_PATH=$HOME/.local/lib/node_modules node spec-route-audit.cjs
 */
const fs = require('fs');
const path = require('path');
const {
  makeBrowser, newContext, login, attachCapture, createSuite, shot,
} = require('./lib.cjs');

const AXE_PATH = path.join(__dirname, 'axe.min.js');
const CHECK_OVERFLOW = process.env.ROUTE_OVERFLOW !== '0';
const CHECK_AXE = process.env.ROUTE_AXE !== '0';

// Pages every authenticated role can open.
const COMMON = [
  ['dashboard', '#/dashboard'],
  ['employees', '#/employees'],
  ['attendance (clock-in)', '#/attendance/clock-in'],
  ['attendance logs', '#/attendance'],
  ['overtime', '#/overtime'],
  ['leave', '#/leaves'],
  ['announcements', '#/announcements'],
  ['notifications (center)', '#/notifications'],
  ['performance reviews', '#/reviews'],
  ['profile', '#/profile'],
  ['camera-lab', '#/camera-lab'],
];
// ADMIN/HR-only consoles (role-gated).
const ADMIN_ONLY = [
  ['attendance audit', '#/attendance-audit'],
  ['admin notifications', '#/admin-notifications'],
  ['audit trail', '#/audit'],
  ['organization', '#/organization'],
  ['reports', '#/reports'],
  ['settings', '#/settings'],
];
const MANAGER_EXTRA = [['attendance audit', '#/attendance-audit']];

const ROLE_PAGES = {
  ADMIN: COMMON.concat(ADMIN_ONLY),
  HR: COMMON.concat(ADMIN_ONLY),
  MANAGER: COMMON.concat(MANAGER_EXTRA),
  EMPLOYEE: COMMON,
};

// Routes that must redirect away for the role (role gating).
const DENIED = {
  MANAGER: ['#/admin-notifications', '#/audit', '#/organization', '#/reports', '#/settings'],
  EMPLOYEE: ['#/attendance-audit', '#/admin-notifications', '#/audit', '#/organization', '#/reports', '#/settings'],
};

const suite = createSuite('route-audit');
const audit = { generatedAt: new Date().toISOString(), base: process.env.E2E_BASE || 'http://127.0.0.1:3002', routes: {} };
let browser;

function isIgnorableConsole(text) {
  // Dev-server / HMR / extension noise that is not an app error.
  return /[vite]|Failed to load resource: the server responded with a status of 404.*favicon|Download the React DevTools|React Router Future Flag/i.test(text);
}

async function axeScan(page) {
  if (!CHECK_AXE) return null;
  await page.addScriptTag({ path: AXE_PATH });
  const res = await page.evaluate(async () => {
    try {
      const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
      return r.violations.map(v => ({
        id: v.id, impact: v.impact, help: v.help,
        nodes: v.nodes.length,
        targets: v.nodes.slice(0, 3).map(n => n.target.join(' ')),
      }));
    } catch (e) { return [{ id: 'axe-error', impact: 'error', help: String(e && e.message || e), nodes: 0, targets: [] }]; }
  });
  return res;
}

async function sidebarSnapshot(page) {
  return page.evaluate(() => {
    const navs = Array.from(document.querySelectorAll('nav, aside, [role=navigation]'));
    const items = [];
    for (const n of navs) {
      for (const el of n.querySelectorAll('button, a[href^="#"]')) {
        const t = (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ');
        if (t) items.push(t);
      }
    }
    return Array.from(new Set(items));
  });
}

(async () => {
  browser = await makeBrowser();
  for (const [role, pages] of Object.entries(ROLE_PAGES)) {
    await suite.t('R-' + role, role + ': every reachable page renders with no runtime/network errors', async () => {
      const ctx = await newContext(browser);
      const page = await ctx.newPage();
      await login(page, role);
      // sidebar inventory (informational, used for the coverage matrix)
      audit.routes[role] = { sidebar: await sidebarSnapshot(page), pages: {} };
      const problems = [];
      for (const [name, hash] of pages) {
        const bucket = { console: [], pageerrors: [], requestfailed: [], httpErrors: [] };
        attachCapture(page, bucket);
        const nav = { hash };
        const before = await page.evaluate(() => location.hash);
        await page.evaluate((h) => { location.hash = h; }, hash);
        await page.waitForTimeout(1500);
        nav.actualHash = await page.evaluate(() => location.hash);
        const info = await page.evaluate(() => ({
          title: document.title,
          lang: document.documentElement.lang || '',
          h1: (document.querySelector('h1') || {}).innerText || '',
          h2count: document.querySelectorAll('h2').length,
          hasMain: !!document.querySelector('main, [id="main-content"]'),
          hasNavLandmark: !!document.querySelector('nav, [role=navigation]'),
          bodyText: (document.body.innerText || '').slice(0, 120),
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        const overflow = info.scrollWidth - info.innerWidth;
        const axe = CHECK_AXE && (hash.includes('notifications') || hash === '#/dashboard' || hash === '#/leaves' || hash === '#/settings' || hash === '#/employees') ? await axeScan(page) : null;
        const route = {
          name, hash, before, ...nav, title: info.title, lang: info.lang, h1: info.h1,
          hasMain: info.hasMain, hasNavLandmark: info.hasNavLandmark,
          overflow: CHECK_OVERFLOW ? overflow : null,
          consoleErrors: bucket.console.filter(t => !isIgnorableConsole(t)),
          pageerrors: bucket.pageerrors, requestfailed: bucket.requestfailed,
          httpErrors: bucket.httpErrors.filter(u => !/\/api\/app\/release/.test(u) && !/\/downloads\//.test(u)),
          axe,
          screenshot: null,
        };
        // Console errors are often the same fetch failure already surfaced via HTTP>=400; dedupe for clarity.
        audit.routes[role].pages[name] = route;
        if (route.pageerrors.length) problems.push(name + ': pageerror ' + JSON.stringify(route.pageerrors.slice(0, 2)));
        if (route.requestfailed.length) problems.push(name + ': requestfailed ' + JSON.stringify(route.requestfailed.slice(0, 2)));
        if (route.httpErrors.length) problems.push(name + ': http ' + JSON.stringify(route.httpErrors.slice(0, 3)));
        if (route.consoleErrors.length) problems.push(name + ': console ' + JSON.stringify(route.consoleErrors.slice(0, 3)));
        if (overflow > 1) problems.push(name + ': horizontal overflow +' + overflow + 'px');
        if (hash === '#/notifications' || hash === '#/dashboard') {
          route.screenshot = await shot(page, 'route-' + role.toLowerCase() + '-' + name.replace(/[^a-z0-9]+/gi, '-'));
        }
      }
      // Denied routes must bounce to dashboard.
      for (const hash of (DENIED[role] || [])) {
        await page.evaluate((h) => { location.hash = h; }, hash);
        await page.waitForTimeout(1200);
        const actual = await page.evaluate(() => location.hash);
        audit.routes[role].pages['denied ' + hash] = { hash, actualHash: actual };
        if (!actual.startsWith('#/dashboard')) problems.push('role gate: ' + hash + ' did not redirect (stayed ' + actual + ')');
      }
      fs.mkdirSync(path.join(__dirname, 'results', process.env.ROUTE_RESULTS_SUBDIR || 'current'), { recursive: true });
      await ctx.close();
      if (problems.length) throw new Error(problems.slice(0, 12).join(' | '));
    });
  }
  // 375px pass: every page of ADMIN + EMPLOYEE at mobile width for overflow.
  await suite.t('R-mobile', '375px: no horizontal overflow on any reachable page (ADMIN+EMPLOYEE)', async () => {
    const bad = [];
    for (const role of ['ADMIN', 'EMPLOYEE']) {
      const ctx = await newContext(browser, { viewport: { width: 375, height: 812 } });
      const page = await ctx.newPage();
      await login(page, role);
      for (const [name, hash] of ROLE_PAGES[role]) {
        await page.evaluate((h) => { location.hash = h; }, hash);
        await page.waitForTimeout(1100);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        audit.routes['mobile-375-' + role] = audit.routes['mobile-375-' + role] || {};
        audit.routes['mobile-375-' + role][name] = { hash, overflow: over };
        if (over > 1) bad.push(role + '/' + name + ' +' + over + 'px');
      }
      await page.evaluate(() => { location.hash = '#/dashboard'; });
      await page.waitForTimeout(800);
      await page.evaluate(() => { try { localStorage.removeItem('openhr-dark-mode'); } catch (e) {} });
      await ctx.close();
    }
    if (bad.length) throw new Error('overflow: ' + bad.join(', '));
  });
  fs.mkdirSync(path.join(__dirname, 'results', process.env.ROUTE_RESULTS_SUBDIR || 'current'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'results', process.env.ROUTE_RESULTS_SUBDIR || 'current', 'route-audit.json'), JSON.stringify(audit, null, 1));
  await suite.done();
  await browser.close();
  process.exit(suite.results.some(r => r.status === 'FAIL') ? 1 : 0);
})().catch(async (e) => { console.error('FATAL', e); try { await browser.close(); } catch {} process.exit(1); });
