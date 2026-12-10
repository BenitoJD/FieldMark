# Notification Platform — Independent E2E Verification Report

**Task:** task-2 — exhaustive E2E verification of the production notification upgrade (FieldMark / Grace Wood Industry HR).
**Owner:** e2e-notifications (independent verifier). **Write scope:** reports/e2e/notifications/ only — no application code was edited.
**Generated:** 2026-12-10T03:59:07.236Z (run 1210035210-0a60).

---

## 1. Verdict

- **138 / 138 automated tests PASS**, 0 FAIL, 0 SKIP, in 416s wall clock.
- 4 defects were found and reported during the campaign: **1 x P1, 2 x P2 (all confirmed + FIXED by the implementation team and re-verified green here)**, plus 1 x P3 documentation mismatch (resolved by contract clarification). No open P0/P1/P2 defects remain in the notification platform.
- Coverage: API/contract/security matrix, DB side-effects, bell, Notification Center, admin console, live SSE/toasts, cross-tab sync, multi-user isolation, roles, mobile 375px, dark mode, keyboard/AT, empty/loading/error states. See the per-test table and the coverage matrix.

## 2. Environment & method

| Item | Value |
|---|---|
| Web | http://localhost:3001 (lead-managed Vite dev) |
| API | http://127.0.0.1:8081 (lead-managed server) |
| Database | PostgreSQL fieldmark_e2e (psql local trust auth) |
| Browser | Playwright/Chromium headless (global) |
| Node | v24.14.1 |
| Viewports | 1440x900, 375x812 (mobile), dark mode |
| Accounts | admin@gracewood.example (ADMIN), priya@gw.demo (HR), deepa@gw.demo (MANAGER), arjun@gw.demo / kavya@gw.demo (EMPLOYEE) — password gracewood123 |

Method: independent black-box Playwright automation (browser) + Node fetch (API contract and SSE streams via ReadableStream/AbortController) + direct psql assertions on fieldmark_e2e. No application code is imported by the suite; selectors are semantic (roles/aria-labels) and every page carries console/pageerror/failed-request/HTTP>=400 capture. Fixtures are created with a unique E2E-NT-<runId>- title prefix and deleted in finally; failed cases were re-run in isolation before classification. A multi-session browser (separate contexts per role) is used for cross-user, cross-tab and hidden-tab scenarios; the lead-managed stack was reused (no separate servers were started).

## 3. Results by suite

| Suite | Tests | PASS | FAIL | SKIP | Duration | File |
|---|---|---|---|---|---|---|
| API contract & security matrix (`api`) | 47 | 47 | 0 | 0 | 2s | results-api.json |
| Notification bell (header) (`bell`) | 17 | 17 | 0 | 0 | 67s | results-bell.json |
| Notification Center (`center`) | 23 | 23 | 0 | 0 | 56s | results-center.json |
| Admin notification console (`admin`) | 19 | 19 | 0 | 0 | 51s | results-admin.json |
| Live delivery & realtime UI (`realtime`) | 16 | 16 | 0 | 0 | 60s | results-realtime.json |
| Roles, responsive & dark mode (`roles-responsive`) | 16 | 16 | 0 | 0 | 181s | results-roles-responsive.json |

## 4. Confirmed defects (found by this suite)

Severity: **P0** blocks use/data loss · **P1** serious security or functional break · **P2** incorrect behaviour with workaround · **P3** polish/consistency.

### DEF-1 — [P1] Any non-empty mutedTypes broke every visible inbox read (400) — **FIXED + VERIFIED**

- **Tests:** `NT-API-38`, `NT-API-13`, `NT-API-14`
- **Root cause / detail:** PUT /api/notifications/preferences with mutedTypes non-empty made GET /api/notifications, /unread-count and /counts return 400 {"error":"Invalid identifier or date format"} (backend Postgres 22P02). Root cause: the two count helpers spread the muted type array into parameters so a scalar text value reached a text[] comparison. Fix landed+restarted; regression covered by NT-API-38 (muted hidden from list/unread/counts, include_muted works) and the muted SSE test NT-RT-07.
- **Repro:** PUT prefs {mutedTypes:["LEAVE"],quietHours:null,toasts:true} -> 200; GET /api/notifications -> 400; restore mutedTypes:[] -> 200.
- **Evidence:** `evidence/mute-400-repro.txt`

