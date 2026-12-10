'use strict';
/**
 * reports/e2e/notifications/lib.cjs — shared harness for the notification
 * platform E2E suite (task-2, owner e2e-notifications).
 *
 * Independent verifier harness: browser (Playwright/Chromium), HTTP API
 * (fetch), Postgres (psql), SSE (fetch stream + AbortController).
 * No application code is imported here.
 */
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ── constants ────────────────────────────────────────────────────────────────
const DIR = __dirname;                                   // reports/e2e/notifications
const ROOT = path.resolve(DIR, '..', '..', '..');        // repo root
const SCREENS_DIR = path.join(DIR, 'screens');
const RESULTS_DIR = DIR;
const DB = process.env.E2E_DB || 'fieldmark_e2e';
const BASE = process.env.E2E_BASE || 'http://localhost:3001';
const API = process.env.E2E_API || 'http://127.0.0.1:8081';
const RUN_ID = (process.env.E2E_RUN_ID || (new Date().toISOString().replace(/[-:T]/g, '').slice(4, 14) + '-' + crypto.randomBytes(2).toString('hex')));
const PREFIX = 'E2E-NT-' + RUN_ID + '-';
const ADMIN = 'admin@gracewood.example';
const PASSWORD = 'gracewood123';
const ROLES = {
  ADMIN: ADMIN,
  HR: 'priya@gw.demo',
  MANAGER: 'deepa@gw.demo',
  EMPLOYEE: 'arjun@gw.demo',
  EMPLOYEE2: 'kavya@gw.demo',
};
const ROLE_EMAILS = { ADMIN, HR: ROLES.HR, MANAGER: ROLES.MANAGER, EMPLOYEE: ROLES.EMPLOYEE, EMPLOYEE2: ROLES.EMPLOYEE2 };
const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];
const TYPES = ['ANNOUNCEMENT', 'LEAVE', 'ATTENDANCE', 'REVIEW', 'SYSTEM', 'NEW_REGISTRATION', 'UPGRADE_REQUEST'];
const DEFAULT_VIEWPORT = { width: 1440, height: 900 };

// ── tiny utils ───────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function uniq(prefix) { return PREFIX + (prefix || 'x'); }
function escapeLike(s) { return String(s).replace(/[%_\\]/g, (m) => '\\' + m); }
function nowIso() { return new Date().toISOString(); }
function safeName(s) { return String(s).replace(/[^a-zA-Z0-9_.-]+/g, '_').slice(0, 90); }

class AssertionError extends Error { constructor(msg) { super(msg); this.name = 'AssertionError'; } }
function assert(cond, msg) { if (!cond) throw new AssertionError(msg || 'assertion failed'); }
function assertEq(actual, expected, msg) {
  if (actual !== expected) throw new AssertionError((msg || 'value mismatch') + ' — expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
}
function assertNotEq(actual, expected, msg) {
  if (actual === expected) throw new AssertionError((msg || 'values should differ') + ' — both ' + JSON.stringify(actual));
}
function assertDeepEq(actual, expected, msg) {
  const a = JSON.stringify(actual); const b = JSON.stringify(expected);
  if (a !== b) throw new AssertionError((msg || 'deep mismatch') + ' — expected ' + b + ', got ' + a);
}
function assertIncludes(haystack, needle, msg) {
  if (!String(haystack).includes(needle)) throw new AssertionError((msg || 'missing text') + ' — expected ' + JSON.stringify(needle) + ' in ' + JSON.stringify(String(haystack).slice(0, 400)));
}
function assertNotIncludes(haystack, needle, msg) {
  if (String(haystack).includes(needle)) throw new AssertionError((msg || 'unexpected text') + ' — did not expect ' + JSON.stringify(needle) + ' in ' + JSON.stringify(String(haystack).slice(0, 400)));
}
function assertMatch(str, re, msg) { if (!re.test(String(str))) throw new AssertionError((msg || 'pattern mismatch') + ' — ' + JSON.stringify(String(str).slice(0, 300)) + ' !~ ' + re); }
function assertStatus(res, expected, msg) {
  if (res.status !== expected) throw new AssertionError((msg || 'HTTP status') + ' — expected ' + expected + ', got ' + res.status + ' ' + JSON.stringify(res.body !== undefined ? res.body : res.text || '').slice(0, 400));
}
function assertArray(v, msg) { if (!Array.isArray(v)) throw new AssertionError((msg || 'expected array') + ' — got ' + JSON.stringify(v).slice(0, 200)); }
function assertNumber(v, msg) { if (typeof v !== 'number' || Number.isNaN(v)) throw new AssertionError((msg || 'expected number') + ' — got ' + JSON.stringify(v)); }

async function waitFor(fn, { timeout = 10000, interval = 150, label = 'condition' } = {}) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; last = v; } catch (e) { last = e && e.message ? e.message : String(e); }
    await sleep(interval);
  }
  throw new AssertionError('waitFor timed out after ' + timeout + 'ms (' + label + '); last=' + JSON.stringify(last).slice(0, 300));
}

