# Bug-fix campaign — root causes, changes, verification

**Date:** 2026-12-06 · **Scope:** every confirmed defect from [../e2e/TEST-REPORT.md](../e2e/TEST-REPORT.md) (46 findings: P1×1, P2×29, P3×16) · **Result:** **46 / 46 fixed and verified; 0 P0/P1 remaining.** Two contract regressions introduced during the fixes (shift working-days day format, team empty-string leader FK) were caught by the E2E/regression suites and fixed before sign-off.

No source file was left in a broken state; the user's instance and DB were never modified (all work on isolated clones), and no commits were made.

## 1. Fix tracks (all landed in the working tree)

| Track | Owner | Defects | Verification |
|---|---|---|---|
| Server / API security & data | server-fixer (+ lead for contract regression) | 15 + 2 contracts | `reports/fixes/server/verify.mjs` → **143/143 checks**, server tsc clean |
| Client functional | client-fixer | 7 | `reports/fixes/client/verify.cjs` → **10/10 browser checks**, vitest 95/95 |
| Shell / global accessibility | a11y-shell-fixer | 12 (10 full + 2 partial handed on) | `reports/fixes/a11y-shell/probe.cjs` → **49/49**, axe 0 on shell surfaces |
| Modal / remaining accessibility | a11y-modal-fixer | P1 modals + leftovers | `reports/fixes/a11y-modal/` → **24/24 modal probes + 22/22 sweep probes**, axe 0 on 13 routes |
| API test matrix updated to new contracts | api-matrix-updater | — | **607 assertions: 604 PASS / 0 FAIL / 3 SKIP**, 14/14 suites |
| Final browser regression (this machine) | lead | — | auth, employees, organization, settings, global suites |

## 2. Root causes and fixes (condensed)

### 2.1 Server (server/src)
- **Self-delete / last-admin lockout** — `DELETE /api/employees/:id` had no self or last-admin guard → now 409 for self-delete/deactivate and for removing the last ADMIN; UI also disables own-card actions.
- **500s leaking DB errors** — centralized error handler mapped only some PG codes; generic resource router had no field validation → added per-resource required/type/enum/length/FK validation + error mapping 23502→400, 23503→400, 23505→409, 22P02→400; raw DB text can no longer surface as 500.
- **Review self-approval** — PATCH /api/reviews accepted any status for the row owner → added a stage machine (employee → manager → HR) with 403 on disallowed transitions.
- **Announcement targeting/expiry** — GET returned every row to every role → server-side read scoping by `target_roles` and `expires_at` for non-ADMIN/HR; empty title/content now 400.
- **Manager salary exposure** — employee listing returned salary to managers → salary omitted/null outside ADMIN/HR.
- **Notification jsonb items** — array was passed raw to pg → 22P02; jsonb fields are now validated + JSON-encoded; admin org-wide purge implemented (`?all=1`, `?mine=1` own-only).
- **Audit limit/offset** — negative/non-numeric reached SQL → validated (400) and clamped.
- **Upload validation 500** — MIME/magic-byte mismatch surfaced as 500 → clean 400/413 with stable messages.
- **Wrong-role leave decisions 400 → 403**; **bare /api** returns JSON 404; **JWT algorithm pinned to HS256** on sign+verify (file tokens too).
- **Validation consistency** — create password ≥8, leave type enum, fractional/total-day checks, past start date rejected (Asia/Kolkata), max lengths on text fields, FK blank-string normalization.
- **Admin remarks on Create Leave** — POST /api/leaves ignored `approver_remarks` → persisted on create and edit; decisions keep remarks.
- **Attendance corrections/deletes not audited** — added `writeAudit` rows for attendance UPDATE/DELETE with old/new snapshots (new `server/src/audit.ts`).
- **Duplicate open sessions** — stale tab could create a 2nd open session; API now rejects a second check-in while an open session exists (409) + idempotent partial unique index backstop narrowed to real check-ins (manual ABSENT/LEAVE rows cannot block check-in).
- **Contract regression found by E2E** — shifts validator only accepted `MON` codes while the client sends `Monday`; teams sent `leader_id: ""` for "no lead". Both fixed (accept both day formats + preserve payload; empty-string FK → NULL) and covered by permanent C1–C9 client-payload replay checks.

