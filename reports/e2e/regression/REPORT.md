# FieldMark / Grace Wood Industry HR — App-wide Regression + Accessibility Audit (Notification Upgrade)

**Auditor:** regression-audit (independent verifier — no application code was written or modified)
**Date:** 2026-12-10 (baseline 01:32–02:11 IST, final 08:44–09:15 IST)
**Target:** isolated stack — web `http://127.0.0.1:3002` (frozen final snapshot), API `http://127.0.0.1:8082`, Postgres `fieldmark_regression` (clone of `fieldmark_e2e`).
**Write scope:** `reports/e2e/regression/` only. `src/`, `server/`, `docs/`, `package.json` and other reports directories were never edited.

---

## 1. Verdict

**PASS — the notification upgrade is regression-free on the audited surfaces and the upgraded notification UX is functionally complete and accessible.**

- Baseline (pre-change, frozen stack): **all 6 existing suites green** (auth 27/27, employees 19/19, organization 12/12, settings 10/10, global 9/9, control sweep 0 app errors) plus route/role audit 5/5, 188 client unit tests, 0 TS errors, successful production build.
- Final (frozen integrated tree): **all suites green** — the same 6 suites 100 % after adapting four intentionally-changed copy/selector assertions (test drift, §4), plus route/role audit 5/5, control sweep 0 app errors, and the new notification matrix: **API contract 13/13, functional UX 12/12, accessibility 6/6**.
- Unit/type/build: client **266/266**, server **29/29**, client+server `tsc` **0 errors**, `vite build` success.
- **No open app regressions were found.** The only notification defects found during the campaign (mobile unlabeled Select control, tablist roving focus, bell→prefs focus restore) were reported to the team and are **verified fixed** on the final tree (§5). Two P3 API/doc-contract deviations and one optional deep-link enhancement remain as notes only (§6).

---

## 2. Environment & method

| Item | Value |
|---|---|
| Browser harness | Playwright 1.61.1 / Chromium headless, fake camera/mic, 1440×900 default, 375×812 mobile, light + dark |
| Runtime | Node v24.14.1, npm 11.11.0, Vite 6.4.3, Vitest 4.1.10 |
| Database | PostgreSQL 16.13 (Homebrew); API on `fieldmark_regression` (16 seeded profiles; accounts admin@gracewood.example, priya@gw.demo (HR), deepa@gw.demo (MANAGER), arjun@gw.demo (EMPLOYEE), kavya@gw.demo (EMPLOYEE); all `gracewood123`) |
| Isolated API | `:8082`, `DATABASE_URL=postgres://gracewood:gracewood@localhost:5432/fieldmark_regression`, `NODE_ENV=development`, `JWT_SECRET=dev-only-secret-change-me`, `DATA_DIR=/tmp/fm-regression-data-final` |
| Isolated web | `:3002`, `VITE_API_URL=http://127.0.0.1:8082` |
| Accessibility | vendored axe-core (`reports/e2e/regression/axe.min.js`, 553 KB) injected in-page; WCAG 2.0/2.1 A+AA tags |
| DB verification | `psql` side-checks (read_at, dedupe index, stored rows for muted types, org config settings) |

**Why a frozen snapshot was used.** The live worktree started receiving notification edits at 01:34 (Vite HMR full-reloads killed in-flight browser suites), so the baseline browser runs were executed against a frozen pre-change client (git HEAD `48eddce` + the pre-existing uncommitted "updates" feature that was already in the worktree) with a frozen pre-change API built from the same snapshot. The final runs were executed against a frozen snapshot of the integrated tree taken at the freeze signal; both API and web served from that snapshot so results were deterministic.

**Recorded tree state (both runs).**
```
HEAD             48eddce856df4a237766103be12081f9a5d2ba69   (unchanged all day)
worktree        216 entries in git status --porcelain (216 pre-existing changes incl. notification upgrade; 168 at baseline start)
git diff sha256  8c8d8c5f27125dae5d07bf2d217007f0d763b4b3a7fac25135e5f648dd87779d  (identical at final freeze)
```
Baseline log: `logs/baseline-frozen/`, `logs/baseline/checks.log`, `git-baseline.txt`
Final log: `logs/final/` (`git-state.txt`, `diff-sha.txt`, `checks.log`, suite logs)

