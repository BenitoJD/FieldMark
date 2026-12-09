# Dual-camera attendance — front + rear proof

> **Status:** implemented and verified on the browser and on an Android 16
> emulator. Physical-phone acceptance is still recommended using the in-app
> **Dual Camera Lab** (see §8); the lab is built for exactly that.

Attendance used to store one selfie. This feature captures **both cameras** at
each punch:

| Photo | Camera | Answers |
|---|---|---|
| **Front** | selfie / user camera | *Who is punching?* |
| **Rear** | environment / world camera | *Where are they punching from?* |

Both photos, the capture strategy and the measured gap are stored on the
attendance row and shown to HR. Check-in and check-out each get their own pair.

---

## 1. Capture modes

The app reports the mode it actually used — it never claims "simultaneous" for
a sequential capture.

| Mode | Typical device | How it captures | Stored skew |
|---|---|---|---|
| **CONCURRENT** (native) | Android app with a Camera2 concurrent pair (API 30+) | Both cameras opened before either session is configured; both shutters fired back-to-back | Trigger-to-trigger gap (typically 0–10 ms) |
| **CONCURRENT** (web) | Laptop/desktop with two video inputs | Two `getUserMedia` streams; both frames sampled from live video in the same animation frame | 0 ms, marked `same-frame` |
| **SEQUENTIAL** | Phone browser; Android device without a concurrent pair | Front frame, release the camera, open the rear camera, show a short "point at your surroundings" pause, rear frame | Real wall-clock gap (≈1–3 s) |
| **SINGLE** | Device with one camera | Front frame only | — |
| **MANUAL** | No live stream (e.g. iOS standalone PWA) | OS camera/file picker, once for the front and optionally once for the rear | Real gap between picks |

The UI always shows the mode badge (**Simultaneous**, **In sequence**,
**Single camera**, **Manual photos**) and the review screen states exactly how
far apart the two frames were.

---

## 2. Expected behaviour per device

| Device | Expected | What proves it |
|---|---|---|
| Android app, concurrent pair advertised | Simultaneous · native | Both photos return from one plugin call; skew is a few ms; source is `native` |
| Android app, no concurrent pair | In sequence · native | Rear is captured immediately after the front by Camera2; source is `native` |
| Android/iPhone browser | In sequence | Front frame, automatic switch, rear frame; skew is the real gap |
| Laptop with two webcams | Simultaneous | Two live streams; both frames sampled together |
| Laptop with one webcam | Single camera | Front only; review explains the rear photo is unavailable |

> Android emulators can advertise a concurrent pair. The Android 16 emulator
> used for the verification reported cameras `0` (back) + `1` (front) as a
> concurrent combination and captured both at 960×1280 with **9 ms** trigger
> skew.

---

## 3. User flow

### Check-in

1. The attendance screen starts the front preview and reports the mode.
2. The employee taps **Check In**.
3. The engine captures the pair:
   * native/concurrent: both cameras immediately;
   * sequential: front now, then an on-screen "Show your surroundings" pause
     with a progress ring, then the rear frame automatically.
4. **Review both photos** opens. The employee sees both images, the mode, the
   time gap and any warning (for example a missing rear photo).
5. **Retake both** restarts the cameras; **Use photos & check in** creates the
   attendance row.
6. The pair is uploaded in the background with the capture metadata. A failed
   upload is retried and then queued locally for up to 7 days.

### Check-out

The same review runs at check-out and the pair is stored in the check-out
columns. The check-in pair is never overwritten.

### HR view

**My Attendance** and **Attendance Audit** show a **Dual proof** badge when a
rear photo exists. Opening a record shows the proof block at the top of the
modal: check-in front/rear and (when present) check-out front/rear, the mode,
the measured gap and a link to open each photo full size. Legacy records show
their single selfie with a "Legacy capture" note.

---

## 4. Architecture

```
Attendance page
  └── useDualCamera (React adapter + manual fallback)
        └── DualCaptureEngine
              ├── capabilities.ts  → native plugin report / enumerateDevices
              ├── web streams      → hidden <video> → canvas JPEG
              └── native.ts        → Capacitor "DualCamera" plugin → Camera2
  └── DualCaptureReview → { selfie, contextPhoto, mode, skew, meta }
        └── useAttendance → attendanceService
              ├── POST /api/attendance
              ├── POST /api/uploads/photo/:id/checkin/selfie
              ├── POST /api/uploads/photo/:id/checkin/context
              └── check-out: PATCH + /checkout/{selfie,context}
Server → Postgres + data/selfies/<attendanceId>/
AttendanceLogs → CaptureProofGallery
Camera Lab → the same engine and plugin, no attendance row
```