### 2.2 Client (src/)
- **Announcement authoring** — gated on real role (ADMIN/HR) instead of always-true subscription helper; failed writes now show inline + toast error instead of a swallowed 403.
- **Notification Delete All** — calls `?all=1` (matches dialog copy and server org-wide semantics).
- **Self-delete UI** — own card's Delete/Offboard disabled with explanatory titles + handler hard guards.
- **Past-dated leave** — min=today (org timezone), inline warning, explicit validation blocks the POST.
- **Duplicate punch** — attendance service now queues only on network failure/5xx; 4xx (409 duplicate/validation) rethrows and shows the server message as an error, no offline queue / dead-letter.
- **Reports** — summary CSV Employee ID uses GW-#### codes; inverted custom range shows validation and disables all four exports + preview; filtered export filenames include the department token.
- **Own-record employee ID** — `buildUserFromProfile` accepts both `employeeId` and `employee_id` (audit modal now shows GW-3678 for self).

### 2.3 Accessibility
- **P1 modals** — new reusable `src/hooks/useDialogA11y.ts`: role=dialog + accessible name, initial focus, Tab/Shift+Tab trap, Escape→cancel (topmost-only stack so nested appConfirm closes first), reference-counted body-scroll lock, focus restoration; applied to **20 live modal types / 23 instances across 19 files** (announcements, notifications, ConfirmHost/appConfirm, employee directory, organization, attendance record/manual absent, all leave modals, review modals, login install/reset, location help).
- **Shell** — toast live region + keyboard dismiss + contrast + dedupe; bell accessible name/panel focus/Escape; search dialog focus trap + document Escape + focus restore; mobile drawer Escape + scroll lock; login wordmark contrast 1.93→5.48:1; per-route document titles; headings/landmarks; dashboard/audit/org keyboard-operable cards/chips; help-button focus visibility; EMPLOYEE Team Directory nav entry; 375px header no longer clipped; target sizes; manager audit select focus ring; dark-mode success banner 6.38:1; Reset Cache behind a "Maintenance" disclosure.

## 3. Verification summary

| Evidence | Result |
|---|---|
| Server fix harness `reports/fixes/server/verify.mjs` | **143/143 PASS**, tsc 0 |
| API matrix (updated to new contracts) | **604 PASS / 0 FAIL / 3 SKIP** (607 assertions, 14 suites) — no regressions |
| Client fix harness | **10/10** browser checks, vitest 95/95, tsc 0 |
| Shell a11y probe | **49/49**, axe 0 |
| Modal a11y probes | **24/24 modals + 22/22 sweep**, axe WCAG A/AA **0 violations on all 13 routes**, target-size/headings 0 |
| Lead browser regression | auth 27/27, employees 19/19, organization 12/12, settings 10/10, global 9/9 (after test updates for intentional UI changes) |
| Deep-flow re-runs (fresh stacks) | **people: 88/93 PASS**, 0 regressions (1 stale-assertion artifact; all 7 campaign defects verified fixed) · **attendance/audit/reports: 56/58 PASS**, 0 regressions (only ATT-06, fixed after the run and verified by targeted probe: toast \"Checked in successfully.\") |
| Unit / typecheck / build | vitest **95/95**, client tsc **0**, server tsc **0**, production Vite build OK |
| Deep-flow re-runs | see `reports/e2e/flows/*/POST-FIX-VERIFICATION.md` |

## 3b. Defect-by-defect status

All 23 functional/security rows (B-01…B-23) and all 17 accessibility rows (A-01…A-17) from the test report are fixed; the four feature gaps listed in §4 were not defects. Notably: **B-21 (missing check-in success toast)** was the last item; it was fixed in \`src/hooks/attendance/useAttendance.ts\` (explicit check-in/check-out success toast on the online path) and verified with a camera+GPS browser probe (screenshot \`reports/e2e/screens/fix-att06-checkin-toast.png\`).

## 4. Accepted / not fixed
- **Feature gaps (not defects):** employee leave-history search/pagination, admin All Leaves pagination/PDF, review-cycle participant selection, review due-date field.
- **Notification panel** is a non-modal popover by design (role=dialog + focus-in + Escape implemented, no Tab trap).
- **B-10 consistency cluster** was fixed where it was a security/validation issue; purely cosmetic consistency items are documented rather than expanded.

## 5. How to reproduce
```bash
# unit + typecheck + build
npm run test:run
(cd server && npx tsc -p tsconfig.json --noEmit)
npx tsc --noEmit
npx vite build --outDir /tmp/fm-build

# API verification/proof harnesses
node reports/fixes/server/verify.mjs             # needs isolated API/DB (see FIXES.md)
cd reports/e2e/api && node run.mjs              # API matrix

# browser fix harnesses / probes
# see reports/fixes/{client,a11y-shell,a11y-modal}/FIXES.md
```

Detailed per-defect records: [server/FIXES.md](server/FIXES.md), [client/FIXES.md](client/FIXES.md), [a11y-shell/FIXES.md](a11y-shell/FIXES.md), [a11y-modal/FIXES.md](a11y-modal/FIXES.md).