// ── psql / database ──────────────────────────────────────────────────────────
function psqlRaw(sql, db = DB) {
  return execFileSync('psql', ['-X', '-q', '-t', '-A', '-F', '|', db, '-c', sql], { encoding: 'utf8', timeout: 30000 });
}
function psql(sql, db = DB) {
  return psqlRaw(sql, db).split('\n').map((s) => s.trim()).filter(Boolean);
}
function dbRows(sql, db = DB) { return psql(sql, db).map((line) => line.split('|')); }
function dbVal(sql, db = DB) { const r = psql(sql, db); return r.length ? r[0] : null; }
function dbCount(table, where, db = DB) { return Number(dbVal('select count(*) from ' + table + (where ? ' where ' + where : ''), db)); }
function q(v) { if (v === null || v === undefined) return 'null'; return "'" + String(v).replace(/'/g, "''") + "'"; }
async function dbWait(sql, pred, { timeout = 10000, interval = 200, label = 'db condition' } = {}) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < timeout) {
    last = dbVal(sql);
    if (pred(last)) return last;
    await sleep(interval);
  }
  throw new AssertionError('dbWait timed out after ' + timeout + 'ms (' + label + '); last=' + JSON.stringify(last));
}
/** Best-effort cleanup of everything this run created (title prefix). */
function cleanupPrefix(prefix = PREFIX) {
  const like = q(prefix + '%');
  const out = { notifications: 0, settings: 0, announcements: 0, errors: [] };
  const attempts = [
    ['delete from notifications where title like ' + like + ' returning id', 'notifications'],
    ['delete from announcements where title like ' + like + ' returning id', 'announcements'],
    ['delete from settings where key like ' + q('user_notif_prefs_%') + " and value::text like '%" + prefix.replace(/'/g, "''") + "%' returning key", 'settings'],
  ];
  for (const [sql, key] of attempts) {
    try { out[key] = psql(sql).length; } catch (e) { out.errors.push(String(e.message || e).slice(0, 200)); }
  }
  return out;
}

// ── user ids / tokens ────────────────────────────────────────────────────────
let usersCache = null;
function users() {
  if (usersCache) return usersCache;
  const rows = dbRows("select email, id, role from profiles where email in (" + Object.values(ROLES).map(q).join(',') + ')');
  const map = {};
  for (const [email, id, role] of rows) map[email] = { id, role };
  usersCache = map;
  return map;
}
function userId(roleOrEmail) {
  const email = ROLE_EMAILS[roleOrEmail] || roleOrEmail;
  const u = users()[email];
  if (!u) throw new Error('E2E user not found in DB: ' + email);
  return u.id;
}
function userRoleOf(roleOrEmail) {
  const email = ROLE_EMAILS[roleOrEmail] || roleOrEmail;
  const u = users()[email];
  return u ? u.role : null;
}

const tokenCache = new Map();
async function apiLogin(roleOrEmail = 'ADMIN') {
  const email = ROLE_EMAILS[roleOrEmail] || roleOrEmail;
  if (tokenCache.has(email)) return tokenCache.get(email);
  const res = await fetch(API + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new AssertionError('login failed for ' + email + ': ' + res.status + ' ' + JSON.stringify(body).slice(0, 200));
  tokenCache.set(email, body.accessToken);
  return body.accessToken;
}
async function token(roleOrEmail) { return apiLogin(roleOrEmail); }

/**
 * api(path, {method, as, token, body, headers, base}) -> {status, ok, body, text, headers}
 * 'as' = role name or email; omitted => no auth header (for 401 matrix).
 */
async function api(pathname, { method = 'GET', as, token: explicitToken, body, headers: extra = {}, base = API } = {}) {
  const headers = Object.assign({}, extra);
  let tok = explicitToken;
  if (as) tok = await apiLogin(as);
  if (tok) headers.Authorization = 'Bearer ' + tok;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(base + pathname, { method, headers, body: payload });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch (e) { /* non-json */ }
  return { status: res.status, ok: res.ok, body: parsed, text, headers: res.headers };
}
/** Convenience: API call as a role. */
async function apiAs(role, pathname, opts = {}) { return api(pathname, Object.assign({ as: role }, opts)); }

// ── SSE reader (fetch + ReadableStream + AbortController) ────────────────────
/**
 * openSSE({ token, path }) -> handle
 *  handle.events   array of {event, data (parsed json or raw), raw, at}
 *  handle.comments array of keepalive comment lines
 *  handle.status   HTTP status
 *  handle.headers  response headers
 *  handle.waitForEvent(nameOrFn, {timeout, predicate}) -> event
 *  handle.close()
 */
async function openSSE({ token: tok, path: ssePath = '/api/notifications/stream', base = API, headers: extra = {} } = {}) {
  const controller = new AbortController();
  const handle = { events: [], comments: [], status: null, headers: null, error: null, closed: false, controller };
  const res = await fetch(base + ssePath, {
    headers: Object.assign({ Authorization: 'Bearer ' + tok, Accept: 'text/event-stream' }, extra),
    signal: controller.signal,
  });
  handle.status = res.status;
  handle.headers = res.headers;
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    handle.error = 'HTTP ' + res.status + ' ' + text.slice(0, 300);
    return handle;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const pump = (async () => {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).replace(/\r$/, '');
          buf = buf.slice(idx + 1);
          if (line === '') { if (handle._dispatch) handle._dispatch(); continue; }
          if (line.startsWith(':')) { handle.comments.push(line); continue; }
          const colon = line.indexOf(':');
          const field = colon < 0 ? line : line.slice(0, colon);
          const val = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
          if (field === 'event') handle._curEvent = val;
          else if (field === 'data') handle._curData = (handle._curData ? handle._curData + '\n' : '') + val;
          else if (field === 'id') handle._curId = val;
        }
      }
    } catch (e) {
      if (!handle.closed) handle.error = handle.error || String(e && e.message ? e.message : e);
    }
  })();
  handle._dispatch = () => {
    if (handle._curEvent === undefined && handle._curData === undefined) return;
    const ev = { event: handle._curEvent || 'message', raw: handle._curData || '', at: Date.now() };
    try { ev.data = ev.raw ? JSON.parse(ev.raw) : null; } catch (e) { ev.data = ev.raw; }
    handle.events.push(ev);
    handle._curEvent = undefined; handle._curData = undefined;
  };
  handle.waitForEvent = async (nameOrFn, { timeout = 12000, predicate } = {}) => {
    const matcher = typeof nameOrFn === 'function' ? nameOrFn : (e) => e.event === nameOrFn && (!predicate || predicate(e));
    try {
      return await waitFor(() => {
        const ev = handle.events.find((e) => matcher(e));
        return ev || false;
      }, { timeout, interval: 100, label: 'SSE ' + (typeof nameOrFn === 'string' ? nameOrFn : 'predicate') });
    } catch (e) {
      throw new AssertionError(e.message + ' | events so far: ' + JSON.stringify(handle.events.map((x) => x.event)) + ' | comments=' + handle.comments.length + (handle.error ? ' | streamError=' + handle.error : ''));
    }
  };
  handle.close = () => { handle.closed = true; try { controller.abort(); } catch (e) { /* ignore */ } try { reader.cancel().catch(() => {}); } catch (e) { /* ignore */ } };
  handle.done = pump;
  return handle;
}