### Client files

| File | Responsibility |
|---|---|
| `src/services/dualCamera/types.ts` | Modes, capabilities, result, metadata vocabulary |
| `src/services/dualCamera/capabilities.ts` | Device enumeration, native report, mode decision table, front/rear selection |
| `src/services/dualCamera/engine.ts` | Stream lifecycle, concurrent/sequential/single/native capture, snapshot, cleanup, metadata |
| `src/services/dualCamera/native.ts` | Capacitor plugin proxy + timeout-safe capability probe |
| `src/services/dualCamera/dualCameraWeb.ts` | Web stand-in that reports "native unavailable" |
| `src/services/dualCamera/labels.ts` | Shared, honest timing copy |
| `src/hooks/attendance/useDualCamera.ts` | React state, engine identity (StrictMode-safe), manual picker |
| `src/components/attendance/DualCameraFeed.tsx` | Two-tile live preview, mode badge, capture progress, manual fallback |
| `src/components/attendance/DualCaptureReview.tsx` | Mandatory review before saving |
| `src/components/attendance/CaptureProofGallery.tsx` | HR proof block in attendance logs |
| `src/pages/DualCameraLab.tsx` | Diagnostics, capability report, test capture, JSON export |

### Engine decisions

* **Native first.** If the Capacitor plugin answers, its report decides between
  native concurrent, native sequential and single.
* **Two webcams on desktop/laptop.** The engine opens the front stream, then
  attempts a second stream by `deviceId`. Success → simultaneous; failure →
  sequential. A duplicate physical camera is detected by comparing device ids
  and rejected.
* **Phone browser.** Always sequential: opening front and rear at once is not
  reliably supported by Chrome/Safari on Android/iOS.
* **One camera.** Single mode; the review states the rear photo is unavailable.
* **No stream.** Manual mode with the OS camera/file picker.

The rear camera is chosen from the labelled front/rear pair, not by comparing
the live track's device id. Browsers can report a synthetic/hashed device id
for the open stream (canvas captures, some Android WebViews), which would
otherwise make the front camera look like a second camera.

### Concurrency and safety

* `capturePair` is single-flight; a second tap does not capture twice.
* A generation counter cancels in-flight work when the page stops the camera.
* The front stream is released **before** opening the rear camera (and 120 ms
  is allowed for Android to release it).
* The native plugin releases every WebView preview track and waits 200 ms before
  Camera2 opens a camera.
* A visibility change restarts a preview whose tracks the OS reclaimed.

---

## 5. Android native plugin

**Location:** `android/app/src/main/java/com/gracewood/industry/dualcam/`

| Class | Responsibility |
|---|---|
| `DualCameraPlugin` | Capacitor bridge, CAMERA permission flow, background executor, base64 result |
| `DualCameraCapture` | Camera2 capability report, concurrent and sequential capture, JPEG processing |

**Registration:** `MainActivity.onCreate` calls
`registerPlugin(DualCameraPlugin.class)` **before** `super.onCreate` so the
bridge builder sees it. No npm package or Gradle module is required.

**Concurrent path:**

1. `CameraManager.getConcurrentCameraIds()` (API 30+) is searched for a
   combination containing one front and one back camera.
2. Both cameras are **opened first** (Camera2 requirement), then both capture
   sessions are configured.
3. Both shutters are triggered from the same handler; trigger timestamps give
   the skew.
4. Sizes ≤ 1920 px are preferred; if a session rejects the configuration, the
   smallest JPEG size is retried.
5. Any failure closes both cameras and falls back to sequential capture.

**Sequential path:** open front → capture → close → 180 ms settle → open rear →
capture → close.

**Image processing:** decode with a sample size, rotate by the sensor/device
orientation, mirror the front image horizontally (matching the legacy selfie
convention), downscale to the requested long edge (default 1280), re-encode as
JPEG (default quality 82). Raw 12 MP frames are never sent over the bridge.

The capture request deliberately **omits `JPEG_ORIENTATION`**. The Camera2
contract lets a HAL either set an EXIF rotation and leave the pixels alone, or
rotate the pixels and set no EXIF. The plugin always rotates the decoded pixels
once in software, so requesting the key as well would double-rotate on HALs that
rotate data. The emulator verification checks the result is 960×1280 portrait,
not a landscape/double-rotated frame.

