#!/usr/bin/env node
/**
 * FieldMark responsive QA harness.
 *
 * Logs in against the API, injects the session into a fresh browser context,
 * visits every route at every requested viewport and records:
 *   - document-level horizontal overflow (the "parts flowing outside" bug)
 *   - the exact elements that overflow the viewport, with their DOM path
 *   - text clipped by its own box (the "part is cut" bug)
 *   - horizontal scrollers inside the page
 *   - clipped fixed elements
 *   - console errors / failed requests
 *   - viewport + full-page screenshots for human review
 *
 * Usage:
 *   node scripts/ui-audit/audit.mjs
 *   node scripts/ui-audit/audit.mjs --views=phone,tablet --routes=dashboard,reports
 *   node scripts/ui-audit/audit.mjs --full --shot=both
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VIEWPORTS, DEFAULT_VIEWS, ROUTES } from './devices.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('/Users/benito/.local/lib/node_modules/playwright');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

function parseArgs(argv) {
  const args = { base: 'http://127.0.0.1:3000', api: 'http://127.0.0.1:8080', views: DEFAULT_VIEWS.join(','), routes: '', out: '', shot: 'both', full: false, unauth: false, login: true, bottom: false, wait: 2200, theme: 'light' };
  for (const raw of argv) {
    const [k, v] = raw.replace(/^--/, '').split('=');
    if (k === 'base') args.base = v;
    else if (k === 'api') args.api = v;
    else if (k === 'views') args.views = v;
    else if (k === 'routes') args.routes = v;
    else if (k === 'out') args.out = v;
    else if (k === 'shot') args.shot = v;
    else if (k === 'full') args.full = true;
    else if (k === 'unauth') args.unauth = true;
    else if (k === 'no-login') args.login = false;
    else if (k === 'bottom') args.bottom = true;
    else if (k === 'wait') args.wait = Number(v) || 2200;
    else if (k === 'theme') args.theme = (v === 'dark' ? 'dark' : 'light');
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT = path.resolve(ROOT, args.out || 'reports/ui-audit/' + stamp);
const SHOTS = path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const viewIds = args.views.split(',').map((s) => s.trim()).filter(Boolean);
const viewports = Object.fromEntries(viewIds.map((v) => [v, VIEWPORTS[v]]));
for (const v of viewIds) if (!VIEWPORTS[v]) throw new Error('Unknown viewport: ' + v);

const routeIds = args.routes ? args.routes.split(',').map((s) => s.trim()) : ROUTES.map((r) => r.id);
const routes = ROUTES.filter((r) => routeIds.includes(r.id));
for (const id of routeIds) if (!ROUTES.some((r) => r.id === id)) throw new Error('Unknown route: ' + id);

async function login() {
  const res = await fetch(args.api + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: process.env.AUDIT_EMAIL || 'admin@gracewood.example', password: process.env.AUDIT_PASSWORD || 'gracewood123' }),
  });
  if (!res.ok) throw new Error('Login failed: ' + res.status + ' ' + (await res.text()));
  return res.json();
}

/** In-page diagnostics. Kept self-contained (serialised by Playwright). */
function collectDiagnostics() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const de = document.documentElement;
  const docScrollWidth = Math.max(de.scrollWidth, document.body ? document.body.scrollWidth : 0);
  const docScrollHeight = Math.max(de.scrollHeight, document.body ? document.body.scrollHeight : 0);
  const docOverflowX = Math.max(0, docScrollWidth - vw);

  const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE']);

  function selectorFor(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el === document.body) return 'body';
    if (el === document.documentElement) return 'html';
    const parts = [];
    let node = el;
    let depth = 0;
    while (node && node.nodeType === 1 && node !== document.body && depth < 6) {
      let part = node.tagName.toLowerCase();
      if (node.id) part += '#' + node.id;
      else {
        const cls = (node.getAttribute('class') || '').split(/\s+/).filter(Boolean).slice(0, 3);
        if (cls.length) part += '.' + cls.join('.');
        const siblings = node.parentElement ? Array.from(node.parentElement.children).filter((c) => c.tagName === node.tagName) : [];
        if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = node.parentElement;
      depth++;
    }
    return parts.join(' > ');
  }

  function describe(el) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    let text = '';
    if (!el.children.length) text = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    return {
      selector: selectorFor(el),
      tag: el.tagName.toLowerCase(),
      id: el.id || undefined,
      cls: (el.getAttribute('class') || '').slice(0, 220) || undefined,
      text: text || undefined,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      overflow: cs.overflowX + '/' + cs.overflowY,
      position: cs.position,
      display: cs.display,
    };
  }

  function visible(el) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (parseFloat(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) return false;
    return true;
  }

  function clipsX(el) {
    const cs = getComputedStyle(el);
    return cs.overflowX !== 'visible';
  }

  function clippingAncestor(el) {
    let p = el.parentElement;
    while (p && p !== document.documentElement) {
      if (clipsX(p)) return p;
      p = p.parentElement;
    }
    return null;
  }

  const drawer = document.getElementById('mobile-navigation');
  const drawerHidden = drawer ? drawer.getBoundingClientRect().right <= 0 : false;
  const elements = Array.from(document.querySelectorAll('body *')).filter((el) => {
    if (SKIP.has(el.tagName)) return false;
    if (drawerHidden && drawer && drawer.contains(el)) return false;
    return true;
  });
  const squeezed = [];
  const tinyTargets = [];
  const headings = [];
  const wideTables = [];
  const escaped = [];
  const clippedInsideScroll = [];
  const textCut = [];
  const contentWider = [];
  const scrollers = [];
  const fixedOffscreen = [];

  for (const el of elements) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.width <= 4 && r.height <= 4) continue; // sr-only / decorative clips

    const beyondRight = r.right > vw + 1;
    const beyondLeft = r.left < -1;
    if (beyondRight || beyondLeft) {
      const container = clippingAncestor(el);
      if (container && r.right <= container.getBoundingClientRect().right + 1 && r.left >= container.getBoundingClientRect().left - 1) {
        // trimmed by its own scroll container; tracked below via scrollers
      } else if (container) {
        clippedInsideScroll.push({ ...describe(el), container: selectorFor(container) });
      } else {
        escaped.push(describe(el));
      }
    }

    if (cs.position === 'fixed') {
      if (r.bottom > vh + 1 || r.top < -1 || r.right > vw + 1 || r.left < -1) fixedOffscreen.push(describe(el));
    }

    const isControl = ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
    const text = el.children.length === 0 ? (el.textContent || '').trim() : '';
    if (text && !isControl) {
      const cutX = el.scrollWidth > el.clientWidth + 2 && (cs.overflowX === 'hidden' || cs.overflowX === 'clip');
      const cutY = el.scrollHeight > el.clientHeight + 2 && (cs.overflowY === 'hidden' || cs.overflowY === 'clip');
      if (cutX || cutY) {
        textCut.push({
          ...describe(el),
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          lineClamp: cs.webkitLineClamp && cs.webkitLineClamp !== 'none' ? cs.webkitLineClamp : undefined,
          cutX, cutY,
        });
      }
    }

    if (!isControl && cs.overflowX === 'visible' && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2) {
      contentWider.push({ ...describe(el), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
    }

    if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 4) {
      scrollers.push({ ...describe(el), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, delta: el.scrollWidth - el.clientWidth });
    }

    if (/^H[1-3]$/.test(el.tagName) && (el.textContent || '').trim()) {
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25;
      const lines = Math.round(r.height / lh);
      if (lines > 2) headings.push({ ...describe(el), lines });
    }

    if (
      el.children.length === 0 &&
      (el.textContent || '').trim().length > 14 &&
      r.width > 0 && r.width < 140 &&
      !isControl &&
      cs.overflow === 'visible'
    ) {
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25;
      const lines = Math.round(r.height / lh);
      if (lines >= 4) squeezed.push({ ...describe(el), lines });
    }

    if (['BUTTON', 'A'].includes(el.tagName) || el.getAttribute('role') === 'button') {
      if (el.getBoundingClientRect().width < 32 || el.getBoundingClientRect().height < 32) {
        tinyTargets.push(describe(el));
      }
    }

    if (el.tagName === 'TABLE') {
      const wrapper = clippingAncestor(el);
      const wrapperRect = wrapper ? wrapper.getBoundingClientRect() : null;
      if (r.width > vw + 2 || (wrapperRect && r.width > wrapperRect.width + 2)) {
        wideTables.push({ ...describe(el), wrapper: wrapper ? selectorFor(wrapper) : null });
      }
    }
  }

  const sortBy = (arr, fn) => arr.sort((a, b) => fn(b) - fn(a));
  sortBy(escaped, (e) => e.rect.x + e.rect.w);
  sortBy(clippedInsideScroll, (e) => e.rect.x + e.rect.w);

  const dedupe = (arr) => {
    const seen = new Set();
    return arr.filter((e) => {
      const key = e.selector + '|' + e.rect.x + '|' + e.rect.w;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  return {
    viewport: { width: vw, height: vh },
    document: { scrollWidth: docScrollWidth, scrollHeight: docScrollHeight, overflowX: docOverflowX },
    counts: {
      escaped: escaped.length,
      clippedInsideScroll: clippedInsideScroll.length,
      textCut: textCut.length,
      contentWider: contentWider.length,
      scrollers: scrollers.length,
      fixedOffscreen: fixedOffscreen.length,
      squeezed: squeezed.length,
      tinyTargets: tinyTargets.length,
      headings: headings.length,
      wideTables: wideTables.length,
    },
    escaped: dedupe(escaped).slice(0, 40),
    clippedInsideScroll: dedupe(clippedInsideScroll).slice(0, 40),
    textCut: dedupe(textCut).slice(0, 40),
    contentWider: dedupe(contentWider).slice(0, 25),
    scrollers: dedupe(scrollers).slice(0, 25),
    fixedOffscreen: dedupe(fixedOffscreen).slice(0, 15),
    squeezed: dedupe(squeezed).slice(0, 25),
    tinyTargets: dedupe(tinyTargets).slice(0, 25),
    headings: dedupe(headings).slice(0, 15),
    wideTables: dedupe(wideTables).slice(0, 10),
    title: document.title,
    bodyText: (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').slice(0, 160),
    blank: !document.body || (document.body.innerText || '').replace(/\s+/g, ' ').trim().length < 40,
  };
}

async function warm(page, hash) {
  await page.goto(args.base + '/' + hash, { waitUntil: 'load', timeout: 45000 });
  // Give the SPA (lazy chunks + API data) time to paint the real page, then
  // wait out full-page loading spinners so a screenshot never captures a
  // skeleton that a slow API call happened to leave on screen.
  await page.waitForTimeout(650);
  await page.waitForFunction(() => {
    const spinners = Array.from(document.querySelectorAll('.animate-spin'));
    return !spinners.some((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 18 && r.height > 18;
    });
  }, null, { timeout: 9000 }).catch(() => {});
  await page.waitForTimeout(Math.max(400, args.wait - 650));
}

async function run() {
  const session = args.unauth ? null : (args.login ? await login() : null);
  const browser = await chromium.launch({ headless: true });
  const report = { generatedAt: new Date().toISOString(), base: args.base, api: args.api, views: viewIds, routes: routes.map((r) => r.id), results: [], login: null };

  // ── login screen at every viewport (signed-out state) ──────────────────
  if (!args.unauth) {
    for (const viewId of viewIds) {
      const vp = viewports[viewId];
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.isMobile, hasTouch: vp.hasTouch, deviceScaleFactor: 1, serviceWorkers: 'block', colorScheme: args.theme });
      await context.addInitScript(([theme]) => {
        try { localStorage.setItem('openhr-dark-mode', theme); } catch (e) { /* ignore */ }
      }, [args.theme]);
      const page = await context.newPage();
      const consoleErrors = [];
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
      page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e.message).slice(0, 300)));
      await page.goto(args.base + '/#/login', { waitUntil: 'load', timeout: 45000 });
      await page.waitForTimeout(1500);
      const diag = await page.evaluate(collectDiagnostics);
      diag.consoleErrors = consoleErrors;
      report.login = report.login || {};
      report.login[viewId] = diag;
      await page.screenshot({ path: path.join(SHOTS, 'login@' + viewId + '.png'), fullPage: false }).catch(() => {});
      if (args.shot !== 'viewport') await page.screenshot({ path: path.join(SHOTS, 'login@' + viewId + '-full.png'), fullPage: true }).catch(() => {});
      await context.close();
    }
  }

  // ── authenticated route sweep ──────────────────────────────────────────
  for (const viewId of viewIds) {
    const vp = viewports[viewId];
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: vp.isMobile,
      hasTouch: vp.hasTouch,
      deviceScaleFactor: 1,
      serviceWorkers: 'block',
      colorScheme: args.theme,
    });
    if (session) {
      await context.addInitScript(([tokens, theme]) => {
        try {
          localStorage.setItem('gw-auth-tokens', JSON.stringify(tokens));
          localStorage.setItem('openhr-dark-mode', theme);
        } catch (e) { /* ignore */ }
      }, [{ accessToken: session.accessToken, refreshToken: session.refreshToken }, args.theme]);
    }
    const page = await context.newPage();
    let consoleErrors = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
    page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e.message).slice(0, 300)));
    page.on('requestfailed', (r) => {
      const f = r.failure();
      consoleErrors.push('requestfailed: ' + r.url().slice(0, 160) + ' ' + (f ? f.errorText : ''));
    });

    for (const route of routes) {
      consoleErrors = [];
      const started = Date.now();
      try {
        await warm(page, route.hash);
        const diag = await page.evaluate(collectDiagnostics);
        diag.route = route.id;
        diag.routeName = route.name;
        diag.view = viewId;
        diag.viewportLabel = vp.label;
        diag.consoleErrors = consoleErrors.slice(0, 12);
        diag.elapsedMs = Date.now() - started;
        report.results.push(diag);

        const base = route.id + '@' + viewId;
        await page.screenshot({ path: path.join(SHOTS, base + '.png'), fullPage: false }).catch(() => {});
        if (args.shot === 'both' || args.shot === 'full') {
          await page.screenshot({ path: path.join(SHOTS, base + '-full.png'), fullPage: true }).catch(() => {});
        }
        if (args.bottom) {
          await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {});
          await page.waitForTimeout(450);
          await page.screenshot({ path: path.join(SHOTS, base + '-bottom.png'), fullPage: false }).catch(() => {});
          await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
        }
        const flag = diag.document.overflowX > 0 ? ' OVERFLOW ' + diag.document.overflowX + 'px' : '';
        console.log('[' + viewId + '] ' + route.id + flag + (diag.counts.textCut ? ' textCut=' + diag.counts.textCut : ''));
      } catch (err) {
        console.error('[' + viewId + '] ' + route.id + ' FAILED: ' + err.message);
        report.results.push({ route: route.id, routeName: route.name, view: viewId, viewportLabel: vp.label, error: String(err.message).slice(0, 500) });
      }
    }
    await context.close();
  }

  await browser.close();

  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(OUT, 'summary.md'), renderSummary(report));
  console.log('\nReport: ' + path.join(OUT, 'summary.md'));
}