// ── browser ──────────────────────────────────────────────────────────────────
function makeBrowser() {
  return chromium.launch({
    headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  });
}
async function newContext(browser, opts = {}) {
  const ctx = await browser.newContext({
    viewport: opts.viewport || DEFAULT_VIEWPORT,
    colorScheme: opts.colorScheme || 'light',
    permissions: opts.permissions || [],
    acceptDownloads: true,
    locale: 'en-US',
  });
  if (opts.geolocation) await ctx.setGeolocation(opts.geolocation);
  return ctx;
}

/** Bucket that captures console errors / page errors / failed requests / HTTP errors. */
function newBucket() {
  return { console: [], pageerrors: [], requestfailed: [], httpErrors: [], expected: [] };
}
function attachCapture(page, bucket, opts = {}) {
  const ignoreUrl = opts.ignoreUrl || (() => false);
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (ignoreUrl(text)) return;
    bucket.console.push(text);
  });
  page.on('pageerror', (e) => bucket.pageerrors.push(String(e && e.message ? e.message : e)));
  page.on('requestfailed', (r) => {
    const url = r.url();
    const errText = (r.failure() || {}).errorText || '';
    if (ignoreUrl(url, errText)) { bucket.expected.push('requestfailed ' + url + ' :: ' + errText); return; }
    bucket.requestfailed.push(url + ' :: ' + errText);
  });
  page.on('response', (r) => {
    const url = r.url();
    if (r.status() < 400) return;
    if (ignoreUrl(url, r.status())) { bucket.expected.push('http ' + r.status() + ' ' + url); return; }
    bucket.httpErrors.push(r.status() + ' ' + r.request().method() + ' ' + url);
  });
  return bucket;
}
/**
 * Assert no unexpected console errors / page errors / failed requests / HTTP errors.
 * 'allow' entries are RegExp or string patterns to filter out (known harmless noise).
 */