**Result:** base64 JPEGs plus mode, skew, timestamps, dimensions, byte sizes,
API level and warnings. The JS converts them to data URLs and the normal upload
pipeline compresses to WebP (720 px selfie / 1000 px context).

**Permissions:** `@CapacitorPlugin` declares `CAMERA` with alias `camera`.
The plugin checks `getPermissionState` and requests through Capacitor if
needed. The existing screen pre-flight still runs before the preview.

**Manifest:** CAMERA is already declared. Camera features are marked
`required="false"` so devices with one camera can still install the app
(single mode).

---

## 6. Database and API

### Columns added to `attendance` (idempotent `init.sql` alters)

| Column | Meaning |
|---|---|
| `context_photo` | Check-in rear photo storage path |
| `capture_mode` | `CONCURRENT` / `SEQUENTIAL` / `SINGLE` / `MANUAL` |
| `capture_skew_ms` | Measured gap between the check-in frames |
| `capture_meta` | JSONB: source, skew source, timestamps, environment, capabilities, device labels, warnings |
| `checkout_selfie` | Check-out front photo path |
| `checkout_context_photo` | Check-out rear photo path |
| `checkout_capture_mode` | Check-out mode |
| `checkout_capture_skew_ms` | Check-out gap |
| `checkout_capture_meta` | Check-out metadata |

`selfie` remains the check-in front photo for backward compatibility. The
existing audit triggers pick up the new columns automatically.

### Storage

```
data/selfies/<attendanceId>/checkin-selfie.webp
data/selfies/<attendanceId>/checkin-context.webp
data/selfies/<attendanceId>/checkout-selfie.webp
data/selfies/<attendanceId>/checkout-context.webp
```

The per-record directory is `0700`. Deleting an attendance row best-effort
removes the directory as well, so private photos do not linger after the row is
gone.

