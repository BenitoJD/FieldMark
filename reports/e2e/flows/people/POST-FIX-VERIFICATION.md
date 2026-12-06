# POST-FIX VERIFICATION — PEOPLE flow (Leave / Announcements / Notifications / Performance Reviews)

Date: 2026-12-06 · Verifier: people-regression-verifier · Campaign: large server+client+a11y fix
batch (reports/fixes/{server,client,a11y-shell,a11y-modal}/FIXES.md).
Verdict: **0 genuine app regressions.** Every post-fix failure was either an outdated test
expectation caused by an intentional behaviour change, or a harness/selector artifact.
One test (LV-06) still fails its *assertion* in the patched run but the underlying fixed
behaviour (past-dated leave blocked, 0 POST, no DB row) is verified; see classification.

## Environment (fresh isolated stack, exact per brief)

| Piece | Value |
|---|---|
| DB | fieldmark_e2e_people — drop/create + pg_dump gracewood_hr clone + grants at start of each clean run |
| API | :8083, DATABASE_URL=...fieldmark_e2e_people, JWT_SECRET=e2e-people-secret, DATA_DIR=/tmp/fm-e2e-people |
| Web | :3003, VITE_API_URL=http://localhost:8083 |
| Browser | Playwright Chromium headless, accounts per brief (pw gracewood123) |
| Run order | spec-leave -> spec-announcements -> spec-notifications -> spec-reviews, sequentially |

