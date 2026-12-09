'use strict';
/**
 * Focused UI regression: a saved PRESENT record whose check-in is after the
 * shift grace must open showing LATE, without pressing RECALCULATE STATUS.
 *
 * Run against a Vite dev server + API:
 *   E2E_BASE=http://127.0.0.1:3001 E2E_API=http://127.0.0.1:8090 \
 *     NODE_PATH=$(npm root -g) node reports/e2e/late-status-modal.cjs
 */
const { chromium } = require('playwright');
const assert = require('assert');
const path = require('path');

const API = process.env.E2E_API || 'http://127.0.0.1:8090';
const BASE = process.env.E2E_BASE || 'http://127.0.0.1:3001';
const today = (() => {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
})();

async function api(pathname, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + pathname, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, ok: res.ok, json };
}

(async () => {
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@gracewood.example', password: 'gracewood123' },
  });
  const token = login.json.accessToken;
  const created = await api('/api/attendance', {
    method: 'POST', token,
    body: {
      date: today,
      check_in: today + 'T10:30:00.000Z', // 16:00 IST
      check_out: today + 'T12:30:00.000Z',
      status: 'PRESENT',
      duty_type: 'FACTORY',
      employee_name: 'Grace Wood Admin',
      location: 'Late modal test',
    },
  });
  assert(created.ok, 'create failed ' + created.status + ' ' + JSON.stringify(created.json));
  const id = created.json.data.id;
  const patched = await api('/api/attendance/' + id, {
    method: 'PATCH', token, body: { status: 'PRESENT' },
  });
  assert(patched.ok, 'patch failed ' + patched.status);
  console.log('record', id, 'server-after-post', created.json.data.status, 'after-patch', patched.json.data.status);

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(BASE, { waitUntil: 'networkidle' });
    if (await page.locator('#login-email').count()) {
      await page.fill('#login-email', 'admin@gracewood.example');
      await page.fill('#login-password', 'gracewood123');
      await page.locator('button[type=submit]').click();
      await page.waitForTimeout(2500);
    }
    await page.goto(BASE + '/#/attendance-audit', { waitUntil: 'networkidle' });
    await page.waitForTimeout(3000);
    await page.getByLabel(/Search attendance records/i).fill('Grace Wood Admin');
    await page.waitForTimeout(1500);
    const card = page.locator('div.cursor-pointer.group').filter({ hasText: /Grace Wood Admin/i }).first();
    await card.waitFor({ state: 'visible', timeout: 10000 });
    await card.click();
    await page.waitForTimeout(2000);

    const status = await page.getByLabel('Attendance status').inputValue();
    const shiftStart = await page.getByLabel('Calculation shift start time').inputValue();
    const grace = await page.getByLabel('Calculation late grace period in minutes').inputValue();
    const checkIn = await page.getByLabel('Actual check-in time').inputValue();
    console.log('modal', { status, shiftStart, grace, checkIn });
    assert.strictEqual(status, 'LATE', 'opening a late PRESENT record must show LATE without clicking Recalculate');
    await page.screenshot({ path: path.resolve(__dirname, '../late-status/auto-late-on-open.png') });
    console.log('PASS auto-calculated LATE on open without Recalculate');
  } finally {
    await browser.close();
    await api('/api/attendance/' + id, { method: 'DELETE', token });
  }
})().catch((e) => { console.error('FAIL', e.message); process.exitCode = 1; });