function assertClean(bucket, { allow = [], label = '' } = {}) {
  const allowRes = allow.map((a) => (a instanceof RegExp ? a : new RegExp(String(a))));
  const filter = (arr) => arr.filter((x) => !allowRes.some((re) => re.test(String(x))));
  const consoleErrs = filter(bucket.console);
  const pageerrors = filter(bucket.pageerrors);
  const requestfailed = filter(bucket.requestfailed);
  const httpErrors = filter(bucket.httpErrors);
  const problems = [];
  if (consoleErrs.length) problems.push('console.error: ' + consoleErrs.slice(0, 5).join(' | '));
  if (pageerrors.length) problems.push('pageerror: ' + pageerrors.slice(0, 5).join(' | '));
  if (requestfailed.length) problems.push('requestfailed: ' + requestfailed.slice(0, 5).join(' | '));
  if (httpErrors.length) problems.push('http>=400: ' + httpErrors.slice(0, 5).join(' | '));
  if (problems.length) throw new AssertionError((label ? label + ': ' : '') + problems.join(' ;; '));
  return true;
}

async function login(page, role = 'EMPLOYEE', { base = BASE } = {}) {
  const email = ROLE_EMAILS[role] || role;
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.fill('#login-email', email);
  await page.fill('#login-password', PASSWORD);
  await Promise.all([
    page.waitForFunction(() => location.hash.startsWith('#/dashboard') || !document.querySelector('#login-email'), null, { timeout: 25000 }),
    page.click('button[type=submit]'),
  ]);
  await page.waitForTimeout(900);
}
/** Opens a logged-in browser session with capture attached. */
async function openSession(browser, role = 'EMPLOYEE', opts = {}) {
  const ctx = await newContext(browser, opts);
  const page = await ctx.newPage();
  const bucket = newBucket();
  attachCapture(page, bucket, opts.capture);
  if (opts.init) await opts.init(ctx, page);
  await login(page, role, opts);
  const session = {
    role, ctx, page, bucket,
    async goto(hash, wait = 1200) { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(wait); },
    async shot(name) { return shot(page, name); },
    async close() { try { await ctx.close(); } catch (e) { /* ignore */ } },
    async reload(wait = 1500) { await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(wait); },
  };
  return session;
}

