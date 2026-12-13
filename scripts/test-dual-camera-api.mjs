#!/usr/bin/env node
/**
 * Dual-camera API integration test.
 *
 * Boots the real Express server against a real Postgres database, then drives
 * the same endpoints the app uses:
 *
 *   POST   /api/attendance
 *   POST   /api/uploads/photo/:id/checkin/{selfie,context}
 *   PATCH  /api/attendance/:id                 (check-out)
 *   POST   /api/uploads/photo/:id/checkout/{selfie,context}
 *   GET    /api/attendance?selfieUrls=1
 *   GET    /api/uploads/selfie-url/:id
 *   GET    /api/uploads/photo/:id/:stage/:kind (tokenized download)
 *
 * Safety: refuses to run against a database whose URL does not contain
 * test / dualcam / scratch. It deletes its own attendance row afterwards.
 *
 * Usage:
 *   DATABASE_URL=postgres://user@127.0.0.1:5432/fieldmark_dualcam_test \
 *     node scripts/test-dual-camera-api.mjs
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SERVER_DIR = path.join(ROOT, 'server');
const REPORT_DIR = path.join(ROOT, 'reports', 'dual-camera');

const PORT = Number(process.env.DUALCAM_TEST_PORT || 8099);
const BASE = 'http://127.0.0.1:' + PORT;
const DATABASE_URL = process.env.DATABASE_URL || 'postgres://localhost:5432/fieldmark_dualcam_test';
if (!/test|dualcam|scratch/i.test(DATABASE_URL)) {
  console.error('Refusing to run: DATABASE_URL must point at a test database (contains test/dualcam/scratch).');
  process.exit(2);
}

// Valid 1x1 PNG (PNG signature + IEND); enough for the server's content check.
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=',
  'base64',
);
const PNG_1PX_ALT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const checks = [];
const startedAt = Date.now();
let server = null;
const serverLines = [];
let dataDir = '';

const record = (name, fn) => {
  const t0 = Date.now();
  try {
    const detail = fn();
    checks.push({ name, status: 'PASS', ms: Date.now() - t0, detail });
    console.log('PASS  ' + name + (detail ? ' — ' + detail : ''));
  } catch (err) {
    checks.push({ name, status: 'FAIL', ms: Date.now() - t0, error: err.message });
    console.log('FAIL  ' + name + ' — ' + err.message);
    throw err;
  }
};

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForReady(timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (server && server.exitCode !== null) {
      throw new Error('server exited early (code ' + server.exitCode + '):\n' + serverLines.slice(-40).join('\n'));
    }
    try {
      const res = await fetch(BASE + '/api/ready');
      if (res.ok) {
        const body = await res.json();
        if (body?.db?.ok) return body;
      }
    } catch (err) {
      lastError = err;
    }
    await sleep(300);
  }
  throw new Error('server did not become ready: ' + (lastError?.message || 'timeout') + '\n' + serverLines.slice(-40).join('\n'));
}

async function api(pathname, { method = 'GET', token, body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + pathname, {
    method,
    headers,
    body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  let json = null;
  try { json = await res.json(); } catch { /* binary or empty */ }
  return { status: res.status, ok: res.ok, json };
}

async function upload(pathname, token, bytes, filename, fields = {}) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'image/png' }), filename);
  for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
  return api(pathname, { method: 'POST', token, form });
}

async function download(url) {
  const res = await fetch(url);
  const buffer = Buffer.from(await res.arrayBuffer());
  return { status: res.status, ok: res.ok, type: res.headers.get('content-type') || '', bytes: buffer };
}

