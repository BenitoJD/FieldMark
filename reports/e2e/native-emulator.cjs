#!/usr/bin/env node
'use strict';
/**
 * Native Android emulator test (page-level CDP).
 *
 * Playwright's connectOverCDP needs browser context management, which the
 * Android WebView DevTools endpoint does not implement. This drives the page
 * over its own WebSocket instead: Runtime.evaluate + Page.captureScreenshot.
 *
 * Prerequisites:
 *   - emulator booted with front + back cameras
 *   - app installed and running
 *   - adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>
 *   - API on http://127.0.0.1:8090
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const DEVTOOLS = process.env.DEVTOOLS_URL || 'http://127.0.0.1:9222';
const API = process.env.E2E_API || 'http://127.0.0.1:8090';
const WEBVIEW_ORIGIN = process.env.WEBVIEW_ORIGIN || '10.0.2.2:8090';
const OUT = path.resolve(__dirname, '../../reports/dual-camera');
const SCREENS = path.join(OUT, 'screens');
fs.mkdirSync(SCREENS, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const todayYMD = () => {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
};

async function apiJson(pathname, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + pathname, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, ok: res.ok, json };
}

async function connectPage() {
  const list = await (await fetch(DEVTOOLS + '/json')).json();
  const target = list.find((page) => page.type === 'page' && String(page.url).includes(WEBVIEW_ORIGIN)) || list[0];
  assert(target?.webSocketDebuggerUrl, 'no debuggable WebView page');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let messageId = 0;
  const pending = new Map();
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++messageId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  ws.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString()); } catch { return; }
    if (message.id && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else entry.resolve(message.result);
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', () => reject(new Error('WebView DevTools websocket failed')));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  return { ws, send, target };
}

async function main() {
  const checks = [];
  const check = (name, detail) => {
    checks.push({ name, status: 'PASS', detail });
    console.log('PASS  ' + name + (detail ? ' — ' + detail : ''));
  };

  const { ws, send, target } = await connectPage();
  console.log('Attached to ' + target.url);
  check('Attach to the native WebView', target.url);

  const evaluate = async (expression, timeoutMs = 90000) => {
    const result = await Promise.race([
      send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), timeoutMs)),
    ]);
    if (result.exceptionDetails) {
      const description = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
      throw new Error('evaluate failed: ' + description);
    }
    return result.result.value;
  };

  const body = () => evaluate('document.body.innerText');
  const waitFor = async (predicate, description, timeout = 30000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        if (await predicate()) return;
      } catch { /* page still navigating */ }
      await sleep(300);
    }
    let text = '';
    try { text = await body(); } catch { /* ignore */ }
    throw new Error('timeout waiting for ' + description + '\nBODY:\n' + String(text).slice(0, 2500));
  };
  const clickButton = async (text, { exact = false, timeout = 20000 } = {}) => {
    const wanted = text.toLowerCase().replace(/\s+/g, ' ').trim();
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const clicked = await evaluate(`(() => {
        const wanted = ${JSON.stringify(wanted)};
        const exact = ${exact ? 'true' : 'false'};
        const buttons = Array.from(document.querySelectorAll('button'));
        const el = buttons.find((button) => {
          if (button.disabled) return false;
          const value = (button.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          return exact ? value === wanted : value.includes(wanted);
        });
        if (!el) return false;
        el.scrollIntoView({ block: 'center' });
        el.click();
        return true;
      })()`);
      if (clicked) return;
      await sleep(300);
    }
    throw new Error('button not found/enabled: ' + text);
  };
  const screenshot = async (name) => {
    console.log('  screenshot: ' + name);
    const result = await Promise.race([
      send('Page.captureScreenshot', { format: 'png' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('screenshot timeout')), 45000)),
    ]);
    const file = path.join(SCREENS, name + '.png');
    fs.writeFileSync(file, Buffer.from(result.data, 'base64'));
    return file;
  };

  // Login (the app may already be authenticated after a relaunch)
  const needsLogin = await evaluate('!!document.querySelector("#login-email")');
  if (needsLogin) {
    await evaluate(`(() => {
    const setValue = (selector, value) => {
      const el = document.querySelector(selector);
      if (!el) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    };
    setValue('#login-email', 'admin@gracewood.example');
    setValue('#login-password', 'gracewood123');
      const submit = document.querySelector('button[type=submit]');
      if (submit) submit.click();
      return true;
    })()`);
    await sleep(1500);
  }
  await waitFor(async () => !(await evaluate('!!document.querySelector("#login-email")')), 'signed-in state', 30000);
  check(needsLogin ? 'Log in inside the Capacitor app' : 'Reuse the existing native session', 'authenticated');

  // Camera Lab
  console.log('  opening Camera Lab');
  await evaluate('location.hash = "#/camera-lab"');
  await waitFor(async () => (await body()).includes('Dual Camera Lab'), 'Camera Lab heading', 20000);
  await waitFor(async () => (await body()).includes('Native Camera2 plugin'), 'native capability card', 30000);
  await sleep(3000);
  const capabilityText = await body();
  assert(!/not installed in this build/i.test(capabilityText), 'native plugin is not installed:\n' + capabilityText.slice(0, 2000));
  assert(!/Using the browser camera engine/i.test(capabilityText), 'engine fell back to the browser camera path');
  const apiLine = capabilityText.match(/API \d+[^\n]*/)?.[0] || 'native plugin available';
  const modeLabel = capabilityText.match(/^(SIMULTANEOUS|IN SEQUENCE|SINGLE CAMERA|MANUAL PHOTOS)$/m)?.[0] || 'UNKNOWN';
  check('Native Capacitor plugin is registered', apiLine);
  check('Camera Lab selects a native capture mode', modeLabel);
  await screenshot('native-emulator-capabilities');

  console.log('  clicking Capture test pair (native plugin)');
  await clickButton('Capture test pair');
  console.log('  waiting for the native capture result');
  await waitFor(async () => (await body()).toLowerCase().includes('test result'), 'native capture result', 120000);
  console.log('  native capture result rendered');
  await sleep(800);

  const resultInfo = await evaluate(`(() => {
    const images = Array.from(document.querySelectorAll('img[alt^="Captured"]'));
    return {
      text: document.body.innerText,
      images: images.map((image) => ({
        alt: image.alt,
        // JPEG data URLs share the same header; compare length + tail instead.
        prefix: image.src.slice(0, 40),
        tail: image.src.slice(-60),
        width: image.naturalWidth,
        height: image.naturalHeight,
        bytes: image.src.length,
      })),
    };
  })()`);
  const frontImage = resultInfo.images.find((image) => image.alt.includes('front'));
  const rearImage = resultInfo.images.find((image) => image.alt.includes('rear'));
  assert(frontImage && frontImage.width > 0, 'native front photo is missing or empty');
  assert(rearImage && rearImage.width > 0, 'native rear photo is missing or empty');
  assert(
    frontImage.bytes !== rearImage.bytes || frontImage.tail !== rearImage.tail,
    'native front and rear photos are the same payload',
  );
  const skewMatch = resultInfo.text.match(/Skew\s*\n?\s*(\d+) ms/i);
  const modeMatch = resultInfo.text.match(/\n\s*Mode\s*\n\s*(Simultaneous|In sequence|Single camera|Manual photos)/i);
  check(
    'Native Camera2 capture returns two different photos',
    frontImage.width + 'x' + frontImage.height + ' + ' + rearImage.width + 'x' + rearImage.height +
      ', skew ' + (skewMatch?.[1] ?? '?') + ' ms, mode ' + (modeMatch?.[1] ?? '?'),
  );
  await screenshot('native-emulator-capture');

  // Attendance check-in with the native pair.
  console.log('  opening attendance');
  await evaluate('location.hash = "#/attendance/quick-office"');
  await waitFor(async () => {
    const text = await body();
    const lower = text.toLowerCase();
    return lower.includes('check in') || lower.includes('check in without location');
  }, 'attendance screen', 30000);
  await sleep(1200);

  const skipExists = await evaluate(`Array.from(document.querySelectorAll('button')).some((button) => /check in without location/i.test(button.textContent || ''))`);
  if (skipExists) {
    await clickButton('Check in without location', { exact: true });
    await evaluate(`(() => {
      const input = Array.from(document.querySelectorAll('input')).find((el) => /why is your location/i.test(el.placeholder || ''));
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'Native emulator dual-camera test');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(400);
  }

  console.log('  starting native check-in capture');
  await clickButton('Check In', { exact: true, timeout: 30000 });
  await waitFor(async () => (await body()).includes('Review both photos'), 'capture review', 120000);
  console.log('  review rendered');
  const reviewText = await body();
  assert(/Simultaneous|In sequence|Single camera|Manual photos/i.test(reviewText), 'review has no capture mode');
  await screenshot('native-emulator-review');

  await clickButton('Use photos & check in', { timeout: 20000 });
  await waitFor(async () => {
    const text = (await body()).toLowerCase();
    return text.includes('checked in successfully') || text.includes('verified');
  }, 'successful native punch', 60000);
  check('Native attendance punch completes', 'review confirmed');

  // Verify on the server.
  const login = await apiJson('/api/auth/login', { method: 'POST', body: { email: 'admin@gracewood.example', password: 'gracewood123' } });
  assert(login.ok, 'api login failed');
  const token = login.json.accessToken;
  const deadline = Date.now() + 30000;
  let record = null;
  while (Date.now() < deadline) {
    const list = await apiJson('/api/attendance?since=' + todayYMD() + '&until=' + todayYMD() + '&selfieUrls=1', { token });
    record = (list.json?.data ?? []).find((row) => row.selfie && row.capture_mode);
    if (record) break;
    await sleep(500);
  }
  assert(record, 'native punch did not reach the API');
  assert(record.context_photo, 'native rear photo was not stored');
  assert(['SEQUENTIAL', 'CONCURRENT', 'SINGLE'].includes(record.capture_mode), 'unexpected capture mode ' + record.capture_mode);
  check('Server stored the native pair', 'mode ' + record.capture_mode + ', skew ' + record.capture_skew_ms + ' ms');

  const frontBytes = Buffer.from(await (await fetch(record.selfie_url)).arrayBuffer());
  const rearBytes = Buffer.from(await (await fetch(record.context_photo_url)).arrayBuffer());
  assert(frontBytes.length > 1000 && rearBytes.length > 1000, 'stored photos are too small');
  assert(!frontBytes.equals(rearBytes), 'stored native photos are identical');
  check('Native photos round-trip through the API', frontBytes.length + ' + ' + rearBytes.length + ' bytes');

  await apiJson('/api/attendance/' + record.id, { method: 'DELETE', token });

  fs.writeFileSync(path.join(OUT, 'native-emulator.json'), JSON.stringify({
    suite: 'dual-camera-native-emulator',
    generatedAt: new Date().toISOString(),
    page: target.url,
    capability: apiLine,
    mode: modeMatch?.[1] ?? modeLabel,
    skewMs: skewMatch?.[1] ?? null,
    images: resultInfo.images,
    record: {
      id: record.id,
      capture_mode: record.capture_mode,
      capture_skew_ms: record.capture_skew_ms,
      selfie: record.selfie,
      context_photo: record.context_photo,
    },
    checks,
  }, null, 2));

  console.log('\nNative emulator test passed: ' + checks.length + ' checks');
  ws.close();
  process.exit(0);
}

main().catch((error) => {
  console.error('NATIVE EMULATOR TEST FAILED:', error.message);
  process.exit(1);
});
