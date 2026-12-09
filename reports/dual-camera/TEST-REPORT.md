# Dual-camera attendance — test report

**Date:** 9 December 2026 (Asia/Calcutta)  
**Environment:** macOS, Node `24.14.1`, local Postgres, Playwright Chromium 1.61,
Android 16 emulator (API 36, Google APIs, arm64), JDK 21, Android SDK 36.

## Result

| Suite | Result |
|---|---|
| TypeScript (`tsc --noEmit`) | **clean** |
| Unit / component (Vitest) | **127 / 127 passed** across 15 files |
| API + real Postgres | **24 / 24 checks passed** |
| Browser E2E (real SPA + API) | **7 / 7 scenarios passed** |
| Native Android emulator E2E | **8 / 8 checks passed** |
| Android debug APK compile | **BUILD SUCCESSFUL** |

---

## 1. Unit and component tests

```bash
npx tsc --noEmit
npx vitest run
```

New coverage added for this feature:

| File | What it proves |
|---|---|
| `src/test/dualCameraCapabilities.test.ts` | Mode decision table (native concurrent, native sequential, single, desktop two-webcam, phone, no MediaDevices), camera label classification, iPadOS detection, distinct front/rear selection, timing copy |
| `src/test/dualCameraEngine.test.ts` | Real engine paths with injected streams: desktop simultaneous (same-frame, both photos, tracks stopped), phone sequential (front released before rear, real skew), single camera, native plugin result decoding (base64, trigger skew, API level), friendly no-camera error |
| `src/test/attendanceCaptureUpload.test.ts` | Both check-in photos uploaded to stage-specific endpoints with metadata; check-out pair separate; legacy queued selfie migrated; failed photo stays queued |
| `src/test/captureProofGallery.test.tsx` | HR proof block renders both pairs, mode/skew summary, legacy label |
| `src/test/attendanceNoLocationFlow.test.tsx` | Updated existing location/factory tests for the mandatory review step and new capture payload |
| `src/test/attendanceOfflineStorage.test.ts` | Under storage pressure the punch keeps the selfie and drops the rear with a warning; impossible persistence surfaces a hard error instead of "saved offline"; a successful upload clears a stale queued copy; a deterministic 4xx is not retried or queued |

The rest of the existing suite (leave, reporting line, CSV safety, theme,
location diagnostics, generators) stayed green.

---

## 2. API integration (real Express + Postgres)

```bash
createdb fieldmark_dualcam_test
DATABASE_URL=postgres://benito@127.0.0.1:5432/fieldmark_dualcam_test \
  node scripts/test-dual-camera-api.mjs
```

All 24 checks passed:

1. API boots, applies the schema migration and seeds a fresh database.
2. Admin login.
3. Clean test day.
4. Create an attendance row.
5. Upload check-in front + rear.
6. `GET /api/attendance` exposes both photos and stored metadata
   (`CONCURRENT`, 4 ms).
7. Tokenized downloads return the exact uploaded bytes.
8. `selfie-url` returns `url` + `contextUrl`.
9. Replacing a photo with a different extension removes the old file.
10. Check-out PATCH succeeds; the check-out pair uploads and coexists with the
    check-in pair (four photos on one row).
11. Check-out tokenized downloads return the right bytes.
12. Unauthenticated / invalid-token downloads are **401**.
13. Invalid stage is **404 before any file write**.
14. A non-UUID photo id is **404**, not a Postgres 500.
15. Non-image bytes are **400**.
16. Unknown record is **404**.
17. Deleting a record removes its private photo folder.
18. The deleted photo URL becomes **404**.
19. A session-scoped ping token is issued for the open attendance row.
20. A batch of location pings is accepted with only that token.
21. The location trail returns the stored points.
22. An invalid ping token is rejected with **401**.
23. After check-out, the old token can flush only pings captured inside the
    session; post-check-out points are dropped.
24. A FACTORY punch at 14:30 IST is derived as **LATE** while a 09:00 IST punch
    is **PRESENT**, even when the client posted `PRESENT` — proving the server
    owns late detection and uses the organisation timezone.

Machine-readable report: [`api-integration.json`](api-integration.json).

---