**Commands (exact)**
```bash
# DB (createdb -T failed because the shared e2e DB had live API connections → pg_dump/restore used instead)
pg_dump -U gracewood -h localhost -d fieldmark_e2e --no-owner --no-privileges -Fc -f /tmp/fm_e2e.dump
createdb -U gracewood -h localhost fieldmark_regression
pg_restore -U gracewood -h localhost -d fieldmark_regression --no-owner --no-privileges /tmp/fm_e2e.dump

# API (frozen final snapshot)
cd /tmp/fm-final-root/server && DATABASE_URL=postgres://gracewood:gracewood@localhost:5432/fieldmark_regression   PORT=8082 NODE_ENV=development JWT_SECRET=dev-only-secret-change-me   DATA_DIR=/tmp/fm-regression-data-final npx tsx src/index.ts
# Web (frozen final snapshot)
cd /tmp/fm-final-root && VITE_API_URL=http://127.0.0.1:8082 npx vite --port 3002 --strictPort

# Unit / types / build (run inside the frozen final snapshot)
npm run test:run          # client: 266/266
npm run test:server       # server: 29/29
npx tsc --noEmit          # 0 errors
(cd server && npx tsc --noEmit)   # 0 errors
npx vite build --outDir /tmp/fm-final-build

# Browser suites (from reports/e2e/regression; E2E_BASE/E2E_API/E2E_RESULTS/E2E_SCREENS parameterised)
cd reports/e2e/regression
export E2E_BASE=http://127.0.0.1:3002 E2E_API=http://127.0.0.1:8082        E2E_RESULTS=$PWD/results/final E2E_SCREENS=$PWD/screens/final
for s in auth employees organization settings global; do
  NODE_PATH=$HOME/.local/lib/node_modules node spec-$s.cjs; done
SWEEP_ROLES=ADMIN,HR,MANAGER,EMPLOYEE SWEEP_NAME=controls-final   NODE_PATH=$HOME/.local/lib/node_modules node spec-controls.cjs
ROUTE_RESULTS_SUBDIR=final NODE_PATH=$HOME/.local/lib/node_modules node spec-route-audit.cjs
E2E_DB=fieldmark_regression NODE_PATH=$HOME/.local/lib/node_modules node spec-notif-api.cjs
E2E_DB=fieldmark_regression NODE_PATH=$HOME/.local/lib/node_modules node spec-notif-ux.cjs
E2E_DB=fieldmark_regression NODE_PATH=$HOME/.local/lib/node_modules node spec-notif-a11y.cjs
```

---

## 3. Baseline vs final results

### 3.1 Browser suites (identical copies of the existing suites, parameterised base URLs)

| Suite | Baseline (pre-change) | Final (integrated) | Delta / classification |
|---|---|---|---|
| **spec-auth** | **27 / 27 PASS** | **27 / 27 PASS** (after test-drift adaptation §4.1) | no regression; A19 expectation updated for redesigned bell panel |
| **spec-employees** | **19 / 19 PASS** | **19 / 19 PASS** | no regression |
| **spec-organization** | **12 / 12 PASS** | **12 / 12 PASS** (after §4.3/4.4) | no regression; O01/O09 expectations updated for v2 notification settings copy |
| **spec-settings** | **10 / 10 PASS** | **10 / 10 PASS** | no regression |
| **spec-global** | **9 / 9 PASS** | **9 / 9 PASS** (after §4.2) | no regression; G09 now whitelists the by-design SSE abort on navigation |
| **spec-controls** (all 4 roles) | 1142 controls clicked, **0 page errors, 0 console errors**, 12 locator-timeout artifacts | 1195 controls clicked, **0 page errors, 0 console errors**, 10 locator-timeout artifacts | no regression; artifacts are Reports column-toggle locator shifts (identical class both runs) |
| **spec-route-audit** (role × page + 375px) | **5 / 5 PASS** (20 axe scans, 0 violations) | **5 / 5 PASS** (20 axe scans, 0 violations) | no regression |
| **spec-notif-api** (new) | n/a (endpoints did not exist) | **13 / 13 PASS** | new feature contract verified |
| **spec-notif-ux** (new) | n/a (bell/center not present) | **12 / 12 PASS** | new notification UX verified |
| **spec-notif-a11y** (new) | n/a | **6 / 6 PASS**, 0 axe violations, 0 findings | new notification a11y verified |

