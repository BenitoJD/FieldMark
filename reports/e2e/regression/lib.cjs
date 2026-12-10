'use strict';
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:3002';
const API = process.env.E2E_API || 'http://127.0.0.1:8082';
const CREDS = {
  ADMIN: ['admin@gracewood.example', 'gracewood123'],
  HR: ['priya@gw.demo', 'gracewood123'],
  MANAGER: ['deepa@gw.demo', 'gracewood123'],
  EMPLOYEE: ['arjun@gw.demo', 'gracewood123'],
  EMPLOYEE2: ['kavya@gw.demo', 'gracewood123'],
};
const ROUTES = {
  dashboard: '#/dashboard', profile: '#/profile', employees: '#/employees',
  'attendance (clock-in)': '#/attendance/clock-in', 'attendance (logs)': '#/attendance',
  'attendance-audit': '#/attendance-audit', leave: '#/leaves', announcements: '#/announcements',
  'admin-notifications': '#/admin-notifications', reviews: '#/reviews', settings: '#/settings',
  reports: '#/reports', organization: '#/organization',
};
const RESULTS_DIR = process.env.E2E_RESULTS || path.join(__dirname, 'results');
const SCREENS_DIR = process.env.E2E_SCREENS || path.join(__dirname, 'screens');

function makeBrowser() {
  return chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
}
async function newContext(browser, opts = {}) {
  const ctx = await browser.newContext({
    viewport: opts.viewport || { width: 1440, height: 900 },
    colorScheme: opts.colorScheme || 'light',
    permissions: opts.permissions || [],
    extraHTTPHeaders: opts.extraHTTPHeaders || undefined,
    acceptDownloads: true,
  });
  if (opts.geolocation) await ctx.setGeolocation(opts.geolocation);
  return ctx;
}
async function login(page, role) {
  const [email, password] = CREDS[role];
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await Promise.all([
    page.waitForFunction(() => location.hash.startsWith('#/dashboard'), null, { timeout: 20000 }),
    page.click('button[type=submit]'),
  ]);
  await page.waitForTimeout(1200);
}
async function gotoRoute(page, name) {
  const hash = ROUTES[name] || name;
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForTimeout(1400);
}
function attachCapture(page, bucket) {
  page.on('console', (m) => { if (m.type() === 'error') bucket.console.push(m.text()); });
  page.on('pageerror', (e) => bucket.pageerrors.push(e.message));
  page.on('requestfailed', (r) => bucket.requestfailed.push(r.url() + ' :: ' + ((r.failure() || {}).errorText || '')));
  page.on('response', (r) => { if (r.status() >= 400) bucket.httpErrors.push(r.status() + ' ' + r.request().method() + ' ' + r.url()); });
}
function newBucket() { return { console: [], pageerrors: [], requestfailed: [], httpErrors: [] }; }
async function shot(page, name) {
  fs.mkdirSync(SCREENS_DIR, { recursive: true });
  const p = path.join(SCREENS_DIR, name + '.png');
  await page.screenshot({ path: p, fullPage: false });
  return p;
}

// ── assertions ─────────────────────────────────────────────────────────────
class AssertionError extends Error {}
function assert(cond, msg) { if (!cond) throw new AssertionError(msg); }
function assertEq(actual, expected, msg) { if (actual !== expected) throw new AssertionError((msg || 'value mismatch') + ' — expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); }
function assertIncludes(haystack, needle, msg) { if (!String(haystack).includes(needle)) throw new AssertionError((msg || 'missing text') + ' — expected to include ' + JSON.stringify(needle) + ' in ' + JSON.stringify(String(haystack).slice(0, 300))); }

// ── runner ─────────────────────────────────────────────────────────────────
function createSuite(name, opts = {}) {
  const results = [];
  const started = Date.now();
  const suite = {
    name, results,
    async t(id, title, fn) {
      if (process.env.ONLY && !new RegExp(process.env.ONLY).test(id + ' ' + title)) return;
      const t0 = Date.now();
      try {
        await fn();
        results.push({ id, title, status: 'PASS', ms: Date.now() - t0 });
        console.log('PASS  ' + id.padEnd(6) + ' ' + title);
      } catch (e) {
        const err = e && e.message ? e.message : String(e);
        results.push({ id, title, status: 'FAIL', ms: Date.now() - t0, error: err, stack: e && e.stack ? String(e.stack).slice(0, 1200) : undefined });
        console.log('FAIL  ' + id.padEnd(6) + ' ' + title + '  ::  ' + err.slice(0, 400));
      }
    },
    async done(extra = {}) {
      fs.mkdirSync(RESULTS_DIR, { recursive: true });
      const file = path.join(RESULTS_DIR, 'results-' + name + (process.env.ONLY ? '-partial' : '') + '.json');
      const payload = { suite: name, startedAt: new Date(started).toISOString(), durationMs: Date.now() - started, counts: { total: results.length, pass: results.filter(r => r.status === 'PASS').length, fail: results.filter(r => r.status === 'FAIL').length }, results, ...extra };
      fs.writeFileSync(file, JSON.stringify(payload, null, 1));
      console.log('\n== ' + name + ': ' + payload.counts.pass + '/' + payload.counts.total + ' passed, ' + payload.counts.fail + ' failed; ' + Math.round(payload.durationMs / 1000) + 's -> ' + file);
      return payload;
    },
  };
  return suite;
}

async function visible(page, text, timeout = 5000) {
  const loc = page.getByText(text, { exact: false }).first();
  await loc.waitFor({ state: 'visible', timeout });
  return loc;
}
async function waitToast(page, text, timeout = 6000) {
  const loc = page.getByText(text, { exact: false }).last();
  await loc.waitFor({ state: 'visible', timeout });
  return loc;
}
async function apiLogin(role, base = API) {
  const [email, password] = CREDS[role];
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const body = await res.json();
  assert(res.ok, 'api login failed: ' + res.status + ' ' + JSON.stringify(body).slice(0, 200));
  return body.accessToken;
}
async function apiJson(pathname, { method = 'GET', token, body, base = API } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + pathname, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch { /* non-json */ }
  return { status: res.status, ok: res.ok, body: json };
}
let uniqueCounter = Date.now() % 100000;
function unique(prefix) { uniqueCounter++; return prefix + '-' + uniqueCounter; }

module.exports = { chromium, BASE, API, CREDS, ROUTES, RESULTS_DIR, SCREENS_DIR, makeBrowser, newContext, login, gotoRoute, attachCapture, newBucket, shot, assert, assertEq, assertIncludes, createSuite, visible, waitToast, apiLogin, apiJson, unique };
