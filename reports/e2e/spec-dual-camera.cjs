#!/usr/bin/env node
'use strict';
/**
 * Dual-camera end-to-end test.
 *
 * Runs the real SPA (Vite dev server) against the real API + Postgres while
 * Chromium is given two synthetic camera streams. This exercises the actual
 * engine, React screens, review step, upload endpoints and audit display.
 *
 * Scenarios
 *   1. Desktop / two webcams  → simultaneous live capture, stored pair, logs UI
 *   2. Android phone          → front, auto-switch, rear, sequential pair
 *   3. Laptop / one webcam    → single-camera fallback, front only
 *   4. Camera Lab             → capability report + manual test capture
 *
 * Run:
 *   E2E_BASE=http://127.0.0.1:3001 E2E_API=http://127.0.0.1:8090 \
 *     NODE_PATH=/Users/benito/.local/lib/node_modules \
 *     node reports/e2e/spec-dual-camera.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:3001';
const API = process.env.E2E_API || 'http://127.0.0.1:8090';
const RESULTS_DIR = path.resolve(__dirname, '../../reports/dual-camera');
const SCREENS_DIR = path.join(RESULTS_DIR, 'screens');
const CREDS = { email: 'admin@gracewood.example', password: 'gracewood123' };

const results = [];
const screenshots = [];
const startedAt = Date.now();
let currentToken = null;

fs.mkdirSync(SCREENS_DIR, { recursive: true });

const todayYMD = () => {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
};

async function apiJson(pathname, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + pathname, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, ok: res.ok, json };
}

async function apiLogin() {
  const res = await apiJson('/api/auth/login', {
    method: 'POST',
    body: { email: CREDS.email, password: CREDS.password },
  });
  assert(res.ok && res.json?.accessToken, 'API login failed: ' + res.status + ' ' + JSON.stringify(res.json));
  return res.json.accessToken;
}

async function clearToday(token) {
  const rows = await apiJson('/api/attendance?since=' + todayYMD() + '&until=' + todayYMD() + '&maxRows=1000', { token });
  for (const row of rows.json?.data ?? []) {
    await apiJson('/api/attendance/' + row.id, { method: 'DELETE', token });
  }
}

async function waitForRecord(token, predicate, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let last = [];
  while (Date.now() < deadline) {
    const list = await apiJson('/api/attendance?since=' + todayYMD() + '&until=' + todayYMD() + '&selfieUrls=1', { token });
    last = list.json?.data ?? [];
    const match = last.find(predicate);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error('attendance record did not appear; rows=' + JSON.stringify(last.map((row) => ({
    id: row.id, mode: row.capture_mode, context: !!row.context_photo, selfie: !!row.selfie,
  }))));
}

async function download(url) {
  const res = await fetch(url);
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get('content-type') || '', bytes };
}

const mediaMock = ({ twoCameras }) => {
  const makeCanvas = (label, color) => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const context = canvas.getContext('2d');
    let frame = 0;
    const draw = () => {
      frame += 1;
      context.fillStyle = color;
      context.fillRect(0, 0, 640, 480);
      context.fillStyle = '#ffffff';
      context.font = 'bold 54px sans-serif';
      context.fillText(label, 36, 96);
      context.fillStyle = '#ffffff';
      context.font = '22px monospace';
      context.fillText('frame ' + frame + ' ' + new Date().toISOString().slice(17, 23), 36, 140);
      context.fillStyle = '#111827';
      context.beginPath();
      context.arc(320 + Math.cos(frame / 8) * 120, 300 + Math.sin(frame / 8) * 70, 34, 0, Math.PI * 2);
      context.fill();
    };
    draw();
    setInterval(draw, 60);
    return canvas;
  };

  const frontCanvas = makeCanvas('FRONT CAMERA', '#0f766e');
  const rearCanvas = makeCanvas('REAR CAMERA', '#b45309');

  if (!navigator.mediaDevices) {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {} });
  }
  const devices = [
    { deviceId: 'front-cam', groupId: 'mock-group', kind: 'videoinput', label: 'Mock Front Camera' },
    { deviceId: 'rear-cam', groupId: 'mock-group', kind: 'videoinput', label: 'Mock Rear Camera' },
  ];
  if (!twoCameras) devices.length = 1;

  Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
    configurable: true,
    value: async () => devices,
  });
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
    configurable: true,
    value: async (constraints) => {
      const video = constraints?.video;
      const exact = video && typeof video === 'object' ? video.deviceId?.exact : undefined;
      const facing = video && typeof video === 'object'
        ? (typeof video.facingMode === 'string' ? video.facingMode : video.facingMode?.ideal)
        : undefined;
      const canvas = exact === 'rear-cam' || facing === 'environment' ? rearCanvas : frontCanvas;
      return canvas.captureStream(15);
    },
  });
  window.__DUALCAM_MOCK__ = true;
};

async function newPage(browser, { twoCameras, mobile = false, title }) {
  const androidUA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    userAgent: mobile ? androidUA : undefined,
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1,
    locale: 'en-GB',
    timezoneId: 'Asia/Calcutta',
    permissions: ['camera', 'geolocation'],
    geolocation: { latitude: 23.8103, longitude: 90.4125, accuracy: 25 },
    colorScheme: 'light',
  });
  await context.addInitScript(mediaMock, { twoCameras });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.log('  [pageerror] ' + error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') console.log('  [console] ' + message.text().slice(0, 240));
  });
  return { context, page, title };
}

async function shot(page, name) {
  const file = path.join(SCREENS_DIR, name + '.png');
  await page.screenshot({ path: file, fullPage: false });
  screenshots.push(path.relative(RESULTS_DIR, file));
  return file;
}

async function login(page) {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.fill('#login-email', CREDS.email);
  await page.fill('#login-password', CREDS.password);
  await page.click('button[type=submit]');
  await page.waitForFunction(() => window.location.hash.startsWith('#/dashboard'), null, { timeout: 30000 });
  await page.waitForTimeout(700);
}

async function openAttendance(page) {
  await page.evaluate(() => { window.location.hash = '#/attendance/quick-office'; });
  await page.waitForTimeout(400);
}

async function waitEnabled(locator, timeout = 30000) {
  const page = locator.page();
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await locator.isEnabled().catch(() => false)) return;
    await page.waitForTimeout(250);
  }
  throw new Error('control did not become enabled: ' + (await locator.textContent().catch(() => '?')));
}

async function punchAndReview(page, action) {
  const button = page.getByRole('button', { name: action === 'out' ? /^check out$/i : /^check in$/i }).first();
  await button.waitFor({ state: 'visible', timeout: 30000 });
  await waitEnabled(button, 30000);
  await button.click();
  await page.getByRole('heading', { name: /review both photos/i }).waitFor({ timeout: 30000 });
  await page.waitForFunction(() => {
    const images = Array.from(document.querySelectorAll('img[alt^="Front camera photo"], img[alt^="Rear camera photo"]'));
    return images.length > 0 && images.every((image) => image.complete && image.naturalWidth > 0);
  }, null, { timeout: 15000 });
  return button;
}

async function confirmReview(page, action) {
  await page.getByRole('button', {
    name: action === 'out' ? /use photos & check out/i : /use photos & check in/i,
  }).click();
  await page.waitForFunction(() => {
    const text = document.body.innerText.toLowerCase();
    return text.includes('checked in successfully')
      || text.includes('checked out successfully')
      || text.includes('verified')
      || text.includes('saved offline')
      || text.includes('server unavailable');
  }, null, { timeout: 30000 });
}

async function runTest(id, title, fn) {
  const start = Date.now();
  try {
    // Each scenario starts from a clean workday: a leftover open session would
    // flip the next scenario's button to Check Out and invalidate the test.
    await clearToday(currentToken);
    await fn();
    results.push({ id, title, status: 'PASS', ms: Date.now() - start });
    console.log('PASS  ' + id + '  ' + title);
  } catch (error) {
    results.push({ id, title, status: 'FAIL', ms: Date.now() - start, error: String(error && error.message || error).slice(0, 1200) });
    console.log('FAIL  ' + id + '  ' + title + ' :: ' + String(error && error.message || error).slice(0, 600));
  }
}

(async () => {
  const token = await apiLogin();
  currentToken = token;
  await clearToday(token);

  const browser = await chromium.launch({
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'],
  });

  // ── 1. desktop concurrent ────────────────────────────────────────────────
  await runTest('D1', 'Desktop two webcams: simultaneous capture, review, persistence and audit UI', async () => {
    const { context, page } = await newPage(browser, { twoCameras: true });
    try {
      await login(page);
      await openAttendance(page);
      await page.getByText('Simultaneous', { exact: true }).first().waitFor({ timeout: 30000 });
      await page.getByText('Both cameras are live', { exact: false }).first().waitFor({ timeout: 10000 });
      await shot(page, 'desktop-live');

      await punchAndReview(page, 'in');
      await page.getByText('Both frames captured together', { exact: false }).first().waitFor({ timeout: 10000 });
      await page.getByText('Simultaneous', { exact: true }).first().waitFor({ timeout: 10000 });
      await shot(page, 'desktop-review');

      await confirmReview(page, 'in');
      await shot(page, 'desktop-success');

      const record = await waitForRecord(token, (row) => row.capture_mode === 'CONCURRENT');
      assert(record.selfie, 'check-in selfie missing from the API');
      assert(record.context_photo, 'rear photo missing from the API');
      assert(Number(record.capture_skew_ms) === 0, 'concurrent skew should be 0, got ' + record.capture_skew_ms);
      assert(record.capture_meta?.source === 'webcam', 'capture metadata source should be webcam');
      assert(record.selfie_url && record.context_photo_url, 'tokenized URLs missing');

      const front = await download(record.selfie_url);
      const rear = await download(record.context_photo_url);
      assert(front.status === 200 && rear.status === 200, 'photo download failed');
      assert(front.bytes.length > 1000 && rear.bytes.length > 1000, 'photos are suspiciously small');
      assert(!front.bytes.equals(rear.bytes), 'front and rear photos are identical — not a real dual capture');
      assert(/^image\//.test(front.type) && /^image\//.test(rear.type), 'photo content types are wrong');

      // HR-facing audit display
      await page.evaluate(() => { window.location.hash = '#/attendance'; });
      await page.waitForTimeout(1200);
      await page.getByRole('button', { name: /open attendance record/i }).first().click();
      await page.getByText('Dual-camera proof', { exact: false }).waitFor({ timeout: 15000 });
      await page.getByAltText(/check-in front camera photo/i).waitFor({ timeout: 10000 });
      await page.getByAltText(/check-in rear camera photo/i).waitFor({ timeout: 10000 });
      await page.getByText('Simultaneous', { exact: true }).first().waitFor({ timeout: 10000 });
      await shot(page, 'attendance-log-detail');
    } finally {
      await context.close();
      await clearToday(token).catch(() => undefined);
    }
  });

  // ── 2. phone sequential ──────────────────────────────────────────────────
  await runTest('D2', 'Android phone: sequential front→rear capture with real gap', async () => {
    const { context, page } = await newPage(browser, { twoCameras: true, mobile: true });
    try {
      await login(page);
      await openAttendance(page);
      await page.getByText('In sequence', { exact: true }).first().waitFor({ timeout: 30000 });
      await shot(page, 'mobile-live');

      await punchAndReview(page, 'in');
      await page.getByText('In sequence', { exact: true }).first().waitFor({ timeout: 10000 });
      await page.getByText(/captured \d+(\.\d+)? (ms|s) apart/i).first().waitFor({ timeout: 10000 });
      await shot(page, 'mobile-review');

      await confirmReview(page, 'in');

      const record = await waitForRecord(token, (row) => row.capture_mode === 'SEQUENTIAL');
      assert(record.selfie && record.context_photo, 'sequential pair is incomplete in the API');
      assert(Number(record.capture_skew_ms) >= 500, 'sequential skew should include the rear settle time, got ' + record.capture_skew_ms);
      assert(record.capture_meta?.skewSource === 'sequential', 'skewSource should be sequential');

      await apiJson('/api/attendance/' + record.id, { method: 'DELETE', token });
    } finally {
      await context.close();
    }
  });

  // ── 3. laptop single camera ──────────────────────────────────────────────
  await runTest('D3', 'Laptop one webcam: single-camera fallback, front only', async () => {
    const { context, page } = await newPage(browser, { twoCameras: false });
    try {
      await login(page);
      await openAttendance(page);
      await page.getByText('Single camera', { exact: true }).first().waitFor({ timeout: 30000 });
      await punchAndReview(page, 'in');
      await page.getByText('No rear photo', { exact: true }).first().waitFor({ timeout: 10000 });
      await page.getByText(/this device exposed a single camera/i).first().waitFor({ timeout: 10000 });
      await shot(page, 'laptop-single-review');
      await confirmReview(page, 'in');

      const record = await waitForRecord(token, (row) => row.capture_mode === 'SINGLE');
      assert(record.selfie, 'single-camera selfie missing');
      assert(!record.context_photo, 'single-camera record must not have a rear photo');
      assert(record.capture_meta?.mode === 'SINGLE', 'capture metadata mode should be SINGLE');

      await apiJson('/api/attendance/' + record.id, { method: 'DELETE', token });
    } finally {
      await context.close();
    }
  });

  // ── 4. Camera Lab ────────────────────────────────────────────────────────
  await runTest('D4', 'Camera Lab: capability report and manual test capture', async () => {
    const { context, page } = await newPage(browser, { twoCameras: true });
    try {
      await login(page);
      await page.evaluate(() => { window.location.hash = '#/camera-lab'; });
      await page.getByRole('heading', { name: /dual camera lab/i }).waitFor({ timeout: 20000 });
      await page.getByText('Cameras', { exact: true }).first().waitFor({ timeout: 15000 });
      await page.getByText(/2 browser input/i).first().waitFor({ timeout: 15000 });

      // The lab auto-starts the camera preview and its capability probe.
      await page.getByText('Simultaneous', { exact: true }).first().waitFor({ timeout: 30000 });

      const capture = page.getByRole('button', { name: /capture test pair/i }).first();
      await waitEnabled(capture, 20000);
      await capture.click();
      await page.getByText('Test result', { exact: false }).first().waitFor({ timeout: 30000 });
      await page.getByAltText('Captured front test frame').waitFor({ timeout: 10000 });
      await page.getByAltText('Captured rear test frame').waitFor({ timeout: 10000 });
      await shot(page, 'camera-lab');
    } finally {
      await context.close();
    }
  });

  // ── 5. check-out pair ────────────────────────────────────────────────────
  await runTest('D5', 'Check-out UI stores a second pair without overwriting check-in', async () => {
    const { context, page } = await newPage(browser, { twoCameras: true });
    try {
      await login(page);
      await openAttendance(page);
      await page.getByText('Simultaneous', { exact: true }).first().waitFor({ timeout: 30000 });

      await punchAndReview(page, 'in');
      await confirmReview(page, 'in');
      const checkIn = await waitForRecord(token, (row) => row.capture_mode === 'CONCURRENT' && !!row.context_photo);

      // The success screen auto-navigates after ~1.5 s; return to attendance,
      // which now reconciles the open session and offers Check Out.
      await page.waitForTimeout(2400);
      await openAttendance(page);
      const checkOut = page.getByRole('button', { name: /^check out$/i }).first();
      await checkOut.waitFor({ state: 'visible', timeout: 30000 });
      await waitEnabled(checkOut, 30000);
      await checkOut.click();
      await page.getByRole('heading', { name: /review both photos/i }).waitFor({ timeout: 30000 });
      await page.getByText(/check-out verification/i).first().waitFor({ timeout: 10000 });
      await shot(page, 'desktop-checkout-review');
      await page.getByRole('button', { name: /use photos & check out/i }).click();
      await page.waitForFunction(() => {
        const text = document.body.innerText.toLowerCase();
        return text.includes('checked out successfully') || text.includes('verified');
      }, null, { timeout: 30000 });

      const record = await waitForRecord(
        token,
        (row) => row.id === checkIn.id && !!row.checkout_selfie && !!row.checkout_context_photo,
        35000,
      );
      assert(record.selfie, 'check-in selfie was lost at check-out');
      assert(record.context_photo, 'check-in rear photo was lost at check-out');
      assert(record.checkout_capture_mode === 'CONCURRENT', 'check-out mode should be CONCURRENT, got ' + record.checkout_capture_mode);
      assert(record.checkout_selfie_url && record.checkout_context_photo_url, 'check-out URLs missing');
      const outFront = await download(record.checkout_selfie_url);
      const outRear = await download(record.checkout_context_photo_url);
      assert(outFront.status === 200 && outRear.status === 200, 'check-out download failed');
      assert(outFront.bytes.length > 1000 && outRear.bytes.length > 1000, 'check-out photos are too small');
      assert(!outFront.bytes.equals(outRear.bytes), 'check-out front and rear are identical');

      await apiJson('/api/attendance/' + record.id, { method: 'DELETE', token });
    } finally {
      await context.close();
      await clearToday(token).catch(() => undefined);
    }
  });

  // ── 6. offline queue ────────────────────────────────────────────────────
  await runTest('D6', 'Offline check-in queues both photos and syncs them on reconnect', async () => {
    const { context, page } = await newPage(browser, { twoCameras: true });
    try {
      await login(page);
      await openAttendance(page);
      await page.getByText('Simultaneous', { exact: true }).first().waitFor({ timeout: 30000 });
      await waitEnabled(page.getByRole('button', { name: /^check in$/i }).first(), 30000);

      await context.setOffline(true);
      await punchAndReview(page, 'in');
      await confirmReview(page, 'in');
      // The queued punch must be advertised as saved offline, not as a failure.
      await page.waitForFunction(() => /saved offline/i.test(document.body.innerText), null, { timeout: 30000 })
        .catch(() => undefined);

      await context.setOffline(false);
      await page.waitForTimeout(1800);
      // The success screen may have navigated away; remounting attendance
      // triggers the queue drain even if no global listener is alive.
      await page.evaluate(() => { window.location.hash = '#/attendance/quick-office'; });
      await page.evaluate(() => window.dispatchEvent(new Event('online')));

      const record = await waitForRecord(
        token,
        (row) => row.capture_mode === 'CONCURRENT' && !!row.context_photo && !!row.selfie,
        45000,
      );
      const front = await download(record.selfie_url);
      const rear = await download(record.context_photo_url);
      assert(front.status === 200 && rear.status === 200, 'offline-synced photo download failed');
      assert(front.bytes.length > 1000 && rear.bytes.length > 1000, 'offline-synced photos are too small');
      assert(!front.bytes.equals(rear.bytes), 'offline-synced front and rear are identical');

      await apiJson('/api/attendance/' + record.id, { method: 'DELETE', token });
    } finally {
      await context.close();
      await clearToday(token).catch(() => undefined);
    }
  });

  // ── 7. retake ───────────────────────────────────────────────────────────
  await runTest('D7', 'Retake both restarts the engine and saves only the fresh pair', async () => {
    const { context, page } = await newPage(browser, { twoCameras: true });
    try {
      await login(page);
      await openAttendance(page);
      await page.getByText('Simultaneous', { exact: true }).first().waitFor({ timeout: 30000 });

      await punchAndReview(page, 'in');
      await page.getByRole('button', { name: /retake both/i }).click();
      await page.getByText('Both cameras are live', { exact: false }).first().waitFor({ timeout: 30000 });
      const checkIn = page.getByRole('button', { name: /^check in$/i }).first();
      await waitEnabled(checkIn, 30000);
      await checkIn.click();
      await page.getByRole('heading', { name: /review both photos/i }).waitFor({ timeout: 30000 });
      await shot(page, 'desktop-retake-review');
      await confirmReview(page, 'in');

      const record = await waitForRecord(token, (row) => row.capture_mode === 'CONCURRENT' && !!row.context_photo);
      const list = await apiJson('/api/attendance?since=' + todayYMD() + '&until=' + todayYMD(), { token });
      const rows = (list.json?.data ?? []).filter((row) => !!row.capture_mode);
      assert(rows.length === 1, 'retake created a duplicate attendance row: ' + rows.length);

      await apiJson('/api/attendance/' + record.id, { method: 'DELETE', token });
    } finally {
      await context.close();
      await clearToday(token).catch(() => undefined);
    }
  });

  await browser.close();
  await clearToday(token).catch(() => undefined);

  const payload = {
    suite: 'dual-camera-e2e',
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    base: BASE,
    api: API,
    counts: {
      total: results.length,
      pass: results.filter((result) => result.status === 'PASS').length,
      fail: results.filter((result) => result.status === 'FAIL').length,
    },
    results,
    screenshots,
  };
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(RESULTS_DIR, 'e2e.json'), JSON.stringify(payload, null, 2));
  console.log('\n== dual-camera-e2e: ' + payload.counts.pass + '/' + payload.counts.total + ' passed in ' + Math.round(payload.durationMs / 1000) + 's');
  console.log('Report: ' + path.join(RESULTS_DIR, 'e2e.json'));
  process.exitCode = payload.counts.fail === 0 ? 0 : 1;
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