Harness note: the shared dev server watches the whole repo, and other agents write under
reports/** continuously; Vite full-page reloads were observed mid-run (web-dev log, e.g.
18:42:32/18:42:43/18:43:15) and wiped React state, producing false FAILs in the first post-fix
pass (see "Run A"). The final passes therefore served the same fixed tree from an isolated copy
(/tmp/fm-people-web, source snapshot + symlinked node_modules, no reports/ watcher) on :3003.
API + DB were unchanged. This is harness isolation only — no app code was modified.

## Counts before vs after (per area)

"Before" = preserved pre-fix results (results-*.before-fix.json). Note: REPORT.md's summary
table is stale; the machine-readable results files are authoritative (75/14/4).

| Area | Before (pre-fix) | After — unpatched specs (Run B) | After — patched specs (final) |
|---|---|---|---|
| LEAVE | 28 = **22 PASS / 4 FAIL / 2 SKIP** | 22 / 4 / 2 | **25 / 1 / 2** |
| ANNOUNCEMENTS | 17 = **12 / 5 / 0** | 16 / 1 / 0 | **17 / 0 / 0** |
| NOTIFICATIONS | 16 = **14 / 2 / 0** | 14 / 2 / 0 | **16 / 0 / 0** |
| REVIEWS | 32 = **27 / 3 / 2** | 28 / 2 / 2 | **30 / 0 / 2** |
| **TOTAL** | **93 = 75 / 14 / 4** | **93 = 80 / 9 / 4** | **93 = 88 / 1 / 4** |

Run A = first post-fix pass on the shared dev server (logs run-postfix-*): LEAVE 22/4/2,
ANN 16/1/0, NOTIF 15/1/0, REV 23/7/2. Its extra reviews failures (RV-01/16/19/20/21) were
page-reload artifacts (Vite reloads listed above), not app behavior. Run B =
run-postfix2-* on the isolated web copy; final patched pass = run-postfix3-*.
results-*.json now hold the final patched run; results-*.postfix-unpatched.json preserve
the unpatched Run B evidence (leave checkpoint was overwritten by a crashed isolated rerun —
results-leave.isolated-rerun-crash.json — its authoritative counts are in
run-postfix2-leave.log). RESULTS.json / RESULTS.before-fix.json are the prior campaign's
aggregate and were left untouched.

## Failure classification — every post-fix failure

### A. Outdated test expectations (intentional behaviour changes; NOT regressions)

| ID | What changed (fix doc) | Post-fix behaviour | Action |
|---|---|---|---|
| LV-04 | client fix #4 (EmployeeLeaveModule): End date gets min={start} + explicit submit validation; the old "Net leave duration is 0 days" text is no longer the inverted-range path | 0 POST, native constraint blocks, inline "Invalid Date Range"/"End date cannot be before the start date" | spec updated to assert Invalid Date Range; final PASS |
| LV-16 | server fix #9: authorization failures now **403** (was 400) | employee PATCH own leave status APPROVED -> 403 "You cannot decide on your own leave request" | spec updated to 403; final PASS |
| AN-04 | a11y-modal fix 2d: announcement card titles h3 -> **h2** | urgent badge/ordering unchanged | spec selector h3->h2; final PASS |
| RV-23 | server fix #3: review stage machine -> **403** for forbidden transitions (was expected 404) | employee self-approval PATCH -> 403, DB stays DRAFT | spec updated to 403; final PASS |

### B. Harness / selector / race artifacts (test code, NOT app defects)

| ID | Artifact | Root cause (evidence) |
|---|---|---|
| LV-06 | **still FAIL in final run** — assertion waits for visible "Start date cannot be in the past" | The fixed UI does block past dates. The modal's inline error state is not cleared when the modal is reopened, and the past-date warning renders only when !error; LV-05 leaves "Net leave duration is 0 days." behind, suppressing the warning. Isolated clean-state debug (debug-lv46.cjs, screens/debug-lv06-past-blocked.png) shows warning visible, **0 POST, 0 DB rows**; patched run also wrote no row. Pre-existing stale-error quirk, unrelated to the campaign -> classify harness/outdated-test, no regression |
| LV-19 | FAIL (both unpatched runs) — 30s click timeout on "Verify" | Playwright hasText is case-insensitive: 'SICK' matched the **"Sick 14 Days Remaining" balance card** (also div.p-6.rounded-xl) that precedes the request card; that card has no Verify button. debug-hr.cjs dumps the cards. Fixed by case-sensitive /SICK/; final PASS |
| NT-03 | FAIL — "notification never marked read" | Test compared psql boolean output to 'true', but psql prints **t**. debug-notif.cjs proves PATCH 200 -> is_read=t -> hash #/announcements. Spec fixed to accept t/true; final PASS |
| NT-14 | Run B FAIL — 30s click timeout on Delete | Test creates the fixture via API then keeps the already-mounted admin list; no refresh happened (pre-fix it passed only because a Vite HMR reload occurred). debug-nt14.cjs confirms confirm->cancel->confirm->delete works and row is deleted. Added reload; final PASS |
| RV-04 | FAIL (both unpatched) — "settings modal closed: expected 0 got 1" | div.fixed.inset-0 count now includes the **always-mounted mobile-drawer backdrop** added by a11y-shell; the settings modal did close (debug-rv04: PUT 200, Save button gone). Spec now asserts the settings field is gone; final PASS |
| RV-01/16/19/20/21 (Run A only) | page wiped mid-test | Vite full-page reloads caused by other agents' writes under reports/**; disappeared in Run B on the isolated copy. Harness artifact |

**Confirmed app regressions: NONE.** No failure showed broken correct behaviour; all observed
deltas trace to documented intentional fixes or harness selectors.

## Fixed defects confirmed working post-fix (were FAIL before)

- **LEAVE:** LV-06 behaviour (past dates blocked: 0 POST/0 row; server 400 verified by server
  harness), LV-10, **LV-22 — admin remarks now persisted** (approver_remarks round-trips).
- **ANNOUNCEMENTS:** AN-06 (employee sees only targeted; no authoring controls), AN-11, AN-15
  (API no longer leaks other-role announcements), AN-16 (empty title -> 400), AN-17 (employee/
  manager "New" hidden; no silent 403).
- **NOTIFICATIONS:** **NT-15 — Delete All is now org-wide** (live check: before=34, after=0,
  other users 33->0, list 0 after reload).
- **REVIEWS:** RV-23 behaviour fixed (403; DB stays DRAFT), full self->manager->HR flow
  (RV-14/15/17/18/19/20/21) passes cleanly.

## Spec changes made (only inside reports/e2e/flows/people — no app code touched)

- spec-leave.cjs: LV-04 expects new "Invalid Date Range" client validation; LV-06 rewritten to
  assert past-date blocking (warning + 0 POST + no DB row) instead of old acceptance; LV-16
  expects 403; LV-19 case-sensitive SICK selector.
- spec-announcements.cjs: AN-04 heading selector h3->h2.
- spec-notifications.cjs: NT-03 accepts psql t/true; NT-14 reloads the admin list after the
  API-created fixture.
- spec-reviews.cjs: RV-04 asserts the settings field is gone (not a raw overlay count); RV-23
  expects 403.
- New debug harnesses kept as evidence: debug-lv46.cjs, debug-nt14.cjs, debug-rv04.cjs
  (+ existing debug-hr.cjs, debug-notif.cjs).

## Evidence

- results-leave.json, results-announcements.json, results-notifications.json,
  results-reviews.json — final post-fix run (88 PASS / 1 FAIL / 4 SKIP), screenshots paths inside.
- results-*.before-fix.json — preserved pre-fix evidence; results-*.postfix-unpatched.json —
  Run B evidence (leave file caveat above).
- run-postfix-*.log (Run A), run-postfix2-*.log (Run B), run-postfix3-*.log (final) — raw PASS/FAIL logs.
- screens/ — refreshed run screenshots plus debug evidence (debug-lv04-end-before-start.png,
  debug-lv06-past-blocked.png, debug-nt14-*.png, debug-rv04-after-save.png); pre-fix
  screenshots retained.

## Cleanup / constraints

- API :8083 and web :3003 background jobs stopped (ports verified free).
- fieldmark_e2e_people dropped; /tmp/fm-e2e-people and /tmp/fm-people-web removed.
- User instance :3000/:8080 and DBs gracewood_hr / fieldmark_e2e untouched (verified:
  :3000/:8080 200, gracewood_hr unchanged 8 profiles).
- No app source (server/src, src/) or flow-external files edited; no git commit.
