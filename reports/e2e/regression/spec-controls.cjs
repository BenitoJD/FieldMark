'use strict';
const fs = require('fs');
const { makeBrowser, newContext, login, attachCapture, newBucket, BASE, ROUTES, assert, createSuite, shot } = require('./lib.cjs');

const suite = createSuite(process.env.SWEEP_NAME || 'controls');
const ROLES = (process.env.SWEEP_ROLES || 'ADMIN').split(',');
const MAX_PER_PAGE = Number(process.env.MAX_CLICKS || 46);
const SKIP = /^(sign out|delete|remove|offboard|deactivate|reset|mark absent|check in|check out|verify|activate|approve|reject|evaluate|mark all read|don't show this again|reset cache|change profile photo|confirm|delete all|post|update my info|update profile|provision user|reset employee password)/i;
const SKIP_SUB = /(delete all|delete permanently|offboard|sign out|mark absent|check in without|reset cache)/i;

function norm(label) {
  return String(label || '').trim().replace(/\s+/g, ' ').replace(/(edit|offboard|delete|reactivate|verify and activate)\s+.+/i, (m, verb) => verb).toLowerCase();
}
async function cleanup(page) {
  // appConfirm dialog
  const cancel = page.getByRole('button', { name: /^cancel$/i }).last();
  if (await cancel.isVisible().catch(() => false)) { await cancel.click({ timeout: 2000 }).catch(() => {}); await page.waitForTimeout(200); return; }
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(150);
  const close = page.locator('button[aria-label*="Close" i]').last();
  if (await close.isVisible().catch(() => false)) { await close.click({ timeout: 1500 }).catch(() => {}); }
  await page.waitForTimeout(150);
}

(async () => {
  const browser = await makeBrowser();
  for (const role of ROLES) {
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    const bucket = newBucket(); attachCapture(page, bucket);
    await login(page, role);
    for (const [pageName, hash] of Object.entries(ROUTES)) {
      await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(1500);
      const actualHash = await page.evaluate(() => location.hash);
      const seen = new Set(); const clicked = []; const results = [];
      for (let iter = 0; iter < 150; iter++) {
        const controls = await page.evaluate(() => {
          const sel = 'button, a[href^="#"], [role=tab], [role=button], [role=switch], [role=menuitem]';
          const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && s.pointerEvents !== 'none'; };
          return Array.from(document.querySelectorAll(sel)).map((el, i) => ({ i, text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 80), disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true', visible: vis(el) })).filter(c => c.visible && (c.text || c.i >= 0));
        });
        let pick = null;
        for (const c of controls) {
          if (c.disabled || !c.text) continue;
          if (SKIP.test(c.text) || SKIP_SUB.test(c.text)) continue;
          const key = norm(c.text) + '|' + (c.text.length < 3 ? c.i : '');
          if (seen.has(key)) continue;
          if (clicked.length >= MAX_PER_PAGE) break;
          pick = { c, key }; break;
        }
        if (!pick) break;
        seen.add(pick.key); clicked.push(pick.c.text);
        const before = await page.evaluate(() => location.hash);
        try {
          const loc = page.locator('button, a[href^="#"], [role=tab], [role=button], [role=switch], [role=menuitem]').nth(pick.c.i);
          await loc.click({ timeout: 3000 });
          await page.waitForTimeout(320);
          await cleanup(page);
        } catch (err) {
          results.push({ control: pick.c.text, error: String(err.message || err).slice(0, 160) });
          await cleanup(page);
        }
        const after = await page.evaluate(() => location.hash);
        if (after !== before) {
          results.push({ control: pick.c.text, navigatedTo: after });
          await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(900);
        }
        if (clicked.length >= MAX_PER_PAGE) break;
      }
      suite.results.push({ role, page: pageName, hash: actualHash, clickedCount: clicked.length, clicked, issues: results, pageerrors: bucket.pageerrors.length });
      console.log(role.padEnd(8) + ' ' + pageName.padEnd(22) + ' clicked=' + String(clicked.length).padStart(2) + ' issueClicks=' + results.filter(r => r.error).length + ' navs=' + results.filter(r => r.navigatedTo).length);
    }
    suite.results.push({ role, page: '__console__', consoleErrors: bucket.console, pageErrors: bucket.pageerrors, requestFailed: bucket.requestfailed });
    await ctx.close();
  }
  const file = require('path').join(__dirname, 'results', 'results-' + (process.env.SWEEP_NAME || 'controls') + '.json');
  fs.writeFileSync(file, JSON.stringify({ suite: 'controls', results: suite.results }, null, 1));
  console.log('\nwrote ' + file);
  await browser.close();
})().catch(async (e) => { console.error('FATAL', e); process.exit(1); });