## 3. Browser E2E (real SPA, real API, synthetic camera streams)

```bash
E2E_BASE=http://127.0.0.1:3001 E2E_API=http://127.0.0.1:8090 \
  NODE_PATH=$(npm root -g) node reports/e2e/spec-dual-camera.cjs
```

The browser was given two distinct canvas-backed `MediaStream`s through a
`getUserMedia` shim, so the **real engine, React screens, API, Postgres and
signed URL pipeline** ran end to end. This validates the web implementation
and UI; it is not a substitute for a physical webcam test.

| Scenario | Result | Evidence |
|---|---|---|
| D1 — desktop with two webcams | PASS | Mode **Simultaneous**; review shows both; API stores `CONCURRENT`; HR record detail shows both photos and the gap |
| D2 — Android phone UA | PASS | Mode **In sequence**; front then rear; review shows "Captured 1.1 s apart"; API stores `SEQUENTIAL` with a real gap |
| D3 — laptop with one webcam | PASS | Mode **Single camera**; review explains no rear photo; API stores `SINGLE` and no context photo |
| D4 — Camera Lab | PASS | Capability report, automatic start, test pair, both result images |
| D5 — check-out UI | PASS | Check-out review captures a second pair; API keeps the check-in pair and stores `CONCURRENT` checkout photos |
| D6 — offline check-in | PASS | With the browser offline, the punch queues with both photos and shows "Saved offline"; reconnecting drains the queue and both photos reach the API |
| D7 — retake | PASS | "Retake both" restarts the engine, a fresh pair is reviewed and saved, and no duplicate attendance row is created |

Machine-readable report: [`e2e.json`](e2e.json).

### Desktop review

![Desktop review with simultaneous pair](screens/desktop-review.png)

### HR record detail (proof at the top)

![Attendance record detail with check-in pair](screens/attendance-log-detail.png)

### Phone sequential review

![Phone review showing a 1.1 s sequential gap](screens/mobile-review.png)

### Laptop single-camera review

![Laptop single camera review](screens/laptop-single-review.png)

### Camera Lab

![Camera Lab capability page and live test](screens/camera-lab.png)

### Check-out review

![Check-out review with the second pair](screens/desktop-checkout-review.png)

### Retake review

![Review after retaking both photos](screens/desktop-retake-review.png)

---

## 4. Native Android emulator E2E

This ran the **real Capacitor APK** on an Android 16 emulator with two emulated
cameras, driven through the WebView DevTools protocol:

```bash
# app installed on the emulator, WebView debuggable, adb forward tcp:9222 ...
node reports/e2e/native-emulator.cjs
```

The emulator's Camera2 stack reported:

```json
{
  "cameras": [
    { "id": "0", "facing": "back",  "maxJpeg": "1856x1392" },
    { "id": "1", "facing": "front", "maxJpeg": "1920x1440" }
  ],
  "concurrentPairs": [["0", "1"]],
  "concurrentSupported": true
}
```

| Check | Result |
|---|---|
| Attach to the native WebView | PASS |
| Native `DualCamera` plugin registered | PASS — API 36, Google SDK phone |
| Camera Lab selects native strategy | PASS — Simultaneous |
| Camera2 capture returns two different photos | PASS — 960×1280 + 960×1280, **9 ms skew**, mode Simultaneous |
| Attendance review renders | PASS |
| Native check-in completes | PASS |
| Server stores the pair | PASS — mode `CONCURRENT`, skew **3 ms** |
| Photos round-trip through the API | PASS — 2,580 + 3,706 bytes (WebP, low-detail emulated scene) |

Machine-readable report: [`native-emulator.json`](native-emulator.json).

The capture was re-run after independent review found an ambiguous rotation path.
The plugin no longer requests `JPEG_ORIENTATION` (some HALs rotate the pixels,
others only set EXIF) and applies the sensor/device rotation exactly once in
software; the result is 960×1280 portrait, not a double-rotated frame.

### Native capture result

![Native Camera2 capture result](screens/native-emulator-capture.png)

### Native review

![Native Android review screen](screens/native-emulator-review.png)