Machine-readable results: `results/baseline/results-*.json`, `results/final/results-*.json`, `results/results-controls-baseline.json`, `results/results-controls-final.json`.

### 3.2 Unit / types / build

| Check | Baseline | Final |
|---|---|---|
| `npm run test:run` (client) | 188 / 188 pass (22 files) | **266 / 266 pass (29 files)** |
| `npm run test:server` (server) | n/a (script/tests did not exist) | **29 / 29 pass (2 files)** |
| `npx tsc --noEmit` (client) | 0 errors | **0 errors** |
| `(cd server && npx tsc --noEmit)` | 0 errors | **0 errors** |
| `npx vite build` | success (PWA 74 precache entries, 2874 KiB) | **success (PWA 76 precache entries, 2941 KiB)** |

### 3.3 Test counts (hand-written suites)

| Track | Baseline | Final |
|---|---|---|
| Existing 5 suites | 77 / 77 | 77 / 77 (after §4 drift updates) |
| Route/role audit | 5 / 5 | 5 / 5 |
| Control sweep | 1142 clicks / 0 app errors | 1195 clicks / 0 app errors |
| Notification API | — | 13 / 13 |
| Notification UX | — | 12 / 12 |
| Notification a11y | — | 6 / 6 |
| Unit (client + server) | 188 | 266 + 29 |

---

## 4. Test-drift adaptations (intentional redesign — not regressions)

Four assertions in the inherited suites encode the *old* notification surfaces. They were updated in the **copied** regression specs only (originals untouched) after verifying each new behaviour live on the frozen tree:

1. **A19 (auth)** — old panel text (`No notifications` / `View All Announcements`) no longer exists. New bell renders a labelled `role=dialog` panel with recent rows, an empty state "You're all caught up" and a "View all notifications" footer; Escape closes it. Spec now asserts the dialog open/close behaviour.
2. **G09 (global)** — the only "request failure" is `/api/notifications/stream :: net::ERR_ABORTED`, the authenticated SSE stream being aborted on navigation/unload (by design of the fetch-based stream). Whitelisted in the error collector.
3. **O01 (organization)** — the NOTIFICATIONS tab title is now **"Automatic notification types"** (v2 semantics: enabled types gate automatic events only; email digest removed), with "N OF 7 ENABLED" / "Enable all".
4. **O09 (organization)** — org quiet hours now use the **"Enable organization quiet hours"** switch and a sticky **"Save notification settings"** button; sanitised times save and persist. The test toggles/saves/reloads and restores the original value (functional equivalent of the documented v2 behaviour; also independently covered by UX-12 and API NAPI-08/NAPI-13).

Evidence for the actual behaviour of each adapted assertion: `logs/final/auth.rerun.log`, `logs/final/global.rerun.log`, `logs/final/organization.rerun.log` (all 27/27, 9/9, 12/12), plus the new `spec-notif-*` suites.

---

## 5. Confirmed defects found during this campaign (all fixed & re-verified)

These were found in the **early integration pass** (live tree) and reported to the team; the final frozen tree was re-tested and each is now clean. No open defects remain.

