import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require('/Users/benito/.local/lib/node_modules/playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = path.join(ROOT, 'reports/ui-audit/shell-interaction');
fs.mkdirSync(OUT, { recursive: true });

const API = 'http://127.0.0.1:8080';
const BASE = 'http://127.0.0.1:3000';
const VIEWS = [
  { id: 'phone-sm', width: 320, height: 640 },
  { id: 'phone', width: 390, height: 844 },
  { id: 'tablet', width: 768, height: 1024 },
  { id: 'tablet-lg', width: 1024, height: 768 },
  { id: 'laptop', width: 1280, height: 800 },
  { id: 'desktop', width: 1440, height: 900 },
  { id: 'tv', width: 2560, height: 1440 },
];

const login = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@gracewood.example', password: 'gracewood123' }) }).then((r) => r.json());
const browser = await chromium.launch({ headless: true });
const results = [];
const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };

for (const view of VIEWS) {
  const context = await browser.newContext({ viewport: { width: view.width, height: view.height }, isMobile: view.width < 1024, hasTouch: view.width < 1024, serviceWorkers: 'block' });
  await context.addInitScript(([t]) => { localStorage.setItem('gw-auth-tokens', JSON.stringify(t)); localStorage.setItem('gw-theme', 'light'); }, [{ accessToken: login.accessToken, refreshToken: login.refreshToken }]);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
  await page.goto(BASE + '/#/dashboard', { waitUntil: 'load' });
  await page.waitForTimeout(1800);
  const viewResult = { view: view.id, errors, checks: {} };

  // header fits?
  const header = await page.locator('header').first().boundingBox();
  viewResult.checks.header = header;
  viewResult.checks.docOverflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);

  // drawer
  if (view.width < 1024) {
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    await page.waitForTimeout(500);
    const drawer = await page.locator('#mobile-navigation').boundingBox();
    viewResult.checks.drawer = drawer;
    viewResult.checks.drawerFits = drawer.x >= -1 && drawer.x + drawer.width <= view.width + 1;
    await page.screenshot({ path: path.join(OUT, 'drawer@' + view.id + '.png') });
    await page.locator('#mobile-navigation').getByRole('button', { name: 'Close navigation menu' }).click();
    await page.waitForTimeout(400);
    viewResult.checks.drawerClosed = await page.evaluate(() => {
      const d = document.getElementById('mobile-navigation');
      return d ? d.getBoundingClientRect().right <= 0 : false;
    });
  }

  // notification bell popover
  await page.locator('button[aria-controls="notification-panel"]').first().click();
  await page.waitForTimeout(600);
  const pop = page.locator('[aria-labelledby], #notification-panel').first();
  const popBox = await pop.boundingBox().catch(() => null);
  viewResult.checks.bellPopover = popBox;
  viewResult.checks.bellFits = popBox ? popBox.x >= -1 && popBox.x + popBox.width <= view.width + 1 : null;
  await page.screenshot({ path: path.join(OUT, 'bell@' + view.id + '.png') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // search dialog
  await page.keyboard.press('Control+k');
  await page.waitForTimeout(600);
  const dialog = page.locator('[role="dialog"]').first();
  const dialogBox = await dialog.boundingBox().catch(() => null);
  viewResult.checks.searchDialog = dialogBox;
  viewResult.checks.searchFits = dialogBox ? dialogBox.x >= -1 && dialogBox.x + dialogBox.width <= view.width + 1 && dialogBox.y >= -1 && dialogBox.y + dialogBox.height <= view.height + 1 : null;
  await page.screenshot({ path: path.join(OUT, 'search@' + view.id + '.png') });
  await page.keyboard.press('Escape');

  // dark mode header
  const themeBtn = page.getByRole('button', { name: /Switch to (dark|light) mode/ }).first();
  if (await themeBtn.count()) {
    await themeBtn.click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, 'dark@' + view.id + '.png') });
    await themeBtn.click();
    await page.waitForTimeout(300);
  }

  results.push(viewResult);
  await context.close();
}
await browser.close();
fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results.map((r) => ({ view: r.view, overflow: r.checks.docOverflow, drawerFits: r.checks.drawerFits, bellFits: r.checks.bellFits, searchFits: r.checks.searchFits, errors: r.errors.length })), null, 1));