function renderSummary(report) {
  const lines = [];
  lines.push('# Responsive QA report');
  lines.push('');
  lines.push('Generated: ' + report.generatedAt + ' · App: ' + report.base);
  lines.push('');
  lines.push('| View | Route | Doc overflow | Escaped | Clipped | Text cut | Scrollers | Errors |');
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|');
  for (const r of report.results) {
    if (r.error) { lines.push('| ' + r.view + ' | ' + r.route + ' | - | - | - | - | - | ' + r.error.replace(/\|/g, '/') + ' |'); continue; }
    lines.push('| ' + r.view + ' | ' + r.route + ' | ' + (r.document.overflowX ? '**' + r.document.overflowX + 'px**' : '0') + ' | ' + r.counts.escaped + ' | ' + r.counts.clippedInsideScroll + ' | ' + r.counts.textCut + ' | ' + r.counts.scrollers + ' | ' + (r.consoleErrors ? r.consoleErrors.length : 0) + ' |');
  }
  if (report.login) {
    lines.push('');
    lines.push('## Login screen');
    lines.push('');
    lines.push('| View | Doc overflow | Escaped | Text cut | Errors |');
    lines.push('|---|---:|---:|---:|---:|');
    for (const [view, r] of Object.entries(report.login)) {
      lines.push('| ' + view + ' | ' + (r.document.overflowX ? '**' + r.document.overflowX + 'px**' : '0') + ' | ' + r.counts.escaped + ' | ' + r.counts.textCut + ' | ' + (r.consoleErrors ? r.consoleErrors.length : 0) + ' |');
    }
  }
  lines.push('');
  lines.push('## Overflowing pages - offending elements');
  lines.push('');
  for (const r of report.results) {
    if (!r.document || !r.document.overflowX) continue;
    lines.push('### ' + r.route + ' @ ' + r.view + ' - +' + r.document.overflowX + 'px');
    for (const e of (r.escaped || []).slice(0, 12)) {
      lines.push('- ' + String(e.selector || '').slice(0, 160) + ' · x=' + e.rect.x + ' w=' + e.rect.w + ' · ' + (e.text ? JSON.stringify(String(e.text).slice(0, 60)) : ''));
    }
    lines.push('');
  }
  lines.push('');
  lines.push('## Text clipped by its own box');
  lines.push('');
  for (const r of report.results) {
    if (!r.counts || !r.counts.textCut) continue;
    lines.push('### ' + r.route + ' @ ' + r.view + ' - ' + r.counts.textCut + ' cut');
    for (const e of r.textCut.slice(0, 8)) {
      lines.push('- ' + String(e.selector || '').slice(0, 140) + ' [' + (e.cutX ? 'x' : '') + (e.cutY ? 'y' : '') + (e.lineClamp ? ' clamp=' + e.lineClamp : '') + '] ' + JSON.stringify(String(e.text || '').slice(0, 70)));
    }
    lines.push('');
  }
  return lines.join('\n');
}

run().catch((err) => { console.error(err); process.exit(1); });