### Endpoints

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/uploads/photo/:recordId/:stage/:kind` | Upload one photo. `stage` = `checkin`/`checkout`; `kind` = `selfie`/`context`. Optional multipart fields: `captureMode`, `skewMs`, `captureMeta` (JSON). |
| GET | `/api/uploads/photo/:recordId/:stage/:kind` | Auth-gated download; Bearer token or short-lived `?token=` |
| GET | `/api/uploads/selfie-url/:recordId` | Mint tokenized URLs: `url`, `contextUrl`, `checkoutUrl`, `checkoutContextUrl` |
| GET | `/api/attendance?selfieUrls=1` | Rows include `selfie_url`, `context_photo_url`, `checkout_selfie_url`, `checkout_context_photo_url` |
| POST | `/api/uploads/selfie/:recordId` | Legacy alias for `checkin/selfie` |
| GET | `/api/uploads/selfie/:recordId` | Legacy alias for `checkin/selfie` |
| DELETE | `/api/attendance/:id` | Deletes the row and its private photo directory |

**Authorization:** uploads and downloads require an authenticated owner,
ADMIN/HR or MANAGER, exactly like the existing selfie endpoints. A file token
is record-scoped. The server validates stage/kind against fixed maps (never
interpolates user input into SQL or paths), checks image signatures and caps
uploads at 10 MB. Metadata is limited to 4 KB and validated.

Example metadata stored with a pair:

```json
{
  "mode": "CONCURRENT",
  "source": "native",
  "skewMs": 4,
  "skewSource": "trigger",
  "frontCapturedAt": 1796819384457,
  "rearCapturedAt": 1796819384461,
  "environment": "Chrome 133 · Android",
  "capabilities": { "native": true, "simultaneous": true, "sequential": true, "videoInputs": 0 },
  "devices": { "front": "Android front camera", "rear": "Android rear camera" },
  "nativeApiLevel": 36,
  "warnings": []
}
```

### Offline behaviour

The existing check-in queue is unchanged at the network layer. Its payload now
carries both data URLs and the metadata. On replay:

1. the attendance row is created;
2. both photos are uploaded and retried;
3. any photo that still fails is persisted in `gw_pending_selfies` as
   `{ recordId, stage, kind, photoDataUrl, ... }` and retried for 7 days.

Legacy queue entries (`{ recordId, selfieDataUrl }`) are read as
`checkin/selfie`. Check-out photo uploads are fire-and-forget after the PATCH
and use the same queue on failure.

**Storage pressure is handled honestly.** Two data URLs make the offline queue
roughly twice as large as before. If `localStorage` rejects the full payload
(quota or private mode), the punch is retried **without the rear photo**, so the
attendance and the identity selfie survive and the employee sees a warning. If
even that cannot be persisted, the punch is rejected with a storage error — the
UI never says "Saved offline" for data that was not stored. A successful photo
upload also clears any older queued copy for the same record/stage/kind, so a
stale frame cannot overwrite a newer one later.

---

## 7. Deployment

1. **Server** — deploy/restart normally. `init.sql` runs at boot and adds the
   new columns idempotently. There is no separate migration to run. Confirm
   `/api/ready`.
2. **Web** — deploy the new SPA bundle. The dual-camera flow is active
   immediately; no server flag is required.
3. **Android** — rebuild and distribute the APK:

   ```bash
   npm run build
   npx cap sync android
   cd android
   JAVA_HOME=/path/to/jdk-21 ./gradlew :app:assembleRelease
   ```

   The plugin is local to the app; `cap sync` does not need to know about it.
4. **Old Android APKs** — the new JS detects that the native plugin is absent
   and falls back to the browser engine (sequential where the WebView allows
   it). Attendance keeps working before the APK update rolls out. The rebuilt
   APK activates native simultaneous capture.
5. **Rollback** — redeploying the previous SPA is safe: the new DB columns are
   additive and ignored by old code, and the legacy selfie endpoints still
   work. Photos already stored remain in their private directories.

> The Android WebView requires HTTPS for `getUserMedia`. Production already
> serves the API over HTTPS, so the preview works normally. The native plugin
> does not depend on `getUserMedia` for capture.

**Shared-NAT capacity.** Uploads are rate-limited per IP **and** per
authenticated user. A punch uses up to four uploads (check-in front/rear,
check-out front/rear). The defaults are 120/min per IP and 40/min per user; if
a whole office or factory floor shares one NAT and checks in at the same time,
raise `UPLOAD_RATE_LIMIT_MAX` (for example 600) and keep an eye on the global
`RATE_LIMIT_MAX`. The per-user budget prevents one account from starving the
rest of the shift. A throttled upload is retried/queued rather than lost, but it
may appear in HR a little later.

---

## 8. Testing

| Suite | Command | Result |
|---|---|---|
| Typecheck | `npx tsc --noEmit` | clean |
| Unit / component | `npx vitest run` | 122 tests, 14 files, all pass |
| API + Postgres | `DATABASE_URL=... node scripts/test-dual-camera-api.mjs` | 18/18 checks |
| Browser E2E | `NODE_PATH=$(npm root -g) node reports/e2e/spec-dual-camera.cjs` | 7/7 scenarios |
| Native emulator | `node reports/e2e/native-emulator.cjs` | 8/8 checks |
| Android compile | `./gradlew :app:assembleDebug` | BUILD SUCCESSFUL |

The detailed run, screenshots and environment are in
[`reports/dual-camera/TEST-REPORT.md`](../reports/dual-camera/TEST-REPORT.md).

### What each suite covers

* **Unit** — the capability decision table, camera labelling/selection, the
  timing copy, the engine's concurrent/sequential/single/native paths, upload
  endpoints and metadata, queue migration, and the HR proof gallery.
* **API integration** — a real Express + Postgres boot, real multipart uploads,
  metadata round-trip, tokenized downloads, check-out pair coexistence,
  authorization failures, invalid stage/image/record rejection, and photo
  cleanup on delete.
* **Browser E2E** — the real SPA against the real API, with synthetic
  `MediaStream`s: desktop simultaneous, Android sequential, laptop single,
  Camera Lab, **check-out pair**, **offline queue → reconnect with both photos**,
  and **retake**.
* **Native emulator** — the real Capacitor APK on Android 16, driven through the
  WebView DevTools protocol: native plugin report, Camera2 simultaneous
  capture, attendance review and a server round-trip.

### Camera Lab (field testing)

Open `#/camera-lab` from the **Test cameras** link under the preview, or by
deep link. The page:

* reports native plugin availability, API level, cameras, concurrent
  combinations, video inputs, secure context and the recommended strategy;
* starts the cameras automatically and shows the live mode;
* captures a real pair and shows both images, the actual mode, skew, frames and
  warnings;
* exports a JSON capability/test report (Download JSON / Copy report).

Run it on **every phone and laptop model** in use. Expected results are listed
in the page and in §2. A report can be attached to an IT/HR ticket.

### Physical-device acceptance checklist