### DEF-2 — [P2] Cursor pagination skipped rows created in the same second — **FIXED + VERIFIED**

- **Tests:** `NT-API-05`
- **Root cause / detail:** The list route built nextCursor with String(last.created); String(Date) has second precision, so the cursor rounded DOWN to the second and every remaining row inside that second was skipped (page 2 empty for a 25-row burst). Root cause was the call site (encodeCursor itself was fine). Fix: pass the Date/toISOString so milliseconds are kept. Re-verified: 25 rows page 10/10/5; NT-API-05 green.
- **Repro:** Create 25 notifications ~6ms apart, GET limit=10, follow nextCursor -> second page returned 0 rows instead of 10.
- **Evidence:** `evidence/cursor-ms-truncation.txt`

### DEF-3 — [P2] Cursor pagination skipped same-millisecond (microsecond) burst rows — **FIXED + VERIFIED**

- **Tests:** `NT-CTR-22`
- **Root cause / detail:** Residual of DEF-2: even with milliseconds, Postgres created carries microseconds while the cursor was encoded from a JS Date (ms only). A single-statement insert of 45 rows shares one created value; page 2 returned [] because every remaining row sorted after the truncated bound. Fix: the list now returns an internal created_cursor text column (to_char ... .US microseconds), encodeCursorTimestamp base64urls it and the helper column is stripped from responses. Re-verified with the same-microsecond burst: 20/20/5, 45 unique ids.
- **Repro:** Insert 45 notifications in one SQL statement; GET limit=20 then follow cursor -> 0 rows on page 2.
- **Evidence:** `evidence/cursor-microsecond-truncation.txt`

### DEF-4 — [P3] Preferences PUT accepted unknown keys instead of rejecting them (documentation mismatch) — **DOCUMENTED (contract clarified, no code change needed)**

- **Tests:** n/a
- **Root cause / detail:** docs/NOTIFICATIONS.md said unknown keys are rejected; the server ignores unknown/legacy keys (including emailDigestFrequency) and fills omitted fields with defaults. Lead standardised the documented semantics as: PUT replaces the whole object, omitted fields reset to defaults, unknown/legacy keys are ignored. NT-API-37 verifies legacy digest keys are ignored/dropped; NT-API-35 verifies strict type/shape validation still returns 400.
- **Repro:** PUT prefs {"mutedTypes":[],"quietHours":null,"toasts":true,"foo":1} -> 200 (ignored foo).
- **Evidence:** `review note in RESULTS.json; test NT-API-35/37`

### Harness flakes vs application defects

Every non-green test during the campaign was re-run in isolation (ONLY=<test id>) before classification. Verdicts: the 4 items in section 4 are the only real application/contract findings (each reproduced deterministically, reported with evidence, and the 3 code bugs re-verified fixed). Every other intermediate red was a harness artifact against the concurrently-landing UI (stale copy/case, pre-frozen selectors, a route-glob that missed the request, a 3.6s-under-load clear-filters delay) and each was fixed in the suite or proven green in isolation - none was masked as a skip or converted to a pass without isolated evidence. Final isolated-rerun evidence for the last observed timing flake: NT-CTR-07 (Clear filters restores the list) passed 3/3 consecutive isolated runs; the assertion now polls up to 10s for the restored list, and the full-suite run below is green.

## 5. Every test