async function shot(page, name) {
  fs.mkdirSync(SCREENS_DIR, { recursive: true });
  const file = path.join(SCREENS_DIR, safeName(name) + '.png');
  await page.screenshot({ path: file, fullPage: false });
  return path.relative(DIR, file);
}
async function shotFull(page, name) {
  fs.mkdirSync(SCREENS_DIR, { recursive: true });
  const file = path.join(SCREENS_DIR, safeName(name) + '.png');
  await page.screenshot({ path: file, fullPage: true });
  return path.relative(DIR, file);
}

// ── generic UI helpers (semantics-based, resilient to markup churn) ──────────
function bellButton(page) {
  return page.locator([
    'button[aria-label*="otification" i]',
    'button[title*="otification" i]',
    'header button:has-text("Notifications")',
    '[data-testid="notification-bell"]',
  ].join(', ')).first();
}
async function bellBadgeCount(page) {
  const bell = bellButton(page);
  if (!(await bell.count())) return null;
  const txt = await bell.evaluate((el) => (el.innerText || '') + ' ' + (el.getAttribute('aria-label') || ''));
  const m = txt.match(/(\d{1,4})/);
  return m ? Number(m[1]) : 0;
}
async function openBell(page) {
  const bell = bellButton(page);
  await bell.waitFor({ state: 'visible', timeout: 10000 });
  await bell.click();
  await page.waitForTimeout(500);
}
async function closeBell(page) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }

/** Returns the visible dialog/popover locator, preferring role=dialog then fixed overlay. */
function dialog(page) {
  return page.locator('[role="dialog"]:visible, [aria-modal="true"]:visible, div.fixed.inset-0:visible').last();
}
async function clickDialogButton(page, name, { timeout = 8000 } = {}) {
  const d = dialog(page);
  const btn = d.getByRole('button', { name }).last();
  await btn.waitFor({ state: 'visible', timeout });
  await btn.click();
  await page.waitForTimeout(400);
}
/** Visible text of the page main region (falls back to body). */
async function mainText(page) {
  const main = page.locator('main').first();
  if (await main.count()) return await main.innerText();
  return await page.locator('body').innerText();
}

// ── runner ───────────────────────────────────────────────────────────────────
/**
 * createSuite({ id, title, spec }) -> suite
 *   suite.t(testId, title, fn)
 *   suite.skip(testId, title, reason)
 *   suite.writeStandalone()
 * Test fn receives a 't' record: { evidence: [], note: null } and may return
 * { status, severity, note }.
 */
