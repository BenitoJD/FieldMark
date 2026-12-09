# Duty location trail — test report

**Date:** 9 December 2026 (Asia/Calcutta)
**Environment:** macOS, Node 24, local Postgres, Android 16 emulator (API 36,
Google APIs arm64), JDK 21, Android SDK 36, WorkManager 2.10.0.

## Result

| Gate | Result |
|---|---|
| TypeScript (web + server) | **clean** |
| Unit / component | **127 / 127 passed** |
| API + real Postgres | **24 / 24 checks passed** |
| Browser E2E | **7 / 7 scenarios passed** |
| Android APK compile | **BUILD SUCCESSFUL** |
| Native duty ping (foreground) | **PASS** |
| Native duty ping (app backgrounded) | **PASS** |
| Native duty ping (delayed worker, app in recents) | **PASS** |
| Native duty ping (after SIGKILL of the app process) | **PASS** |
| Reboot / force-stop | **Not physically tested** (OS semantics documented) |

---

## 1. Root cause

The 15-minute trail was a React `setInterval` inside `MainLayout`:

```ts
setInterval(() => {
  navigator.geolocation.getCurrentPosition(
    (pos) => api.post('/api/pings', ...),
    () => { /* silently skip this tick */ },
  );
}, 15 * 60 * 1000);
```

Consequences:

1. Mobile browsers/WebViews throttle or suspend timers in the background.
2. Closing the app or removing the task kills the WebView and the interval.
3. A failed GPS fix or failed POST was silently dropped; there was no queue.
4. `MainLayout` is not mounted on the Attendance route, so even route changes
   affected when the timer existed.

The database/API were not the problem: a manual ping and the existing
`POST /api/pings` worked.

## 2. Fix

1. **Server session token** — `POST /api/pings/token` issues a 48 h token bound
   to one open attendance row. It can only POST pings and is validated against
   that session's `check_in`/`check_out` window.
2. **Batched pings** — `POST /api/pings` accepts 1–200 points with their real
   `capturedAt`, so queued/offline points retain their place in time.
3. **WorkManager worker** — `DutyPingWorker` runs every 15 minutes plus once
   immediately at check-in. It gets a fresh fix (GPS → network → recent last
   known), stores it in a private per-session queue, and flushes batches. It
   runs with the WebView closed and survives process death.
4. **Durable retry queue** — SharedPreferences, grouped by attendance id with
   each session's own token. Failed sessions are skipped rather than blocking
   newer ones; points older than 7 days are pruned; 5,000 point cap.
5. **Permission UX** — the app requests `ACCESS_BACKGROUND_LOCATION` and shows
   a persistent dashboard notice with **Allow all the time** / **Open settings**
   until it is granted. It warns if no ping has arrived for 30 minutes.
6. **Browser fallback** — still best-effort while the tab is open, but now with
   a localStorage queue and online/visibility retries. No browser can geolocate
   a closed tab.

## 3. Native emulator evidence

The emulator was configured with a GPS fix via `adb emu geo fix`. The app was
logged in as the seeded admin with an open attendance session. All rows in
`location_pings` came from the real `DutyPingWorker`/server path, not from a
manual HTTP call.

| UTC time | Coordinates | Scenario |
|---|---|---|
| 14:17:00 | 23.8103, 90.4125 | First point immediately after tracking start (worker) |
| 14:22:47 | 23.9, 90.5 | A forced worker run, app backgrounded (Home) |
| 14:22:47 | 23.9, 90.5 | **Diagnostic duplicate** from the force-run used to test background execution; production throttle prevents this |
| 14:29:28 | 24.1, 90.7 | Delayed worker (20 s) while the app sat in recents/background |
| 14:30:56 | 24.2, 90.8 | Next delayed worker while still backgrounded |
| 14:32:04 | 24.3, 90.9 | **After SIGKILLing the app process.** WorkManager started a new process and delivered this point. |

Raw rows: [`native-pings.json`](native-pings.json).

### What this proves

- The old JS timer is no longer the logging path on Android.
- WorkManager executes while the app is not visible.
- The queue/token/worker survive the app process being killed, not just
  backgrounded.
- The server accepted the pings and `GET /api/pings` returned them.
- The 15-minute periodic job is scheduled by WorkManager; the emulator tests
  used the immediate/delayed diagnostic worker to avoid a 15-minute wait.

### What it does not prove

- Exact 15-minute cadence under deep Doze or aggressive OEM battery savers.
  WorkManager may defer the job. The captured time is preserved.
- Survival of force-stop. Android cancels WorkManager jobs on force-stop; the
  next app launch reschedules. No app can bypass this.
- Physical-device OEM location stacks (Samsung/Xiaomi/etc.) and real GPS
  conditions. Run the field checklist in `docs/DUTY-LOCATION.md`.

## 4. Server/API coverage

The API suite (real Express + Postgres) now includes:

1. Session ping token issued for the open attendance row.
2. Batch pings accepted using only the ping token.
3. Trail read returns the stored points.
4. Invalid ping token rejected with **401**.
5. After check-out, the old token flushes only pings captured inside the
   session; a post-check-out point is dropped.

Full report: [`../dual-camera/api-integration.json`](../dual-camera/api-integration.json).

## 5. Regression

The existing 122 unit tests and the 7 browser E2E scenarios still pass. The
browser fallback was not the primary target; the Android app is the durable
path.

## 6. Reproduce

```bash
# API contract (spawns its own server on :8099 against a scratch DB)
DATABASE_URL=postgres://localhost:5432/fieldmark_dualcam_test \
  node scripts/test-dual-camera-api.mjs

# web units / E2E
npx vitest run
E2E_BASE=http://127.0.0.1:3001 E2E_API=http://127.0.0.1:8090 \
  NODE_PATH=$(npm root -g) node reports/e2e/spec-dual-camera.cjs

# Android
npm run build && npx cap sync android
cd android && JAVA_HOME=/path/to/jdk-21 ./gradlew :app:assembleDebug
```

For the native path, install the APK, check in, grant **All the time** location,
set a location with `adb emu geo fix <lng> <lat>`, and inspect
`GET /api/pings?date=<today>` or the **Duty location trail** card in the
attendance record.

## 7. Residual risks

1. **Exact cadence** — WorkManager is subject to Doze/OEM scheduling. If the
   organization needs strict 15-minute points, a foreground service with a
   persistent notification is the next step; it has a battery/notification
   cost.
2. **Permission denial** — without “Allow all the time”, Android pauses
   background fixes. The dashboard notice is the guardrail.
3. **Offline check-in** — a check-in queued while fully offline has no server
   attendance/token yet, so tracking starts when the queue syncs. Pings during
   that pre-sync gap are not captured.
4. **Physical devices** — the emulator validates the worker/queue/server path,
   not every OEM's location stack. Use the field checklist.
5. **Browser/PWA** — no background geolocation when closed; use the Android app
   for the guarantee.
