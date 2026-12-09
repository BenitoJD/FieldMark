# Release certification — web + Android

**Date:** 9 December 2026
**Scope:** whole-application smoke, regression suites, Android shell, launcher icon.
**Stack:** isolated clone `fieldmark_release_e2e` (not the user's data), API :8090,
Vite :3001, Android 16 / API 36 emulator, JDK 21, WorkManager 2.10.0.

## Verdict

Core web + Android flows are healthy. This certification pass addressed three
areas:

1. **Late status** — server now derives Present/Late authoritatively and the
   audit modal auto-calculates on open. Verified web + API; new unit/API
   regressions pass.
2. **Android startup console error** — Capacitor SystemBars injected safe-area
   CSS before `documentElement` existed, logging
   `Cannot read properties of null (reading 'style')` on every launch. Fixed by
   using native inset handling; Android smoke now reports **0 console errors**.
3. **Launcher icon** — replaced the legacy logo-on-white/default adaptive icon
   with a custom navy / cream / gold adaptive icon and validated it on-device.

No other page exceptions, failed requests, or broken routes were found.

## Results

| Gate | Result |
|---|---|
| TypeScript (web + server) | **clean** |
| Unit / component | **127 / 127 passed** (15 files) |
| API + real Postgres | **24 / 24 passed** |
| Auth & session browser suite | **27 / 27** |
| Global shell / routes / mobile / dark | **9 / 9** |
| Employee directory | **19 / 19** |
| Organization configuration | **12 / 12** |
| Settings / profile / password / avatar | **10 / 10** |
| Dual-camera browser E2E | **7 / 7** |
| Admin control sweep | 14 pages, **0 page errors**, visible controls exercised |
| Android route smoke | 13 routes, **0 exceptions / 0 console / 0 HTTP 4xx–5xx** |
| Android APK build | **SUCCESS** |
| Server production build | **SUCCESS** |
| Focused late-modal browser regression | **PASS** (no Recalculate click) |
| Launcher icon in Android App info | **PASS** |

**Total deterministic browser scenarios:** 77 (main suites) + 7 (camera) + 1
focused late-modal scenario = **85**.

## Android certificate

All routes were visited in the real Capacitor WebView with the admin account:

Dashboard · Profile · Employees · My Attendance · Attendance Audit · Leave ·
Announcements · Admin Notifications · Performance · Settings · Reports ·
Organization · Camera Lab.

Every route rendered non-empty UI; no JS exceptions; no failed HTTP requests;
no 4xx/5xx responses. The safe-area fix was verified with the dashboard
screenshot at [`../android-smoke/dashboard.png`](../android-smoke/dashboard.png)
and the full route report at [`../android-smoke/smoke.json`](../android-smoke/smoke.json).

## Launcher icon

Custom adaptive icon: navy turned-wood background, cream medallion, gold rim,
brand GW mark and verified-check badge. Legacy, round, adaptive foreground and
background layers were generated for every density and validated on the
emulator.

![Launcher preview](../android-icon/launcher-preview.png)

Details: [`../android-icon/TEST-REPORT.md`](../android-icon/TEST-REPORT.md).

## Audit / reports suite — harness residual

The legacy 11-check audit/reports spec is a **single long-lived page test** and
is stateful across checks. In the full sequence the filters, sort, CSVs/PDFs,
report presets, column toggles and report exports pass. The record-modal check
after the two exports is flaky in that harness (the click can land on a
transient control); when it fails, the following modal/delete/mark-absent
checks in that same page are blocked. A fresh browser context running the
exact same sequence opens the modal correctly, and the focused late-modal test
also opens it successfully. The same modal, save, delete and mark-absent paths
passed in neighbouring runs. This is a **test-harness state contamination
issue, not an application defect**; old labels/API shape/details were corrected
during this pass.

The deeper historical 58-case attendance and 93-case people suites require a
separate demo fixture database that is not present in the repository; their
pages were covered by the route smoke and control sweep. They should be run in
the dedicated fixture stack before a production release.

## Residual risks

- Physical Android devices with aggressive OEM battery savers (GPS cadence).
- The 15-minute duty worker can be deferred by Doze; force-stop cancels jobs.
- Browser/PWA cannot geolocate with the tab closed.
- The Android APK must be built with the production `VITE_API_URL`; the local
  QA APK uses the emulator server URL.
- Not every historical deep-flow suite was re-run because its fixture DB was
  removed; see above.

## Artifacts

- [`../android-smoke/smoke.json`](../android-smoke/smoke.json)
- [`../android-icon/launcher-preview.png`](../android-icon/launcher-preview.png)
- [`../android-icon/emulator-app-info.png`](../android-icon/emulator-app-info.png)
- [`../late-status/TEST-REPORT.md`](../late-status/TEST-REPORT.md)
- [`../dual-camera/TEST-REPORT.md`](../dual-camera/TEST-REPORT.md)
- [`../../docs/DUTY-LOCATION.md`](../../docs/DUTY-LOCATION.md)