async function main() {
  // ── server lifecycle ─────────────────────────────────────────────────────
  dataDir = mkdtempSync(path.join(tmpdir(), 'dualcam-api-data-'));
  console.log('Starting API on ' + BASE + ' with DB ' + DATABASE_URL);
  server = spawn(path.join(SERVER_DIR, 'node_modules', '.bin', 'tsx'), ['src/index.ts'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      DATABASE_URL,
      PORT: String(PORT),
      DATA_DIR: dataDir,
      JWT_SECRET: 'dualcam-api-test-secret-0123456789abcdef',
      SEED_ADMIN_PASSWORD: 'gracewood123',
      RATE_LIMIT_DISABLED: 'true',
      LOG_REQUESTS: 'false',
      NODE_ENV: 'development',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const capture = (chunk) => {
    const text = String(chunk);
    serverLines.push(text);
    if (serverLines.length > 400) serverLines.shift();
  };
  server.stdout.on('data', capture);
  server.stderr.on('data', capture);

  const ready = await waitForReady();
  record('API boots, migrates and seeds', () => ready?.status || 'ready');

  // ── auth ─────────────────────────────────────────────────────────────────
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@gracewood.example', password: 'gracewood123' },
  });
  assert(login.status === 200 && login.json?.accessToken, 'login failed: ' + login.status);
  const token = login.json.accessToken;
  record('Admin login', () => 'JWT issued');

  // ── reset our test days ──────────────────────────────────────────────────
  const testDate = '2001-01-01';
  const onTimeDate = '2001-01-02';
  let removed = 0;
  for (const day of [testDate, onTimeDate]) {
    const existing = await api('/api/attendance?since=' + day + '&until=' + day + '&maxRows=1000', { token });
    for (const row of existing.json?.data ?? []) {
      await api('/api/attendance/' + row.id, { method: 'DELETE', token });
      removed += 1;
    }
  }
  record('Clean test days', () => removed + ' prior row(s) removed');

  // ── check-in row ─────────────────────────────────────────────────────────
  const created = await api('/api/attendance', {
    method: 'POST',
    token,
    body: {
      date: testDate,
      check_in: testDate + 'T09:00:00.000Z',
      status: 'PRESENT',
      duty_type: 'FACTORY',
    },
  });
  assert(created.status === 201 && created.json?.data?.id, 'attendance create failed: ' + created.status + ' ' + JSON.stringify(created.json));
  const recordId = created.json.data.id;
  assert(
    created.json.data.status === 'LATE',
    'server should derive LATE for a FACTORY punch at 14:30 IST against 09:00+10m, got ' + created.json.data.status,
  );
  record('POST /api/attendance', () => recordId);

  // ── ABSENT rows are not open duty sessions ────────────────────────────────
  const absentRow = await api('/api/attendance', {
    method: 'POST',
    token,
    body: { date: onTimeDate, status: 'ABSENT', remarks: '[Manual Entry] audit check' },
  });
  assert(absentRow.status === 201 && absentRow.json?.data?.id, 'ABSENT create failed: ' + absentRow.status);
  const openAfterAbsent = await api('/api/attendance/open', { token });
  const openIds = (openAfterAbsent.json?.data ?? []).map((r) => r.id);
  assert(
    !openIds.includes(absentRow.json.data.id),
    'a manual ABSENT row must not be returned as an open session',
  );
  record('Manual ABSENT row is not an open session', () => 'filtered by /api/attendance/open');
  await api('/api/attendance/' + absentRow.json.data.id, { method: 'DELETE', token });

  // Late detection is not OFFICE-only and does not trust the client's stale
  // status. Verify the other side of the boundary too, in the org timezone.
  const onTime = await api('/api/attendance', {
    method: 'POST',
    token,
    body: {
      date: onTimeDate,
      check_in: onTimeDate + 'T03:30:00.000Z', // 09:00 Asia/Kolkata
      status: 'PRESENT',
      duty_type: 'OFFICE',
    },
  });
  assert(onTime.status === 201, 'on-time attendance create failed: ' + onTime.status + ' ' + JSON.stringify(onTime.json));
  assert(
    onTime.json.data.status === 'PRESENT',
    'server should derive PRESENT for a 09:00 IST punch, got ' + onTime.json.data.status,
  );
  await api('/api/attendance/' + onTime.json.data.id, { method: 'DELETE', token });
  record(
    'Server derives status from shift + org timezone',
    () => 'FACTORY 14:30 IST → LATE · OFFICE 09:00 IST → PRESENT',
  );

  // ── dual photo uploads ───────────────────────────────────────────────────
  const captureMeta = {
    mode: 'CONCURRENT',
    source: 'webcam',
    skewMs: 4,
    skewSource: 'same-frame',
    environment: 'integration-test',
    capabilities: { native: false, simultaneous: true, sequential: true, videoInputs: 2 },
  };
  const fields = { captureMode: 'CONCURRENT', skewMs: '4', captureMeta: JSON.stringify(captureMeta) };

  const selfieUpload = await upload(
    '/api/uploads/photo/' + recordId + '/checkin/selfie', token, PNG_1PX, 'checkin-selfie.png', fields);
  assert(selfieUpload.status === 200, 'selfie upload failed: ' + selfieUpload.status + ' ' + JSON.stringify(selfieUpload.json));
  const contextUpload = await upload(
    '/api/uploads/photo/' + recordId + '/checkin/context', token, PNG_1PX_ALT, 'checkin-context.png', fields);
  assert(contextUpload.status === 200, 'context upload failed: ' + contextUpload.status + ' ' + JSON.stringify(contextUpload.json));
  record('Upload check-in front + rear', () => selfieUpload.json?.path + ' · ' + contextUpload.json?.path);

  // ── read back ────────────────────────────────────────────────────────────
  const list = await api('/api/attendance?since=' + testDate + '&until=' + testDate + '&selfieUrls=1', { token });
  const row = (list.json?.data ?? []).find((item) => item.id === recordId);
  assert(row, 'created row was not returned by GET /api/attendance');
  assert(row.selfie, 'check-in selfie column is empty');
  assert(row.context_photo, 'check-in context_photo column is empty');
  assert(row.capture_mode === 'CONCURRENT', 'capture_mode was not stored: ' + row.capture_mode);
  assert(Number(row.capture_skew_ms) === 4, 'capture_skew_ms was not stored: ' + row.capture_skew_ms);
  assert(row.capture_meta?.skewSource === 'same-frame', 'capture_meta was not stored');
  assert(row.selfie_url && row.context_photo_url, 'GET did not mint both check-in URLs');
  record('GET /api/attendance exposes both photos', () => 'mode=' + row.capture_mode + ' skew=' + row.capture_skew_ms + 'ms');

  // ── tokenized downloads ──────────────────────────────────────────────────
  const front = await download(row.selfie_url);
  const rear = await download(row.context_photo_url);
  assert(front.status === 200 && front.bytes.length > 0, 'front download failed: ' + front.status);
  assert(rear.status === 200 && rear.bytes.length > 0, 'rear download failed: ' + rear.status);
  assert(front.bytes.equals(PNG_1PX), 'front download bytes do not match the upload');
  assert(rear.bytes.equals(PNG_1PX_ALT), 'rear download bytes do not match the upload');
  record('Tokenized photo downloads', () => front.bytes.length + ' + ' + rear.bytes.length + ' bytes');

  const urlResponse = await api('/api/uploads/selfie-url/' + recordId, { token });
  assert(urlResponse.status === 200, 'selfie-url failed: ' + urlResponse.status);
  assert(urlResponse.json?.url && urlResponse.json?.contextUrl, 'selfie-url response missing url/contextUrl');
  record('GET /api/uploads/selfie-url returns both check-in URLs', () => 'url + contextUrl');

  // ── location ping token + batch (native worker contract) ────────────────
  const pingTokenResponse = await api('/api/pings/token', { method: 'POST', token });
  assert(pingTokenResponse.status === 200, 'ping token request failed: ' + pingTokenResponse.status + ' ' + JSON.stringify(pingTokenResponse.json));
  assert(pingTokenResponse.json?.token && pingTokenResponse.json?.attendanceId, 'ping token response missing token/attendanceId');
  const pingToken = pingTokenResponse.json.token;
  assert(pingTokenResponse.json.attendanceId === recordId, 'ping token bound to the wrong attendance row');
  record('Ping token is issued for the open session', () => '48h, one attendance row');

  const batchResponse = await api('/api/pings', {
    method: 'POST',
    token: pingToken,
    body: {
      pings: [
        { latitude: 23.8, longitude: 90.4, accuracy: 20, capturedAt: testDate + 'T10:00:00.000Z' },
        { latitude: 23.81, longitude: 90.41, accuracy: 25, capturedAt: testDate + 'T10:15:00.000Z' },
      ],
    },
  });
  assert(batchResponse.status === 201, 'batch ping failed: ' + batchResponse.status + ' ' + JSON.stringify(batchResponse.json));
  assert(batchResponse.json?.inserted === 2, 'expected 2 inserted pings, got ' + JSON.stringify(batchResponse.json));
  assert(batchResponse.json?.sessionClosed === false, 'open session should report sessionClosed=false');
  record('Batch pings accepted with the session token', () => '2 rows');

  const dupReplay = await api('/api/pings', {
    method: 'POST',
    token: pingToken,
    body: {
      pings: [
        { latitude: 23.8, longitude: 90.4, accuracy: 20, capturedAt: testDate + 'T10:00:00.000Z' },
      ],
    },
  });
  assert(dupReplay.status === 201 && dupReplay.json?.inserted === 0, 'duplicate ping replay should insert 0 rows, got ' + JSON.stringify(dupReplay.json));
  record('Duplicate ping replay is deduplicated', () => '0 inserted');

  const pingTrail = await api('/api/pings?date=' + testDate, { token });
  assert(pingTrail.status === 200, 'ping trail failed: ' + pingTrail.status);
  const trailRows = pingTrail.json?.data ?? [];
  assert(trailRows.length >= 2, 'ping trail missing rows: ' + trailRows.length);
  assert(trailRows.some((p) => Number(p.latitude) === 23.8), 'ping trail missing the first point');
  record('Ping trail returns the stored points', () => trailRows.length + ' rows');

  const badPingToken = await api('/api/pings', {
    method: 'POST',
    token: 'not-a-ping-token',
    body: { latitude: 23.8, longitude: 90.4 },
  });
  assert(badPingToken.status === 401, 'invalid ping token should be 401, got ' + badPingToken.status);
  record('Invalid ping token rejected', () => '401');



  // Replacing a photo with a different extension must not leave the old file
  // behind (the row now points at the .jpg; the earlier .png must be gone).
  const replaced = await upload(
    '/api/uploads/photo/' + recordId + '/checkin/selfie', token, PNG_1PX, 'checkin-selfie.jpg', fields);
  assert(replaced.status === 200, 'replacement upload failed: ' + replaced.status);
  const replaceDir = path.join(dataDir, 'selfies', recordId);
  const selfieFiles = readdirSync(replaceDir).filter((name) => name.startsWith('checkin-selfie.'));
  assert(selfieFiles.length === 1, 'orphan selfie files remain: ' + selfieFiles.join(', '));
  assert(selfieFiles[0].endsWith('.jpg'), 'new extension was not kept: ' + selfieFiles.join(', '));
  record('Replacing a photo removes the old extension', () => selfieFiles.join(', '));

  // ── check-out pair ───────────────────────────────────────────────────────
  const checkout = await api('/api/attendance/' + recordId, {
    method: 'PATCH',
    token,
    body: { check_out: testDate + 'T18:00:00.000Z' },
  });
  assert(checkout.status === 200, 'check-out PATCH failed: ' + checkout.status + ' ' + JSON.stringify(checkout.json));

  const checkoutFields = {
    captureMode: 'SEQUENTIAL',
    skewMs: '1840',
    captureMeta: JSON.stringify({ ...captureMeta, mode: 'SEQUENTIAL', skewMs: 1840, skewSource: 'sequential' }),
  };
  const outSelfie = await upload(
    '/api/uploads/photo/' + recordId + '/checkout/selfie', token, PNG_1PX, 'checkout-selfie.png', checkoutFields);
  const outContext = await upload(
    '/api/uploads/photo/' + recordId + '/checkout/context', token, PNG_1PX_ALT, 'checkout-context.png', checkoutFields);
  assert(outSelfie.status === 200, 'check-out selfie upload failed: ' + outSelfie.status);
  assert(outContext.status === 200, 'check-out context upload failed: ' + outContext.status);
  record('Upload check-out front + rear', () => outSelfie.json?.path + ' · ' + outContext.json?.path);

  const list2 = await api('/api/attendance?since=' + testDate + '&until=' + testDate + '&selfieUrls=1', { token });
  const row2 = (list2.json?.data ?? []).find((item) => item.id === recordId);
  assert(row2, 'row disappeared after check-out');
  assert(row2.selfie === row.selfie || row2.selfie, 'check-in selfie was lost');
  assert(row2.context_photo === row.context_photo || row2.context_photo, 'check-in context photo was lost');
  assert(row2.checkout_selfie && row2.checkout_context_photo, 'check-out photos are missing');
  assert(row2.checkout_capture_mode === 'SEQUENTIAL', 'checkout capture_mode was not stored');
  assert(Number(row2.checkout_capture_skew_ms) === 1840, 'checkout capture_skew_ms was not stored');
  assert(row2.checkout_selfie_url && row2.checkout_context_photo_url, 'check-out URLs were not minted');
  record('Check-out pair coexists with the check-in pair', () => '4 photos on one row');

  const outFront = await download(row2.checkout_selfie_url);
  const outRear = await download(row2.checkout_context_photo_url);
  assert(outFront.status === 200 && outRear.status === 200, 'check-out download failed');
  assert(outFront.bytes.equals(PNG_1PX) && outRear.bytes.equals(PNG_1PX_ALT), 'check-out bytes do not match');
  record('Check-out tokenized downloads', () => outFront.bytes.length + ' + ' + outRear.bytes.length + ' bytes');

  // The worker may be offline at check-out; its final flush uses the old
  // session token and is accepted only for pings captured inside the session.
  const closedFlush = await api('/api/pings', {
    method: 'POST',
    token: pingToken,
    body: {
      pings: [
        { latitude: 23.82, longitude: 90.42, accuracy: 15, capturedAt: testDate + 'T12:00:00.000Z' },
        { latitude: 24.0, longitude: 91.0, accuracy: 15, capturedAt: testDate + 'T20:00:00.000Z' },
      ],
    },
  });
  assert(closedFlush.status === 201, 'closed-session flush failed: ' + closedFlush.status + ' ' + JSON.stringify(closedFlush.json));
  assert(closedFlush.json?.inserted === 1, 'closed-session flush should keep only the in-session ping, got ' + JSON.stringify(closedFlush.json));
  assert(closedFlush.json?.sessionClosed === true, 'closed-session flush should report sessionClosed=true, got ' + JSON.stringify(closedFlush.json));
  assert(closedFlush.json?.dropped === 1, 'closed-session flush should report dropped=1, got ' + JSON.stringify(closedFlush.json));
  const closedTrail = await api('/api/pings?date=' + testDate, { token });
  const closedRows = closedTrail.json?.data ?? [];
  assert(closedRows.some((p) => Number(p.latitude) === 23.82), 'in-session flush ping missing');
  assert(closedRows.every((p) => Number(p.latitude) !== 24.0), 'post-check-out ping was stored');
  record('Closed-session flush keeps only in-session pings', () => '1 inserted, 1 dropped');

  // ── security / validation ────────────────────────────────────────────────
  const noAuth = await fetch(BASE + '/api/uploads/photo/' + recordId + '/checkin/selfie');
  assert(noAuth.status === 401, 'photo download without auth should be 401, got ' + noAuth.status);
  const badToken = await fetch(BASE + '/api/uploads/photo/' + recordId + '/checkin/selfie?token=not-a-token');
  assert(badToken.status === 401, 'photo download with a bad token should be 401, got ' + badToken.status);
  record('Private photos reject unauthenticated access', () => '401 without / with bad token');

  const badStage = await upload(
    '/api/uploads/photo/' + recordId + '/nope/selfie', token, PNG_1PX, 'x.png', {});
  assert(badStage.status === 404, 'invalid stage should be 404, got ' + badStage.status);
  record('Invalid stage is rejected before any file write', () => '404');

  const badUuid = await fetch(BASE + '/api/uploads/photo/not-a-uuid/checkin/selfie');
  assert(badUuid.status === 404, 'non-UUID photo download should be 404, got ' + badUuid.status);
  record('Non-UUID photo ids return 404 (not 500)', () => '404');

  const fakeImage = await upload(
    '/api/uploads/photo/' + recordId + '/checkin/context', token, Buffer.from('not really a png'), 'fake.png', {});
  assert(fakeImage.status === 400, 'invalid image bytes should be 400, got ' + fakeImage.status);
  record('Non-image bytes are rejected', () => '400');

  const missing = await upload(
    '/api/uploads/photo/00000000-0000-4000-8000-000000000000/checkin/selfie', token, PNG_1PX, 'x.png', {});
  assert(missing.status === 404, 'unknown record should be 404, got ' + missing.status);
  record('Unknown record is rejected', () => '404');

  // ── employee-facing reads after the hardening pass ───────────────────────
  // Every employee's leave-day maths needs shift_overrides; it used to be 403.
  const employeeEmail = 'verify-employee-' + Date.now() + '@example.test';
  const provisioned = await api('/api/employees', {
    method: 'POST',
    token,
    body: {
      email: employeeEmail,
      name: 'Verify Employee',
      role: 'EMPLOYEE',
      department: 'Operations',
      designation: 'Installer',
      status: 'ACTIVE',
      verified: true,
      password: 'gracewood123',
    },
  });
  assert(provisioned.status === 201, 'employee provisioning failed: ' + provisioned.status + ' ' + JSON.stringify(provisioned.json));
  // POST /api/employees answers { employee }; every other route uses { data }.
  const employeeId = provisioned.json.employee.id;
  const employeeLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: employeeEmail, password: 'gracewood123' },
  });
  assert(employeeLogin.status === 200 && employeeLogin.json?.accessToken, 'employee login failed: ' + employeeLogin.status);
  const employeeToken = employeeLogin.json.accessToken;

  const overridesRead = await api('/api/settings/shift_overrides', { token: employeeToken });
  assert(overridesRead.status === 200, 'employees must be able to read shift_overrides, got ' + overridesRead.status);
  record('Employee can read shift_overrides', () => '200');

  const busiest = await api('/api/settings/review_config', { token: employeeToken });
  assert(busiest.status === 200, 'employees must be able to read review_config, got ' + busiest.status);
  const adminOnly = await api('/api/settings/notification_config', { token: employeeToken });
  assert(adminOnly.status === 403, 'notification_config must stay ADMIN/HR-only, got ' + adminOnly.status);
  record('Settings read allowlist enforced', () => 'review_config 200, notification_config 403');

  const createdLeave = await api('/api/leaves', {
    method: 'POST',
    token: employeeToken,
    body: {
      start_date: '2027-03-01',
      end_date: '2027-03-01',
      type: 'ANNUAL',
      reason: 'API verification',
    },
  });
  assert(createdLeave.status === 201, 'leave create failed: ' + createdLeave.status + ' ' + JSON.stringify(createdLeave.json));
  const allLeaves = await api('/api/leaves?status=ALL', { token: employeeToken });
  assert(allLeaves.status === 200, 'status=ALL must be accepted, got ' + allLeaves.status);
  assert(
    (allLeaves.json?.data ?? []).some((leave) => leave.id === createdLeave.json.data.id),
    'status=ALL must include the created request, got ' + JSON.stringify(allLeaves.json).slice(0, 200),
  );
  const badStatus = await api('/api/leaves?status=NOPE', { token: employeeToken });
  assert(badStatus.status === 400, 'unknown status filter must be 400, got ' + badStatus.status);
  record('Leave status filter: ALL = all, unknown = 400', () => 'rows + 400');

  // Clean up the throwaway employee (cascades their leave).
  const employeeRemoved = await api('/api/employees/' + employeeId, { method: 'DELETE', token });
  assert(employeeRemoved.status === 200, 'employee cleanup failed: ' + employeeRemoved.status);

  // ── cleanup ──────────────────────────────────────────────────────────────
  const deleted = await api('/api/attendance/' + recordId, { method: 'DELETE', token });
  assert(deleted.status === 200, 'cleanup delete failed: ' + deleted.status);
  const photoDir = path.join(dataDir, 'selfies', recordId);
  assert(!existsSync(photoDir), 'private photo folder still exists after delete: ' + photoDir);
  const afterDelete = await download(row.selfie_url);
  assert(afterDelete.status === 404, 'deleted record photo should be 404, got ' + afterDelete.status);
  record('Deleting a record removes its private photos', () => 'folder removed + URL 404');

  return { recordId, checks };
}

let payload = null;
try {
  payload = await main();
  console.log('\nDual-camera API integration: ' + checks.filter((c) => c.status === 'PASS').length + '/' + checks.length + ' passed');
} catch (err) {
  console.error('\nDual-camera API integration FAILED:', err.message);
  if (serverLines.length) console.error(serverLines.slice(-25).join('\n'));
  process.exitCode = 1;
} finally {
  if (server) {
    server.kill('SIGTERM');
    await sleep(600);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
  if (!process.env.KEEP_DATA && dataDir) {
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  mkdirSync(REPORT_DIR, { recursive: true });
  const report = {
    suite: 'dual-camera-api',
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    database: DATABASE_URL,
    counts: {
      total: checks.length,
      pass: checks.filter((c) => c.status === 'PASS').length,
      fail: checks.filter((c) => c.status === 'FAIL').length,
    },
    checks,
    recordId: payload?.recordId ?? null,
  };
  const reportPath = path.join(REPORT_DIR, 'api-integration.json');
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log('Report: ' + reportPath);
}