| ID | Sev | Defect | Repro (pre-fix) | Expected vs actual | Root-cause hypothesis | Status / evidence |
|---|---|---|---|---|---|---|
| N-01 | **P2 (WCAG 4.1.2)** | Notification Center "Select" (selection-mode) toggle had **no accessible name below 640 px**. At 375×812 the icon is `aria-hidden` and its only label span is `hidden sm:inline` → axe `button-name` serious, Playwright aria snapshot `- button`. Keyboard/SR users could not identify the phone control. | login kavya@gw.demo → `#/notifications` → viewport 375×812 → inspect/axe the toggle next to search | accessible name at all breakpoints vs no name | responsive CSS hides the only text node; icon is decorative (`aria-hidden`) and no `aria-label` fallback | **FIXED** (aria-label added). Final: A11Y-05 passes; axe notification-center scans 0 serious violations (`logs/early-notif-a11y.log`, `results/final/results-notif-a11y.json`) |
| N-02 | P3 | Center tabs: arrow keys changed `aria-selected` but **focus did not move** to the selected tab (roving `tabindex` then pointed elsewhere). | keyboard: focus All tab, press ArrowRight | focus follows selection (WAI-ARIA tabs pattern) vs focus stays on old tab | missing focus move in the arrow-key handler | **FIXED** (roving focus). Final A11Y-03 records no finding; `tabIndexes: All:-1, Unread2:0` while Unread selected |
| N-03 | P3 | Closing the **Preferences modal opened from the bell** restored focus to the bell *popover container*, not the bell button (the bell's panel-focus effect won the race). | open bell → Preferences → Escape → read `document.activeElement` | focus returns to the bell trigger | two competing focus effects (dialog restore vs bell panel autofocus) | **FIXED**; final A11Y-02/A11Y-06 pass (focus stays inside the bell widget, keyboard journey has no dead ends) |
| N-04 | P2 | Server leave-notification fan-out bug (fixed by the team before the final freeze): manager→HR forwarding did not notify ADMIN/HR. | employee applies leave; manager approves/forwards | ADMIN + HR receive LEAVE notification referencing the request | — | **VERIFIED FIXED** independently via API on the frozen tree: created a leave as arjun@gw.demo; ADMIN and HR each received `Leave request awaiting HR verification` with `reference_type=leave`, `reference_id=<leave id>`, unread counts incremented (`+/probe`, see §7.7) |

Also listed by the team as fixed and re-verified by this audit's final runs: center live-prepend + cross-tab read propagation (UX-07), footer "caught up" copy (UX-10), desktop type chips wrap (A11Y-05 desktop pass / UX-04), bell aria labels (UX-01).

---

## 6. Remaining findings — P3 notes only (no app regression)

1. **API/doc deviation: `limit > 100` is clamped to 100 (HTTP 200) instead of rejected.** `docs/NOTIFICATIONS.md` lists limit `1..100`; the server returns 200 with `page.limit=100`. Acceptable defensive behaviour; recorded for contract completeness. Evidence: NAPI-01.
2. **API/doc deviation: `PUT /api/notifications/preferences` silently drops unknown keys (200) instead of rejecting them.** The docs say "unknown keys rejected" but also carve out legacy `emailDigestFrequency` as dropped/ignored; the implementation drops *any* extra key (verified with `fooBar`, 200, not persisted). Client sends the canonical shape, so no user impact. Evidence: NAPI-08 (asserted current behaviour + note) and `server/src/notificationRules.ts` comment "Unknown fields ... are dropped".
3. **Optional enhancement (P3 UX):** automatic `LEAVE` notifications carry `action_url=null`, so activating such a row in the bell/center does not deep-link (bell falls back to the Notification Center; center rows are inert). Manual admin sends and OVERTIME notifications do carry deep links (verified working). Not required by the contract; note for a future polish.
4. **Harness observations, not app issues:** (a) `Reports` column-toggle control sweep clicks time out because the button list re-renders after each toggle (12 baseline / 10 final, same class both runs; section not affected otherwise); (b) SSE `ERR_ABORTED` on navigation is expected lifecycle (whitelisted in G09 and in the UX error collector); (c) toast auto-dismiss pauses on hover by design — the audit parks the pointer away from the stack when asserting dismissal.

---

## 7. Notification UX findings (final tree — functional)

Environment: ADMIN/HR/MANAGER/EMPLOYEE logged in through the UI; API ndbmutation + psql assertions; screenshots under `screens/final/`.

1. **Bell (all 4 roles).** Accessible button `aria-label="Notifications[, N unread]"`, `aria-haspopup="dialog"`, `aria-expanded`, `aria-controls="notification-panel"`, visible unread badge, polite `aria-live` "N unread notifications" region. Opens by click or **ArrowDown**, focus moves into the labelled `role=dialog` panel; **Escape** closes and restores focus. Shows recent 8 rows (unread dot/marker, priority badge, type icon, relative time) and footer actions: "View all notifications", "Notification preferences", and (ADMIN/HR only) "Manage notifications". Empty state "You're all caught up". Badge caps at "99+". Evidence: UX-01/UX-02, `notif-ux-01-*-bell.png`, probe (`You're all caught up | New notifications will appear here`).
2. **Notification Center `#/notifications` (all roles).** `h1` + count summary; `role=tablist` All/Unread with roving tabindex and arrow-key support; type chips with live counts and `aria-pressed`; 300 ms debounced search + clear; day grouping (Today/Yesterday/Earlier); cursor **Load more** (first page 20 rows → 26 after load); row actions with accessible names ("Mark as read: <title>", "Mark as unread: …", "Delete notification: …"); delete uses `appConfirm` (cancel keeps, confirm removes); **selection mode** bulk mark-read/delete; "Mark all read" drops unread count to 0; filtered empty state "No notifications match those filters"; error state + Retry recovers from an aborted request; `aria-live` status messages; page title carries the unread prefix (`(1) Notifications — Grace Wood Industry HR`). Evidence: UX-04/UX-05/UX-09/UX-10, `notif-ux-04-center.png`, `notif-ux-10-empty-state.png`.
3. **Preferences modal (bell + center).** `role=dialog`, `aria-modal=true`, labelled heading, focus trap (15 Tab presses stay inside), Escape flushes pending changes, closes, and returns focus into the bell widget. Live auto-save (debounced): toasts toggle, per-type mute (7 types, org-disabled types annotated), tri-state quiet hours (inherit org / custom window / off) with inline validation alert for invalid times; values round-trip through the API (`mutedTypes`, `quietHours`, `toasts`). Evidence: UX-03, A11Y-02.
4. **Admin console `#/admin-notifications` (ADMIN/HR).** Stats cards TOTAL / UNREAD / TODAY / RECIPIENTS + 7-day chart with accessible `role=img` label; search / type / unread filters + pagination ("Load more" / "End of log"); rows show recipient name · email · role · read state and read time; single **delete with confirmation**; **Clear all** raises the danger dialog ("Delete ALL notifications for the entire organization — read and unread… This cannot be undone") — cancel leaves data intact; **send modal** with All Users / By Role / Specific Users modes, live recipient count, 7 types, 4 priorities (LOW/NORMAL/HIGH/URGENT), optional action link from the server allowlist, title/message validation. Delivery verified for all three modes: ALL = 16 rows, BY_ROLE(EMPLOYEE) = N rows, SPECIFIC(Kavya) = 1 row; success toast "Notification sent to N recipients"; admin log row shows the recipient identity. Evidence: UX-06, `notif-ux-06-admin-console.png`.
5. **Real-time delivery across two contexts.** With an EMPLOYEE (Kavya) tab open and an ADMIN console in a second browser: sending via the UI delivered the SSE event in ~1–3 s → badge incremented, live **toast** shown with title/message/type/time/View, "View" deep-linked to `#/overtime` and marked the row read in the DB (`read_at` set); max 3 toasts stacked; auto-dismiss ≈6 s (hover/focus pauses by design); cross-tab: after "Mark all read" in a second tab, the first tab's badge cleared on refocus. Evidence: UX-07, `notif-ux-07-employee-toast.png`.
6. **Quiet hours / muting semantics (server-computed).** Quiet hours custom window covering "now": NORMAL toast suppressed while inbox/badge still updated; URGENT toast shown (bypass); muted type produced no toast and was hidden from the inbox list/counts while the row remained stored (DB check). SSE payloads verified independently: `{silent:true/false}`, `{muted:true}` on the stream; `include_muted=1` re-exposes. Evidence: UX-08, NAPI-07/NAPI-09.
7. **Server-side automatic event fan-out.** Overtime/leave events create notifications server-side; leave approval notification reached ADMIN and HR with a live deep-linkable reference (see N-04 verification). Announcement fan-out is server-owned (browser no longer creates notification rows).
8. **Organization → Notifications (v2).** "Automatic notification types" (7 types, counts, enable/disable all), warn banner when all off, **Organization quiet hours** (toast-only, inherit/override semantics explained), sticky Save; toggling a type + enabling quiet hours 21:00–06:00, saving and reloading persisted both via UI and via `settings.notification_config` API read-back; original settings restored. Email digest is gone (no email by design). Evidence: UX-12.
9. **Role gating & navigation.** `#/admin-notifications` is ADMIN/HR only; MANAGER/EMPLOYEE deep links redirect to `#/dashboard` (no admin send UI visible); `#/notifications` is available to all roles; sidebar shows "Notifications" for all roles and "Manage Notifications" only for ADMIN/HR, with an unread badge. Evidence: UX-11, route audit `denied #/admin-notifications → #/dashboard` for both roles.
10. **API contract (independent, 13 checks).** Pagination/cursor round-trip/no duplicates; snake_case DTO + `read_at` semantics set/clear; action_url allowlist (rejects `javascript:`, absolute URLs, traversal; accepts `/dashboard`, `/notifications`, `/attendance`, `/camera-lab`); ownership + ADMIN/HR override; **DELETE scope default = "mine" only** (other users' rows survive) and `scope=all` organization-wide for ADMIN/HR; admin log `all=1` + `stats` role-gated with recipient identity; muting hidden vs stored; `GET/PUT preferences` + legacy `/api/settings/user-prefs/notification` parity; SSE `ready/notification/unread/removed` + muted/silent + 401 unauthenticated; `q` wildcard escaping; bulk delivered count + unknown recipient 400 + employee 403; 405 + Allow; DB schema `read_at`/`dedupe_key` columns, 4 indexes incl. partial unique dedupe index (duplicate insert blocked), retention config present.

---

## 8. Accessibility audit (final tree)

| Check | Result |
|---|---|
| axe-core (WCAG 2.0/2.1 A+AA) | **0 violations** across 6 scans: bell panel, preferences modal, notification center, admin send modal, bell panel **dark**, center **dark** (and 20 route-audit scans also 0) |
| Keyboard-only journey | Login → Tab to the bell (visible focus ring) → Enter opens → Tab to "View all notifications" → Enter lands on the center → row actions reachable; no dead ends, no focus traps outside modals |
| Dialogs | Preferences modal + Send Notification modal: `role=dialog`, `aria-modal=true`, labelled, focus enters, Tab/Shift+Tab wrap, Escape closes through Cancel semantics, focus restored |
| Bell | dialog popover labelled, arrow-key open, Escape + focus restore, polite live region for unread count |
| Center | single `h1`, tablist/tab/tabpanel roles + arrow keys + roving focus (fixed), `aria-pressed` chips, `aria-live` status, accessible row action names, list semantics |
| Target sizes | preferences controls ≥ **53 px** height; center row action buttons **32×32 px** (≥ WCAG 2.2 24 px min); bell/notification controls ≥ 32 px |
| Visible focus | verified computed outline/ring on bell, prefs trigger, tabs, view-all, send button during keyboard journey |
| Mobile 375 px | bell panel, center page, preferences modal, admin send modal: **no horizontal overflow** (route audit 28 mobile page visits: 0 overflow) |
| Dark mode | notification surfaces render with theme tokens; axe dark scans 0 violations; screenshots captured |
| Form labelling | every control in the send modal has a label/aria-label (checked programmatically); validation errors use `role=alert` |
| Toasts | `aria-live="polite"` + `aria-relevant="additions"` region labelled "New notifications"; per-toast `role=status`; View/Dismiss are labelled buttons; Escape dismisses |

**Previously reported a11y items specifically re-verified fixed:** mobile Select accessible name (N-01), tablist focus-follows-selection (N-02), bell→prefs focus restore (N-03). All pass on the frozen final tree.

---

## 9. Coverage matrix — role × page

`✓` reachable and rendered without console/page/network errors (route audit + manual pass), `↪` role-gated deep link redirected to Dashboard with a toast, `·` not in that role's navigation.

| Page (hash) | ADMIN | HR | MANAGER | EMPLOYEE |
|---|---|---|---|---|
| Dashboard `#/dashboard` | ✓ | ✓ | ✓ | ✓ |
| My Profile `#/profile` | ✓ | ✓ | ✓ | ✓ |
| Team Directory `#/employees` | ✓ | ✓ | ✓ | ✓ |
| Attendance check-in `#/attendance/clock-in` | ✓ | ✓ | ✓ | ✓ |
| Attendance logs `#/attendance` | ✓ | ✓ | ✓ | ✓ |
| Attendance Audit `#/attendance-audit` | ✓ | ✓ | ✓ | ↪ |
| Overtime `#/overtime` | ✓ | ✓ | ✓ | ✓ |
| Leave `#/leaves` | ✓ | ✓ | ✓ | ✓ |
| Announcements `#/announcements` | ✓ | ✓ | ✓ | ✓ |
| Notifications (center) `#/notifications` | ✓ | ✓ | ✓ | ✓ |
| Manage Notifications `#/admin-notifications` | ✓ | ✓ | ↪ | ↪ |
| Performance Reviews `#/reviews` | ✓ | ✓ | ✓ | ✓ |
| Audit Trail `#/audit` | ✓ | ✓ | ↪ | ↪ |
| Organization `#/organization` | ✓ | ✓ | ↪ | ↪ |
| Reports `#/reports` | ✓ | ✓ | ↪ | ↪ |
| Settings `#/settings` | ✓ | ✓ | ↪ | ↪ |
| Dual Camera Lab `#/camera-lab` | ✓ | ✓ | ✓ | ✓ |

Coverage also included: sidebar/quick-action control sweep for all 4 roles × 13 pages (1195 distinct controls clicked, 0 app errors), Dashboard quick actions, directory CRUD flows, leave lifecycle, attendance check-in/logs, announcements, overtime approve/reject, reviews, reports exports/toggles, organization tabs incl. the new Notifications tab, settings/profile, audit trail, camera-lab, and the full notification surfaces above. Mobile 375 px and dark-mode passes covered 17 pages per role.

---

## 10. What passed (summary)

- **Auth/session** 27 assertions incl. lockout isolation, token revocation, deep-link gating, brand/helper UI, guide links, notification bell (new panel), theme persistence.
- **Employee directory** 19 assertions incl. search by every field, CSV/PDF exports, provision→login end-to-end, edit persistence (P0 regression), password reset, offboard/reactivate, delete confirmation, manager/employee scoping, zero console errors.
- **Organization** 12 assertions incl. all 9 tabs, full CRUD on departments/designations/teams/holidays/shifts/geofences, leave defaults, **v2 notification settings**, org identity, workflow route, zero console errors.
- **Settings/profile** 10 assertions incl. appearance persistence, profile validation, admin verification panel, self-service password change, avatar upload.
- **Global shell** 9 assertions incl. mobile drawer, no horizontal overflow at 375 px, dark mode on every route, history, skip-link, API-failure banner, notification mark-all-read, employee route gating, zero runtime/network errors touring every route (SSE navigation abort excluded as by-design).
- **Notification platform** as detailed in §7 — bell, center, preferences, admin console + send modes, real-time two-context delivery, toasts incl. max-3/dismiss/View, quiet hours + URGENT bypass, muting, deep links, mark read/all, delete, bulk, empty/error states, org settings, role gating, and the full API contract incl. SSE and DB invariants.

---

## 11. Evidence & screenshots

- **Screenshots (final): 29 PNG** under `screens/final/` — key ones:
  - [notif-ux-01-admin-bell.png](screens/final/notif-ux-01-admin-bell.png), [notif-ux-01-employee-bell.png](screens/final/notif-ux-01-employee-bell.png), [notif-ux-01-hr-bell.png](screens/final/notif-ux-01-hr-bell.png), [notif-ux-01-manager-bell.png](screens/final/notif-ux-01-manager-bell.png)
  - [notif-ux-04-center.png](screens/final/notif-ux-04-center.png), [notif-ux-06-admin-console.png](screens/final/notif-ux-06-admin-console.png), [notif-ux-07-employee-toast.png](screens/final/notif-ux-07-employee-toast.png), [notif-ux-10-empty-state.png](screens/final/notif-ux-10-empty-state.png)
  - a11y: [notif-a11y-01-bell.png](screens/final/notif-a11y-01-bell.png), [notif-a11y-03-center.png](screens/final/notif-a11y-03-center.png), [notif-a11y-05-mobile-bell.png](screens/final/notif-a11y-05-mobile-bell.png), [notif-a11y-05-mobile-center.png](screens/final/notif-a11y-05-mobile-center.png), [notif-a11y-05-mobile-prefs.png](screens/final/notif-a11y-05-mobile-prefs.png), [notif-a11y-05-dark-bell.png](screens/final/notif-a11y-05-dark-bell.png), [notif-a11y-05-dark-center.png](screens/final/notif-a11y-05-dark-center.png)
  - route audit: [route-admin-notifications-center-.png](screens/final/route-admin-notifications-center-.png), [route-employee-notifications-center-.png](screens/final/route-employee-notifications-center-.png), per-role dashboards.
- **Screenshots (baseline): 14 PNG** under `screens/baseline/` (frozen pre-change stack).
- **Logs:** `logs/baseline-frozen/*.log` (5 suites + controls + route audit), `logs/baseline/checks.log` (unit/tsc/build), `logs/final/*.log` (checks, 5 suites, controls, route audit, notif-ux/api/a11y), `logs/early-*.log` (early integration findings incl. N-01).
- **Machine-readable:** `results/baseline/`, `results/final/`, `results/results-controls-{baseline,final}.json`, `results/final/notif-a11y.json` (axe + findings), `results/final/route-audit.json` (per-route console/page/HTTP/axe/overflow data + sidebar inventory per role).
- **Tree state:** `logs/final/git-state.txt`, `logs/final/diff-sha.txt`, `logs/final/source-sha.txt`, `git-baseline.txt`.

---

## 12. Reproducing the notification-focused pass

```bash
# With the isolated stack running (see §2):
cd reports/e2e/regression
export E2E_BASE=http://127.0.0.1:3002 E2E_API=http://127.0.0.1:8082 E2E_DB=fieldmark_regression        E2E_RESULTS=$PWD/results/final E2E_SCREENS=$PWD/screens/final
NODE_PATH=$HOME/.local/lib/node_modules node spec-notif-api.cjs    # 13 contract checks
NODE_PATH=$HOME/.local/lib/node_modules node spec-notif-ux.cjs     # 12 functional UX checks (includes 2-browser real-time)
NODE_PATH=$HOME/.local/lib/node_modules node spec-notif-a11y.cjs   # 6 a11y checks (axe + keyboard + 375px/dark)
```

---

## 13. Data integrity & cleanup

- **User-facing stacks were never touched:** `gracewood_hr` (user DB) received no connections/edits; `fieldmark_e2e` (shared test DB / main test stack :8081) was only read via `pg_dump` to seed the isolated clone. Main stack (:8081/:3001) remained healthy throughout.
- **Isolated resources:** API :8082 and web :3002 (this audit's jobs) plus temporary snapshot dirs under `/tmp` were stopped/removed after the run; `fieldmark_regression` (and the earlier `…_early` clone) were dropped. My clone never shared a database with other testers.
- **No app code changed.** Only `reports/e2e/regression/` was written (suite copies, new notification audit specs, results, screenshots, logs, this report). No git commits.
- **Frozen states recorded:** baseline snapshot = HEAD + pre-existing worktree "updates" feature; final snapshot = the integrated tree at freeze (diff sha `8c8d8c5f…`, HEAD `48eddce`, 216 changed/untracked entries).

---

### Appendix A — result files

| File | Contents |
|---|---|
| `results/baseline/results-{auth,employees,organization,settings,global,route-audit}.json` | baseline runs (frozen pre-change stack) |
| `results/final/results-{auth,employees,organization,settings,global,route-audit}.json` | final runs (frozen integrated tree, adapted expectations for §4 drift) |
| `results/final/results-{notif-api,notif-ux,notif-a11y}.json` | notification contract/UX/a11y |
| `results/final/route-audit.json` | per-role per-route errors/axe/overflow/sidebar matrix |
| `results/results-controls-{baseline,final}.json` | control sweeps |
| `logs/final/checks.log` | unit/tsc/build final |
| `logs/baseline/checks.log` | unit/tsc/build baseline |