> The emulator test build used a temporary `server.url` pointing at the local
> API so the app could authenticate, plus `usesCleartextTraffic` for the
> emulator-only HTTP origin. Both were reverted before the final build. The
> APK in `android/app/build/outputs/apk/debug/` is a **debug** build with the
> production configuration, not a signed release artifact.

---

## 5. Android compile

```bash
npm run build
npx cap sync android
cd android
JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home \
  ./gradlew :app:assembleDebug --no-daemon
```

Result: **BUILD SUCCESSFUL** (135 tasks). The new Java plugin compiles against
the Capacitor 8 Android library and Camera2 without extra Gradle dependencies.

---

## 6. What was not tested here

* **Physical Android/iOS devices.** The emulator validates the Camera2 plugin
  and the full app path, but OEM camera stacks differ. Run the in-app Camera Lab
  on each fleet model and keep the exported JSON reports.
* **iOS native multi-camera.** There is no iOS project in this repository.
  iOS Safari exercises the sequential web path; an iOS standalone PWA can fall
  back to the manual picker.
* **Real dual-webcam laptop.** The browser E2E used two synthetic streams to
  make the run deterministic. A quick Camera Lab run on a two-camera laptop
  covers the hardware path.
* **Large real-world photo volumes.** The emulated camera produced a simple
  scene, so stored WebP files were unusually small; real photos will be larger
  (the client caps the selfie at 720 px and the context photo at 1000 px).

---

## 7. How to reproduce

```bash
# 1. unit + typecheck
npx tsc --noEmit
npx vitest run

# 2. API (scratch database; the script refuses non-test DB URLs)
createdb fieldmark_dualcam_test
DATABASE_URL=postgres://localhost:5432/fieldmark_dualcam_test \
  node scripts/test-dual-camera-api.mjs

# 3. browser E2E (needs an API on :8090 and Vite on :3001)
VITE_API_URL='' npm run build
DATABASE_URL=postgres://localhost:5432/fieldmark_dualcam_e2e PORT=8090 \
  DATA_DIR=/tmp/dualcam-e2e-data JWT_SECRET=test-secret-0123456789 \
  SEED_ADMIN_PASSWORD=gracewood123 RATE_LIMIT_DISABLED=true \
  LOG_REQUESTS=false ./server/node_modules/.bin/tsx server/src/index.ts &
VITE_API_URL=http://127.0.0.1:8090 ./node_modules/.bin/vite --port 3001 --host 127.0.0.1 &
E2E_BASE=http://127.0.0.1:3001 E2E_API=http://127.0.0.1:8090 \
  NODE_PATH=$(npm root -g) node reports/e2e/spec-dual-camera.cjs

# 4. Android
npm run build && npx cap sync android
cd android && JAVA_HOME=/path/to/jdk-21 ./gradlew :app:assembleDebug
```

For the native emulator test, create/boot an AVD with front and back cameras,
install the app, expose the WebView DevTools socket, then run
`reports/e2e/native-emulator.cjs` (the header documents the prerequisites).

---

## 8. Evidence index

| File | Description |
|---|---|
| [`api-integration.json`](api-integration.json) | 16 API checks with timings |
| [`e2e.json`](e2e.json) | 7 browser scenarios with screenshots |
| [`native-emulator.json`](native-emulator.json) | Native plugin/capture/server round-trip |
| [`screens/`](screens/) | Live preview, review, success, HR detail, laptop/phone, Camera Lab, native |
| [`docs/DUAL-CAMERA.md`](../../docs/DUAL-CAMERA.md) | Architecture, API, deployment, field procedure |

---

## 9. Residual risks

1. **Concurrent support is device-specific.** The fallback is guaranteed, but a
   phone may never show "Simultaneous". The UI is honest about the mode and the
   measured gap.
2. **Client-reported metadata.** The server cannot independently verify that two
   frames came from different sensors at the same moment; the rear photo is the
   visual evidence. See the honesty boundary in the guide.
3. **Native preview limitation.** On Android the front preview is live but the
   rear is capture-only; the review is where the rear is first seen. This was a
   deliberate scope choice to avoid compositing native surfaces over the
   WebView.
4. **Physical fleet acceptance.** The lab and the checklist in §8 of the guide
   are the intended gate before rollout.