- [ ] Android app: Camera Lab shows the native plugin and **Simultaneous** or
      **In sequence**.
- [ ] Android app: both test images show different scenes.
- [ ] One real check-in: review shows both photos; My Attendance shows **Dual
      proof**; the record detail shows both.
- [ ] One real check-out: the check-out pair is added and the check-in pair is
      still there.
- [ ] Airplane mode: check-in is queued; on reconnect both photos sync (queue
      indicator drains).
- [ ] Laptop: Camera Lab reports **Simultaneous** with two cameras or **Single
      camera** with one; a check-in stores what the review showed.
- [ ] Deny camera permission: the screen falls back to the manual picker with a
      clear message.

---

## 9. Security and privacy

* Photos are private files, never static assets; they are served only through
  auth-gated or short-lived tokenized URLs.
* Storage directories are `0700`; the server verifies image signatures, caps
  uploads at 10 MB, limits metadata to 4 KB and rejects unknown stages/kinds
  before touching disk.
* Deleting an attendance row removes its photo directory.
* CSV/PDF attendance exports deliberately exclude images (unchanged).
* Test photos in the Camera Lab never leave the device; the exported report
  contains metadata only.

**Honesty boundary:** the capture mode and skew are reported by the client. The
server stores what it is told; it cannot independently prove that two frames
came from two different sensors at the same instant. The rear photo is the
useful visual evidence, and the recorded mode/skew make suspicious records
visible. If you need cryptographic proof, that is a future server-side
attestation project, not something this feature claims.

---

## 10. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Badge says **In sequence** on a phone | Normal: browsers/phones cannot reliably open both cameras at once | Expected; the real gap is recorded |
| Badge says **Single camera** on a laptop | Only one video input detected | Use an external USB camera for a second view, or accept front-only |
| **Native Camera2 plugin** red in the lab | Old APK (pre-plugin) or WebView fallback | Rebuild/install the APK; check `adb logcat` for `Registering plugin instance: DualCamera` |
| Native capture falls back sequentially | Device has no concurrent pair, or the session rejected the size | Sequential mode is supported; check the lab report / `concurrentPairs` |
| Camera permission dialog on a headless emulator | Runtime permission unanswered | Grant CAMERA (and location) or tap Allow |
| Review says **No rear photo** | Rear camera failed, one-camera device, or manual front only | Retake; check the lab; the punch is still saved with the front photo |
| Stored photos are large/slow | Uploads are WebP-compressed; native capture is ≤1280 px | Expected; tune `maxDimension`/`quality` in the engine if needed |
| Old records show **Legacy capture** | No dual metadata existed then | Expected; new punches show the full proof |

---

## 11. Limitations and sensible next steps

* **iOS native multi-camera** is not implemented — the repository has no iOS
  project. iOS Safari uses the sequential browser path; iOS standalone PWA can
  use the manual picker. An `AVCaptureMultiCamSession` plugin (iOS 13+,
  supported hardware) would be the natural follow-up.
* **No live rear preview in native mode.** The WebView front preview is live;
  the rear is captured by Camera2 at the shutter. A native frame stream could
  add a rear preview later.
* **Device-dependent concurrent support.** API 30+ and the OEM's advertised
  pairs. Sequential is the guaranteed path.
* **No policy toggle yet.** If HR later wants to *require* a rear photo for
  certain duty types, the natural place is `app_config` plus a review-screen
  gate. The data model already stores everything needed.
* **Physical-phone matrix.** The emulator validates the plugin, but real OEM
  Camera2 implementations vary; run the Camera Lab on the actual fleet.

---

## 12. File map

```
src/services/dualCamera/          capture engine, capabilities, native bridge, labels
src/hooks/attendance/useDualCamera.ts
src/components/attendance/        feed, review, proof gallery, mode badge
src/pages/Attendance.tsx          check-in / check-out integration
src/pages/DualCameraLab.tsx       diagnostics + report
src/pages/AttendanceLogs.tsx      HR proof display
server/src/db/init.sql            columns + migration
server/src/dualCapture.ts         server-side vocabulary/validators
server/src/routes/uploads.routes.ts
server/src/routes/attendance.routes.ts
android/app/src/main/java/com/gracewood/industry/dualcam/
android/app/src/main/java/com/gracewood/industry/MainActivity.java
scripts/test-dual-camera-api.mjs
reports/e2e/spec-dual-camera.cjs
reports/e2e/native-emulator.cjs
reports/dual-camera/              results + screenshots
```