| Test | Suite | Status | ms | Note / failure | Evidence |
|---|---|---|---|---|---|
| `NT-API-01` | api | PASS | 7 |  | `[]` |
| `NT-API-02` | api | PASS | 33 |  |  |
| `NT-API-03` | api | PASS | 7 |  |  |
| `NT-API-04` | api | PASS | 43 |  |  |
| `NT-API-05` | api | PASS | 284 |  |  |
| `NT-API-06` | api | PASS | 17 |  |  |
| `NT-API-07` | api | PASS | 3 |  |  |
| `NT-API-08` | api | PASS | 10 | limit=101 -> 200 page.limit=100 |  |
| `NT-API-09` | api | PASS | 14 |  |  |
| `NT-API-10` | api | PASS | 18 |  |  |
| `NT-API-11` | api | PASS | 13 |  |  |
| `NT-API-12` | api | PASS | 17 |  |  |
| `NT-API-13` | api | PASS | 12 |  |  |
| `NT-API-14` | api | PASS | 3 |  |  |
| `NT-API-15` | api | PASS | 2 |  |  |
| `NT-API-16` | api | PASS | 12 |  |  |
| `NT-API-17` | api | PASS | 4 |  |  |
| `NT-API-18` | api | PASS | 3 |  |  |
| `NT-API-19` | api | PASS | 16 |  |  |
| `NT-API-20` | api | PASS | 18 |  |  |
| `NT-API-21` | api | PASS | 26 |  |  |
| `NT-API-22` | api | PASS | 17 |  |  |
| `NT-API-23` | api | PASS | 30 |  |  |
| `NT-API-24` | api | PASS | 16 |  |  |
| `NT-API-25` | api | PASS | 37 |  |  |
| `NT-API-26` | api | PASS | 8 |  |  |
| `NT-API-27` | api | PASS | 25 |  |  |
| `NT-API-28` | api | PASS | 54 |  |  |
| `NT-API-29` | api | PASS | 50 |  |  |
| `NT-API-30` | api | PASS | 45 |  |  |
| `NT-API-31` | api | PASS | 71 |  |  |
| `NT-API-32` | api | PASS | 86 |  |  |
| `NT-API-33` | api | PASS | 7 |  |  |
| `NT-API-34` | api | PASS | 17 |  |  |
| `NT-API-35` | api | PASS | 5 |  |  |
| `NT-API-36` | api | PASS | 10 |  |  |
| `NT-API-37` | api | PASS | 20 |  |  |
| `NT-API-38` | api | PASS | 45 |  |  |
| `NT-API-39` | api | PASS | 17 |  |  |
| `NT-API-40` | api | PASS | 119 |  |  |
| `NT-API-41` | api | PASS | 81 |  |  |
| `NT-API-42` | api | PASS | 27 |  |  |
| `NT-API-43` | api | PASS | 44 |  |  |
| `NT-API-44` | api | PASS | 104 |  |  |
| `NT-API-45` | api | PASS | 19 |  |  |
| `NT-API-46` | api | PASS | 26 |  |  |
| `NT-API-47` | api | PASS | 38 |  |  |
| `NT-BELL-01` | bell | PASS | 51 | {"aria":"Notifications, 3 unread","unread":3,"badgeText":"3","badge":3} | `screens/bell-01-badge.png` |
| `NT-BELL-02` | bell | PASS | 613 |  | `screens/bell-02-panel.png` |
| `NT-BELL-03` | bell | PASS | 2173 |  | `screens/bell-03-recent-cap.png` |
| `NT-BELL-04` | bell | PASS | 1599 |  | `screens/bell-04-activate.png` |
| `NT-BELL-05` | bell | PASS | 1593 |  | `screens/bell-05-toggle-read.png` |
| `NT-BELL-06` | bell | PASS | 3012 |  | `screens/bell-06-mark-all.png` |
| `NT-BELL-07` | bell | PASS | 723 |  | `screens/bell-07-escape.png` |
| `NT-BELL-08` | bell | PASS | 403 |  | `screens/bell-08-keyboard.png` |
| `NT-BELL-09` | bell | PASS | 2874 |  | `screens/bell-09-empty.png` |
| `NT-BELL-10` | bell | PASS | 3732 |  | `screens/bell-10-error.png` |
| `NT-BELL-11` | bell | PASS | 33197 |  | `screens/bell-11-prefs-modal.png` |
| `NT-BELL-12` | bell | PASS | 2839 |  | `screens/bell-12-view-all.png` |
| `NT-BELL-13` | bell | PASS | 3662 |  | `screens/bell-13-admin-link.png` |
| `NT-BELL-14` | bell | PASS | 2178 |  | `screens/bell-14-99plus.png` |
| `NT-BELL-15` | bell | PASS | 789 |  |  |
| `NT-BELL-16` | bell | PASS | 2 |  |  |
| `NT-BELL-17` | bell | PASS | 1778 |  |  |
| `NT-CTR-01` | center | PASS | 62 |  | `screens/ctr-01-header.png` |
| `NT-CTR-02` | center | PASS | 30 |  | `screens/ctr-02-groups.png` |
| `NT-CTR-03` | center | PASS | 32 |  | `screens/ctr-03-rows.png` |
| `NT-CTR-04` | center | PASS | 1946 |  | `screens/ctr-04-tabs.png` |
| `NT-CTR-05` | center | PASS | 1933 |  | `screens/ctr-05-chips.png` |
| `NT-CTR-06` | center | PASS | 3887 |  | `screens/ctr-06-search.png` |
| `NT-CTR-07` | center | PASS | 762 |  | `screens/ctr-07-empty-filtered.png` |
| `NT-CTR-08` | center | PASS | 2426 |  | `screens/ctr-08-activate.png` |
| `NT-CTR-09` | center | PASS | 698 |  | `screens/ctr-09-toggle.png` |
| `NT-CTR-10` | center | PASS | 2141 |  | `screens/ctr-10-delete.png` |
| `NT-CTR-11` | center | PASS | 1109 |  | `screens/ctr-11-mark-all.png` |
| `NT-CTR-12` | center | PASS | 2055 |  | `screens/ctr-12-bulk-read.png` |
| `NT-CTR-13` | center | PASS | 1935 |  | `screens/ctr-13-bulk-delete.png` |
| `NT-CTR-14` | center | PASS | 4289 |  | `screens/ctr-14-load-more.png` |
| `NT-CTR-22` | center | PASS | 3975 |  | `screens/ctr-22-burst.png` |
| `NT-CTR-15` | center | PASS | 2786 |  | `screens/ctr-15-empty.png` |
| `NT-CTR-16` | center | PASS | 4160 |  | `screens/ctr-16-error.png` |
| `NT-CTR-17` | center | PASS | 2190 |  | `screens/ctr-17-skeleton.png` |
| `NT-CTR-18` | center | PASS | 2930 |  | `screens/ctr-18-prefs.png` |
| `NT-CTR-19` | center | PASS | 1486 |  | `screens/ctr-19-keyboard.png` |
| `NT-CTR-20` | center | PASS | 3606 |  | `screens/ctr-20-deeplink.png` |
| `NT-CTR-23` | center | PASS | 2610 | (2) Dashboard — Grace Wood Industry HR | `screens/ctr-23-doc-title.png` |
| `NT-CTR-21` | center | PASS | 3557 |  |  |
| `NT-ADM-01` | admin | PASS | 7155 |  | `screens/adm-01-role-guard.png` |
| `NT-ADM-02` | admin | PASS | 46 | ["TOTAL 3","UNREAD 2","TODAY 3","RECIPIENTS 2"] | `screens/adm-02-stats.png` |
| `NT-ADM-03` | admin | PASS | 37 |  | `screens/adm-03-delivery-log.png` |
| `NT-ADM-04` | admin | PASS | 2487 |  | `screens/adm-04-search.png` |
| `NT-ADM-05` | admin | PASS | 5649 |  | `screens/adm-05-filters.png` |
| `NT-ADM-06` | admin | PASS | 1546 |  |  |
| `NT-ADM-07` | admin | PASS | 154 |  | `screens/adm-07-send-modal.png` |
| `NT-ADM-08` | admin | PASS | 224 |  | `screens/adm-08-send-all.png` |
| `NT-ADM-09` | admin | PASS | 344 |  | `screens/adm-09-send-role.png` |
| `NT-ADM-10` | admin | PASS | 664 |  | `screens/adm-10-send-specific.png` |
| `NT-ADM-11` | admin | PASS | 2252 |  | `screens/adm-11-validation.png` |
| `NT-ADM-12` | admin | PASS | 2220 |  | `screens/adm-12-send-failure.png` |
| `NT-ADM-13` | admin | PASS | 2777 |  | `screens/adm-13-delete-one.png` |
| `NT-ADM-14` | admin | PASS | 2567 |  | `screens/adm-14-clear-all.png` |
| `NT-ADM-15` | admin | PASS | 4820 |  | `screens/adm-15-error.png` |
| `NT-ADM-16` | admin | PASS | 1562 |  | `screens/adm-16-pagination.png` |
| `NT-ADM-17` | admin | PASS | 3920 |  | `screens/adm-17-hr-send.png` |
| `NT-ADM-18` | admin | PASS | 4289 |  |  |
| `NT-ADM-19` | admin | PASS | 3 | live="No unread notifications" |  |
| `NT-RT-01` | realtime | PASS | 650 |  | `screens/rt-01-live-toast.png` |
| `NT-RT-02` | realtime | PASS | 41 |  | `screens/rt-02-toast-content.png` |
| `NT-RT-03` | realtime | PASS | 6092 |  | `screens/rt-03-toast-dismissed.png` |
| `NT-RT-04` | realtime | PASS | 418 |  | `screens/rt-04-toast-view.png` |
| `NT-RT-05` | realtime | PASS | 849 |  |  |
| `NT-RT-06` | realtime | PASS | 1556 |  | `screens/rt-06-toast-max.png` |
| `NT-RT-07` | realtime | PASS | 3488 |  | `screens/rt-07-muted-live.png` |
| `NT-RT-08` | realtime | PASS | 2962 |  | `screens/rt-08-toasts-off.png` |
| `NT-RT-09` | realtime | PASS | 3080 |  | `screens/rt-09-quiet-hours.png` |
| `NT-RT-10` | realtime | PASS | 6984 | document.hidden=true | `screens/rt-10-hidden-tab.png` |
| `NT-RT-11` | realtime | PASS | 3103 |  | `screens/rt-11-cross-tab.png` |
| `NT-RT-12` | realtime | PASS | 3248 |  | `screens/rt-12-isolation.png` |
| `NT-RT-13` | realtime | PASS | 3092 |  | `screens/rt-13-reconnect.png` |
| `NT-RT-14` | realtime | PASS | 13934 | visible after 7.5s hover=true | `screens/rt-14-toast-pause.png` |
| `NT-RT-15` | realtime | PASS | 2575 | (1) Dashboard — Grace Wood Industry HR | `screens/rt-15-live-title.png` |
| `NT-RT-16` | realtime | PASS | 2507 |  |  |
| `NT-RR-01` | roles-responsive | PASS | 6 |  |  |
| `NT-RR-02` | roles-responsive | PASS | 96056 |  |  |
| `NT-RR-03` | roles-responsive | PASS | 4110 |  | `screens/rr-03-prefs-all-roles.png` |
| `NT-RR-04` | roles-responsive | PASS | 7033 |  | `screens/rr-04-admin-denied.png` |
| `NT-RR-05` | roles-responsive | PASS | 8916 |  | `screens/rr-05-sidebar-nav.png` |
| `NT-RR-06` | roles-responsive | PASS | 3992 | {"scrollWidth":375,"innerWidth":375,"overflow":false} | `screens/rr-06-mobile-center.png` |
| `NT-RR-07` | roles-responsive | PASS | 3209 |  | `screens/rr-07-mobile-admin.png` |
| `NT-RR-08` | roles-responsive | PASS | 5846 | center bg lightness=0 | `screens/rr-08-dark-center.png` `screens/rr-08-dark-prefs.png` |
| `NT-RR-09` | roles-responsive | PASS | 2966 |  | `screens/rr-09-prefs-toggle.png` |
| `NT-RR-10` | roles-responsive | PASS | 3531 |  | `screens/rr-10-quiet-hours.png` |
| `NT-RR-11` | roles-responsive | PASS | 2369 |  |  |
| `NT-RR-12` | roles-responsive | PASS | 2454 |  | `screens/rr-12-focus-restore.png` |
| `NT-RR-13` | roles-responsive | PASS | 15637 |  |  |
| `NT-RR-14` | roles-responsive | PASS | 2214 |  | `screens/rr-14-mobile-bell.png` |
| `NT-RR-15` | roles-responsive | PASS | 2793 |  | `screens/rr-15-mobile-prefs.png` |
| `NT-RR-16` | roles-responsive | PASS | 4554 |  | `screens/rr-16-dark-contrast.png` |

