# Attendance / Audit / Reports E2E — post-fix verification

**Date:** 2026-12-06 · **Verifier:** attendance-regression-verifier (independent regression run against the landed fix campaign)
**Flow directory:** `reports/e2e/flows/attendance` · **Stack:** isolated DB `fieldmark_e2e_att` (clone of `gracewood_hr`), API `http://127.0.0.1:8082`, web `http://localhost:3002`, `DATA_DIR=/tmp/fm-e2e-att`.
User instance (:3000/:8080, DB `gracewood_hr`) and shared DB `fieldmark_e2e` were never touched. No app source file (server/src or src/) was edited.

## Verdict

- **Post-fix final (clean stack): 58 checks — 56 PASS / 1 FAIL / 1 SKIP.**
- **0 app regressions.** No test that passed before the campaign and asserts correct behaviour fails now.
- **1 real product gap remains (pre-existing, not a regression): ATT-06** — a successful online check-in still renders only the "Verified" overlay, no success toast. It failed before the campaign too; the client fix list did not add this toast. The lead has confirmed it as real and will fix it.
- **All 8 pre-fix campaign defects in this area now pass:** ATT-08B, ATT-08C, AUD-12, AUD-17, REP-04, REP-09, REP-14 (and ATT-09's UI behaviour — its pre-existing test-locator defect was fixed in this harness).
- Two run-1 failures (REP-07, REP-14) and two run-1 retries (ATT-08C, AUD-16) were **harness artifacts** caused by the Vite dev server full-reloading the SPA whenever the suite wrote artifacts into the watched repo; proven re-runnable-clean and all PASS in run 2.

## Environment / build

```bash
dropdb --if-exists fieldmark_e2e_att; createdb fieldmark_e2e_att
pg_dump --no-owner --no-privileges gracewood_hr | psql -q fieldmark_e2e_att
psql -q fieldmark_e2e_att -c "GRANT USAGE ON SCHEMA public TO gracewood; GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO gracewood; GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO gracewood;"
rm -rf /tmp/fm-e2e-att && cp -R server/data /tmp/fm-e2e-att
cd server && DATABASE_URL='postgres://gracewood:gracewood@localhost:5432/fieldmark_e2e_att' PORT=8082 JWT_SECRET='e2e-att-secret' DATA_DIR='/tmp/fm-e2e-att' npm run dev
VITE_API_URL=http://localhost:8082 npm run dev -- --port 3002 --strictPort     # run 1 (prescribed)
VITE_API_URL=http://localhost:8082 npx vite --config reports/e2e/flows/attendance/vite.e2e.config.ts --port 3002 --strictPort   # run 2 (same app code, watch ignore)
cd reports/e2e/flows/attendance && NODE_PATH=/Users/benito/.local/lib/node_modules node run-all.cjs
```

Seed baseline restored: attendance 147 → 147 rows after both runs (test-created rows cleaned by the suite). Org timezone Asia/Kolkata; fake camera + geolocation (23.8103, 90.4125) as before.

## Counts — before vs after

Before = `RESULTS.before-fix.json` (pre-fix run, copied before this verification started). After = this run (run 2, clean stack).

| Area | Before Total | Before P/F/S | After Total | After P/F/S |
|---|---|---|---|---|
| Attendance (check-in/out, location, offline) | 19 | 14 / 4 / 1 | 19 | **17 / 1 / 1** |
| Attendance Audit (ADMIN/HR + MANAGER scope) | 23 | 20 / 2 / 1 | 23 | **23 / 0 / 0** |
| Reports (presets, filters, 4 exports) | 16 | 13 / 3 / 0 | 16 | **16 / 0 / 0** |
| **Total** | **58** | **47 / 9 / 2** | **58** | **56 / 1 / 1** |

Intermediate run (run 1) on the prescribed dev stack: 58 checks — 53 PASS / 4 FAIL / 1 SKIP (attendance 16/2/1, audit 23/0/0, reports 14/2/0). Its 3 extra failures + 2 retries are the Vite-reload artifacts analysed below; see `RESULTS.run1-prescribed-stack.json` / `results-detailed.run1-prescribed-stack.json`.

## Failure classification (every post-fix failure)

### 1. ATT-06 — real, pre-existing product gap (NOT a campaign regression)
- Test: "Successful online check-in shows a success toast (expected flow)" (P3).
- Repro: EMPLOYEE (arjun@gw.demo) → Dashboard → CLIENT SITE quick action → camera+GPS ready → CHECK IN.
- Expected: a success toast ("checked in / saved / verified").
- Actual: "Verified" overlay only; toast container is empty at success (screenshot `screens/att-06-checkin-success-toast.png`; toast text captured as "" by the test).
- Code: `src/hooks/attendance/useAttendance.ts` success path (lines ~207–213) sets `status='success'` and closes; it never calls `showToast(...)` on success. Confirmed by grep: no check-in success toast exists in `src/`.
- Before: FAIL. After: FAIL (deterministic; also reproduced in isolation on the clean stack). **Not a regression — unchanged pre-existing gap, listed for the lead's fix.**

### 2. ATT-09 — run-1 FAIL classified **test defect (stale locator)**, not an app regression
- Test: "Location denied state: error text, RETRY LOCATION, HELP, error-details toggle; CHECK IN disabled" (P2).
- The toggle swaps its own `aria-label` Hide→Show when clicked; the test then queried the *same* "Hide location error details" locator for `aria-expanded`, which can never exist after the flip → 30 s Playwright timeout. This defect is in the spec, not the app (the toggle/ARIA behaviour is correct — verified with an instrumented probe: 8/8 state, Hide count 0 / Show count 1 after click, error text hidden/reshown correctly).
- Pre-fix record shows the same symptom, previously mis-labelled "harness artifact under load".
- Fix applied in this directory only: `spec-attendance.cjs` re-queries the "Show …" toggle before asserting, then re-asserts Hide state. After: PASS twice in isolation + PASS in run 2. Screens `screens/att-09-location-denied-state.png`, `screens/att-09-error-details-hidden.png`.
- Note: the a11y-modal changes to `LocationDisplay.tsx` did not break this spec; the dynamic label predates the campaign.

### 3. REP-07 / REP-14 (run-1 FAILs) and ATT-08C / AUD-16 (run-1 retries) — **harness/race artifacts (Vite full reload)**
- The prescribed dev server watches the whole repo. The suite writes downloads/screenshots/evidence under `reports/e2e/flows/attendance/`; the Vite server responded with a full SPA reload mid-test (`[vite] (client) page reload reports/e2e/flows/attendance/downloads/…`), wiping React state. Observed effects: department chips reset to "8/8" between click and export (REP-14), report-type `aria-pressed` reset (REP-07), page navigation during the ATT-09 toggle check, and mid-test reloads that the runner auto-retried (ATT-08C, AUD-16). The client track documented this exact Vite hazard in `reports/fixes/client/FIXES.md`.
- Confirmation: fresh isolated runs on the clean stack → REP-14 PASS, REP-07 PASS; full run 2 → both PASS and no retries.
- Harness fix (this directory only): new `vite.e2e.config.ts` wraps the app config and sets `server.watch.ignored = ['**/reports/**', …]`; served app code is identical. This is the same mitigation the client verification track used.

### 4. Non-failures worth recording
- ATT-17 SKIP — environment limitation unchanged: `--use-fake-ui-for-media-stream` auto-grants camera, so a browser-level camera denial cannot be simulated with the required launch flags.
- AUD-16 was SKIP before (dependency on AUD-15 in the earlier evidence); it now runs and PASSes (manual ABSENT record visible + deletable).

## Intentional behaviour changes from the fix campaign — verified

| Expected change | Verified by | Evidence |
|---|---|---|
| Duplicate open-session guard → second check-in 409, UI shows clear error, not offline-saved/queued | ATT-08B, ATT-08C | toast at click = "Duplicate punch — already recorded"; `openhr_checkin_sync_queue` null after click/drain/reload; 1 open row. `evidence/att-08b-duplicate-queue.json`, `evidence/att-08c-two-open-sessions.json`; API probe: second punch → 409 "An attendance session is already open for this day — check out before checking in again" |
| Attendance Save Corrections writes audit_logs row | AUD-12 | 1 new `attendance/UPDATE` row, actor ADMIN (`evidence/aud-12-audit-log-check.json`) |
| Attendance Delete writes audit_logs row | API probe (not covered by a suite check) | PATCH → 1 UPDATE row; DELETE → 1 DELETE row; actor ADMIN; probe rows cleaned up, attendance back to 147 |
| Reports summary CSV uses GW-#### employee ids | REP-09 | id column: GW-2006, GW-2003, GW-3678, GW-2001, GW-2002, GW-2005, GW-1001, GW-2004 (`evidence/rep-09-summary-csv.json`, `downloads/REP-09-summary-all.csv`) |
| Inverted custom date range blocked | REP-04 | role=alert "Invalid date range…"; preview invalid; all export buttons disabled (`evidence/rep-04-invalid-range.json`) |
| Department token in export filenames | REP-14 | full = `Grace Wood Industry_Employee_Summary_2026-11-01_to_2026-11-30.csv`; filtered = `Grace Wood Industry_Design_Employee_Summary_2026-11-01_to_2026-11-30.csv` (`evidence/rep-14-filenames.json`, `downloads/Grace Wood Industry_Design_Employee_Summary_2026-11-01_to_2026-11-30.csv`) |
| AUD-17 own-record ID = GW-3678 | AUD-17 | modal renders "ID: GW-3678" (`evidence/aud-17-own-record-id.json`, `screens/aud-17-own-record-id-missing.png`) |
| Check-in success toast | ATT-06 | **NOT implemented** — still no toast (see failure 1) |
| Location-denied state + no-location fallback | ATT-09, ATT-10, ATT-11, ATT-12 | PASS |
| Modal a11y changes (role=dialog, focus, h2 headings, Escape) | AUD-09/AUD-13/AUD-19 etc. | all PASS; no a11y-induced selector break needed patching |

## Before → after repair matrix

| Check | Before | After | Fixed defect |
|---|---|---|---|
| ATT-08B duplicate 409 not queued/dead-lettered | FAIL | **PASS** | client #5 revisited (no offline-save on 4xx) |
| ATT-08C stale-tab later-minute duplicate | FAIL | **PASS** | server #15 open-session guard + client #5 |
| ATT-09 location-denied UI | FAIL (test defect) | **PASS** (patched test) | — |
| AUD-12 audit row on corrections | FAIL | **PASS** | server #14 |
| AUD-17 own-record employee id | FAIL | **PASS** | client #7 |
| REP-04 inverted custom range | FAIL | **PASS** | client #6b |
| REP-09 summary CSV GW ids | FAIL | **PASS** | client #6a |
| REP-14 department export filename | FAIL | **PASS** | client #6c |
| ATT-06 success toast | FAIL | FAIL | unchanged pre-existing gap (lead fixing) |

## Files changed in this directory (no app code touched)

- `spec-attendance.cjs` — ATT-09 stale-locator fix (re-query the toggle after its aria-label flips); documented in-line.
- `vite.e2e.config.ts` — **new** verification-only Vite config (watch ignores `reports/` etc.; app code identical).
- `RESULTS.json`, `results-detailed.json` — updated with run 2 (56/1/1; cleanup restored 147/147).
- Preserved prior evidence: `RESULTS.before-fix.json`, `results-detailed.before-fix.json`, `RESULTS.run1-prescribed-stack.json`, `results-detailed.run1-prescribed-stack.json`, `screens/run1-postfix/` (failing-state screenshots/evidence from run 1).
- `screens/`, `downloads/`, `evidence/` — regenerated in place by the fixed-code run 2 (screenshots of passing states). Old evidence was not deleted; the pre-fix screenshots were necessarily superseded in place by this re-run, and run-1 failing-state copies are kept in `screens/run1-postfix/`.

## Caveats

- The pre-fix `results-detailed.before-fix.json` is a stale summary from an earlier partial run (23/32/3) and does not match the curated `RESULTS.before-fix.json` (47/9/2); the before counts above are taken from the authoritative `RESULTS.before-fix.json`.
- Run 1 (prescribed stack, no watch suppression) is kept as evidence of the harness fragility; run 2 (same app code, watch-suppressed) is the authoritative post-fix measurement.

## Cleanup (verified)

- :8082 API and :3002 web verification jobs killed; both ports free.
- `dropdb fieldmark_e2e_att` → database dropped.
- `rm -rf /tmp/fm-e2e-att` → data dir removed; no leftover Playwright/headless processes.
- User instance untouched and still running (:3000, :8080); no git commit made.