function createSuite({ id, title, spec }) {
  const results = [];
  const started = Date.now();
  const suite = {
    id, title, spec, results, startedAt: new Date(started).toISOString(),
    async t(testId, testTitle, fn) {
      if (process.env.ONLY && !new RegExp(process.env.ONLY).test(testId + ' ' + testTitle)) return;
      const t0 = Date.now();
      const rec = { id: testId, title: testTitle, suite: id, status: 'PASS', ms: 0, evidence: [], error: null, severity: null, note: null };
      try {
        const r = await fn(rec);
        if (r && r.status) rec.status = r.status;
        if (r && r.severity) rec.severity = r.severity;
        if (r && r.note) rec.note = r.note;
      } catch (e) {
        rec.status = 'FAIL';
        rec.error = e && e.message ? e.message : String(e);
        rec.stack = e && e.stack ? String(e.stack).split('\n').slice(0, 6).join('\n') : undefined;
        if (e && e.severity) rec.severity = e.severity;
      }
      rec.ms = Date.now() - t0;
      results.push(rec);
      const label = rec.status === 'PASS' ? 'PASS ' : rec.status === 'SKIP' ? 'SKIP ' : 'FAIL ';
      console.log(label + testId.padEnd(14) + ' ' + testTitle + (rec.error ? '  ::  ' + String(rec.error).slice(0, 500) : ''));
      return rec;
    },
    skip(testId, testTitle, reason) {
      if (process.env.ONLY && !new RegExp(process.env.ONLY).test(testId + ' ' + testTitle)) return;
      results.push({ id: testId, title: testTitle, suite: id, status: 'SKIP', ms: 0, evidence: [], error: reason || 'skipped', note: reason });
      console.log('SKIP ' + testId.padEnd(14) + ' ' + testTitle + '  ::  ' + reason);
    },
    counts() {
      return {
        total: results.length,
        pass: results.filter((r) => r.status === 'PASS').length,
        fail: results.filter((r) => r.status === 'FAIL').length,
        skip: results.filter((r) => r.status === 'SKIP').length,
      };
    },
    payload() {
      return { suite: id, title, spec, startedAt: new Date(started).toISOString(), durationMs: Date.now() - started, counts: this.counts(), results };
    },
    writeStandalone() {
      const payload = this.payload();
      const file = path.join(RESULTS_DIR, 'results-' + id + '.json');
      fs.writeFileSync(file, JSON.stringify(payload, null, 1));
      const c = payload.counts;
      console.log('\n== ' + id + ': ' + c.pass + ' pass / ' + c.fail + ' fail / ' + c.skip + ' skip; ' + Math.round(payload.durationMs / 1000) + 's -> ' + file);
      return payload;
    },
  };
  return suite;
}

/**
 * Standard spec module bootstrap: when run directly ('node spec-x.cjs') it
 * creates a browser, runs the exported 'run', writes standalone results and
 * cleans up. run-all.cjs calls 'run(ctx)' with its own browser/suite.
 */
async function runSpecStandalone(mod) {
  const browser = mod.needsBrowser === false ? null : await makeBrowser();
  const suite = createSuite({ id: mod.id, title: mod.title, spec: mod.id });
  try {
    await mod.run({ browser, suite, PREFIX, RUN_ID, standalone: true });
  } catch (e) {
    console.error('SUITE ABORT ' + mod.id + ':', e && e.stack ? e.stack : e);
    suite.results.push({ id: mod.id + '-ABORT', title: 'suite aborted', suite: mod.id, status: 'FAIL', ms: 0, evidence: [], error: String(e && e.message ? e.message : e) });
  } finally {
    const cleanup = cleanupPrefix();
    console.log('CLEANUP', JSON.stringify(cleanup));
    if (browser) await browser.close();
    suite.writeStandalone();
  }
  const c = suite.counts();
  process.exitCode = c.fail > 0 ? 1 : 0;
  return suite;
}

module.exports = {
  // constants
  DIR, ROOT, SCREENS_DIR, RESULTS_DIR, DB, BASE, API, RUN_ID, PREFIX, ADMIN, PASSWORD, ROLES, ROLE_EMAILS, PRIORITIES, TYPES, DEFAULT_VIEWPORT,
  // utils
  sleep, uniq, escapeLike, safeName, nowIso,
  // assertions
  AssertionError, assert, assertEq, assertNotEq, assertDeepEq, assertIncludes, assertNotIncludes, assertMatch, assertStatus, assertArray, assertNumber, waitFor,
  // db
  psql, psqlRaw, dbRows, dbVal, dbCount, dbWait, q, cleanupPrefix,
  // users/api
  users, userId, userRoleOf, token, apiLogin, api, apiAs,
  // sse
  openSSE,
  // browser
  chromium, makeBrowser, newContext, newBucket, attachCapture, assertClean, login, openSession, shot, shotFull,
  // ui
  bellButton, bellBadgeCount, openBell, closeBell, dialog, clickDialogButton, mainText,
  // runner
  createSuite, runSpecStandalone,
};