## 6. Coverage matrix (role x surface)

| Role | Surface | Covered | Tests |
|---|---|---|---|
| ADMIN | Bell (badge, panel, row actions, keyboard, prefs entry, admin link) | YES | NT-BELL-01..17, NT-RR-01..03 |
| ADMIN | Notification Center (tabs/filters/search/rows/bulk/pagination) | YES | NT-CTR-01..23 |
| ADMIN | Manage Notifications console (stats/log/filters/send/delete/clear all) | YES | NT-ADM-01..19 |
| ADMIN | Preferences modal (toasts/types/quiet hours) | YES | NT-API-33..37, NT-RR-03/09/10/11/12 |
| ADMIN | Live toasts + SSE realtime | YES | NT-RT-01..16 |
| ADMIN | Mobile 375 + dark mode | YES | NT-RR-06/07/08/14/15/16 |
| HR | Bell + center + prefs (role parity) | YES | NT-RR-01..05, NT-ADM-17, NT-API-02 |
| HR | Manage Notifications console + send | YES | NT-ADM-17, NT-API-02/16 |
| MANAGER | Bell + center + prefs | YES | NT-RR-01..05, NT-API-02 |
| MANAGER | Admin console denial | YES | NT-ADM-01, NT-RR-04, NT-API-02 |
| EMPLOYEE | Bell + center + prefs + toasts | YES | NT-BELL-*, NT-CTR-*, NT-RT-*, NT-RR-01..03 |
| EMPLOYEE | Admin console denial + no send access | YES | NT-ADM-01, NT-RR-04, NT-API-02 |
| SYSTEM | API contract/auth/pagination/filters/prefs/SSE handshake | YES | NT-API-01..47 |
| SYSTEM | DB side effects (read_at, dedupe, muted rows, scope safety, fan-out) | YES | NT-API-19..43, NT-API-38, NT-API-41 |

## 7. Not covered / limitations

- Retention prune cron execution (NOTIFICATION_RETENTION_DAYS > 0 with aged rows): the daily cron is not triggerable from outside; covered by server unit tests on pruneNotifications with a fake executor. NT-API-47 only verifies fresh rows are never pruned by read paths.
- Server-side 5-concurrent-SSE-streams-per-user cap: validated by design/unit review, not re-tested from the browser harness (eviction timing is racy at the transport layer).
- Browser polling fallback when SSE is unsupported (client fallback path): exercised only indirectly by the reconnect test NT-RT-13.
- Cross-organisation isolation: the E2E database has a single organisation; all org-scoped queries were verified in-org only.
- Email digest / Web Push / native Android notifications: explicitly out of scope in docs/NOTIFICATIONS.md.
- Rate limiting of notification endpoints beyond the shared app middleware (not part of the notification contract).
- Exact 500-recipient bulk boundary (501 rejected is covered; 500 accepted not exercised to keep the suite fast).
- Server unit tests (notificationRules/prune) and client unit/RTL tests: owned by the implementation agent, not duplicated here.

## 8. Artifacts

- RESULTS.json — machine-readable: environment, counts, per-suite summary, defects with status, every test with status/severity/error/note/evidence.
- results-<suite>.json — per-suite result files (api, bell, center, admin, realtime, roles-responsive).
- screens/ — 85 evidence screenshots (toasts, bell panel, center, admin console, mobile, dark mode, error/empty states).
- evidence/ — original defect evidence transcripts (mute-400-repro.txt, cursor-ms-truncation.txt, cursor-microsecond-truncation.txt).
- probe-*.cjs — exploratory probes used while the feature landed (kept for reproducibility; not part of the suite).

## 9. How to re-run

    cd /Users/benito/Desktop/FieldMark
    NODE_PATH=$HOME/.local/lib/node_modules node reports/e2e/notifications/run-all.cjs
    # single spec or single test:
    NODE_PATH=$HOME/.local/lib/node_modules node reports/e2e/notifications/spec-center.cjs
    ONLY=NT-CTR-22 NODE_PATH=$HOME/.local/lib/node_modules node reports/e2e/notifications/spec-center.cjs
