# Modal / dialog accessibility + remaining a11y defects — Grace Wood Industry HR

Date: 2026-12-06 · Workspace: /Users/benito/Desktop/FieldMark · Owner: a11y-modal-fixer
Track: P1 modal dialog semantics + the seven remaining a11y/consistency leftovers (2a–2g).

## Test environment (self-contained; the :3000/:8080 user instance and gracewood_hr were not touched)

| Component | Command |
|---|---|
| DB clone | `dropdb --if-exists fieldmark_fix_modal; createdb fieldmark_fix_modal; pg_dump --no-owner --no-privileges gracewood_hr \| psql -q fieldmark_fix_modal` + GRANTs to `gracewood` |
| API | `cd server && DATABASE_URL='postgres://gracewood:gracewood@localhost:5432/fieldmark_fix_modal' PORT=8087 JWT_SECRET='fix-modal-secret' DATA_DIR='/tmp/fm-fix-modal' npm run dev` |
| Web | `VITE_API_URL=http://localhost:8087 npm run dev -- --port 3007 --strictPort` |
| probe web | identical tree copied to `/tmp/fm-probe-app` (src, public, index.html, configs; node_modules symlinked) served on **:3008** so other agents' writes to the shared tree cannot hot-reload a measurement run |
| Probes | `cd reports/fixes/a11y-modal && E2E_BASE=http://localhost:3008 NODE_PATH=/Users/benito/.local/lib/node_modules node probe-modals.cjs` / `node probe-sweep.cjs` |

axe-core 4.10.2 is injected from the local cache (`/tmp/axe.min.js`, fallback `reports/e2e/ui-audit/scripts/axe.min.js`). zzFix fixtures: two unverified `zzfix-…@example.test` profiles used only to make the admin verification banner measurable in light and dark mode; both removed with the clone DB.

## Result

**24/24 modal probes, 22/22 route-sweep probes PASS. 0 axe WCAG A/AA violations on all 13 authenticated routes and on 21 open-dialog scans. 0 target-size and 0 heading best-practice violations on all 13 routes. 0 console/page errors. vitest 95/95, `npx tsc --noEmit` clean.**

Before evidence (audited build, `reports/e2e/ui-audit/evidence/deepchecks.json`, summarised in `before-modal-evidence.json`): every audited panel had `role=null`, `aria-modal=null`, focus stayed outside the panel, `bodyOverflow=visible`, **10/10 Tabs escaped the overlay**, and `escapeClosed=false`.

## D1 (P1) — Modal dialogs are not dialogs

### Root cause
All form/confirm overlays were hand-written `fixed inset-0` divs. Nothing set a dialog role or name, nothing moved focus on open, nothing trapped Tab, nothing listened for Escape, nothing locked background scroll, and nothing remembered the trigger. Result: screen readers never announced a dialog, keyboard users tabbed into the page behind the scrim, Escape did nothing, and the page scrolled behind the overlay.

### Fix — one reusable hook, `src/hooks/useDialogA11y.ts`
`useDialogA11y({ open, onClose, titleId?, ariaLabel?, initialFocusRef? })` returns `{ ref, titleId, dialogProps }`; callers spread `dialogProps` on the panel and put `id={titleId}` on the panel heading. While `open`:

* exposes `role="dialog"`, `aria-modal="true"`, and `aria-labelledby` → the visible heading (or `aria-label`), `tabIndex={-1}`;
* captures the previously focused element **during render** (before an `autoFocus` input can steal focus) and restores it on close/unmount;
* moves initial focus to the first focusable control (or the panel), respecting an existing in-panel autoFocus;
* traps Tab/Shift+Tab inside the panel with wrap-around;
* closes on Escape through the caller's `onClose` — always the Cancel path, never submit;
* reference-counts a body-scroll lock (nested dialogs never unlock the page early) with scrollbar-width compensation;
* maintains a dialog stack so only the **topmost** dialog reacts to Escape/Tab (an `appConfirm` over another modal closes first).

Escalation: the panel heading in every overlay was promoted to `h2` with `id={titleId}` so the dialog is named by its real title; modal contents and submit logic are unchanged, animations and backdrop-click behaviour preserved.

### Coverage — 23 hook instances across 19 files; 24 probe checks, all PASS

Each probe opens the overlay and asserts: `role=dialog` + `aria-modal=true` + non-empty accessible name resolving to the heading; focus is inside; 12× Tab and 5× Shift+Tab stay inside; body `overflow:hidden` while open and restored after; Escape closes it with **no mutating request**; focus returns to the trigger; 0 console/page errors; axe WCAG A/AA of the open dialog = 0 violations.

| # | Modal | File | Probe |
|---|---|---|---|
| 1 | Announcement form (new/edit) | components/announcements/AnnouncementFormModal.tsx | PASS |
| 2 | Announcement delete confirm | pages/Announcements.tsx | PASS |
| 3 | Send Notification form | components/notifications/AdminNotificationFormModal.tsx | PASS |
| 4 | `appConfirm` ConfirmHost (Delete All / Reset Cache / stacked confirm) | components/common/ConfirmHost.tsx | PASS (incl. nested) |
| 5 | Employee profile view | pages/EmployeeDirectory.tsx | PASS |
| 6 | Provision / modify account | pages/EmployeeDirectory.tsx | PASS |
| 7 | Delete / offboard / reactivate confirm | pages/EmployeeDirectory.tsx | PASS |
| 8 | Organization shared configuration (DEPT/TEAM/… ) | pages/Organization.tsx | PASS |
| 9 | Attendance record detail / audit editor | pages/AttendanceLogs.tsx | PASS |
| 10 | Manual absent entry | pages/AttendanceLogs.tsx | PASS |
| 11 | Employee New Leave Request | components/leave/EmployeeLeaveModule.tsx | PASS |
| 12 | Manager Evaluate Request | components/leave/ManagerialLeaveModule.tsx | PASS |
| 13 | HR final verification | components/leave/HRLeaveModule.tsx | PASS |
| 14 | Admin create/edit leave | components/leave/AdminLeaveFormModal.tsx | PASS |
| 15 | AdminAllLeaves delete confirm | components/leave/AdminAllLeaves.tsx | PASS |
| 16 | AdminAllLeaves admin review | components/leave/AdminAllLeaves.tsx | PASS |
| 17 | Review Settings | components/review/HRReviewModule.tsx | PASS |
| 18 | Admin create/edit review | components/review/AdminReviewFormModal.tsx | PASS |
| 19 | Login Install Guide | pages/Login.tsx | PASS |
| 20 | Login Reset-Cache confirm | pages/Login.tsx + ConfirmHost | PASS |
| 21 | Attendance location help | components/attendance/LocationDisplay.tsx | PASS |

The legacy (currently unimported) leave flows `components/leave/AdminLeaveFlow.tsx`, `ManagerLeaveFlow.tsx` and `EmployeeLeaveFlow.tsx` were patched too, so no `fixed inset-0` interactive overlay in `src` is left without dialog semantics. Already-fixed shell surfaces (search dialog, notification bell) were intentionally not modified.

## D2 — Remaining leftovers

### 2a. Employee Directory cards were mouse-only
* Root cause: `div onClick` card (~line 710) with no role, no tab stop and no key handler; the whole card opened the profile modal.
* Fix: the card is now a **stretched native `<button>`** overlay (`aria-label="View profile for <name>"`, full-card hit area, `focus-visible` ring) and the admin action row is raised above it (`relative z-10`). Enter/Space work natively; the inner action buttons are siblings of the activation target, so nothing is nested.
* Why not `role="button" + tabIndex=0` on the card container: the card contains real action `<button>`s, and a button-role container with focusable descendants is an axe/WCAG 4.1.2 `nested-interactive` violation. The stretched-button pattern gives the same keyboard behaviour without that regression.
* Verify: probe `employee-card-keyboard` — focus ring present on keyboard focus, Enter opens "Personnel Profile" dialog, Escape restores focus to the card. PASS.

### 2b. Target sizes < 24×24 (WCAG 2.5.8)
* Page-header `HelpButton`: guaranteed `max(size+8, 24)` hit area (already 24–26 px; measured 22 buttons across routes, **min 24×24**).
* `SetupChecklist` per-step "View Guide" (was 22 px): `p-1.5` → 26×26, plus an `aria-label`. "Don't show this again" and "Hide this checklist" (15–18 px): `inline-flex min-h-6` → 24 px.
* `AnnouncementWidget` "View All" (16 px): `inline-flex min-h-6` → 24 px.
* Reports "SELECT ALL"/"CLEAR ALL" (14 px) and the same controls in Employee Directory export filter: `inline-flex min-h-6 px-1.5` → 24 px.
* Also bumped inside edited files: Employee Directory show-password control (16→24), Attendance "Recalculate Status" (22→24), Login maintenance reset (24+).
* Verify: sweep `targets:*` all PASS; axe `target-size` rule on all 13 routes = **0 nodes**.

### 2c. Dark-mode verification banner stayed light green (#d4edda)
* Root cause: `AdminVerificationPanel` used inline styles for the status banner (`#d4edda`/`#155724` success, `#f8d7da`/`#721c24` error) and for its surfaces, so no dark-mode remapping applied.
* Fix: theme-aware Tailwind classes for the banner (`bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-200 dark:border-emerald-500/30`, rose equivalent for errors, `role="status"`), and converted the panel container/table/empty/info-box colours to theme-aware classes (they were white-on-light-text in dark mode too).
* Verify (sweep `dark:banner`): dark mode background **rgb(6, 78, 59)**, text **rgb(110, 231, 183)**, contrast **6.38:1**; not `rgb(212, 237, 218)`; axe colour-contrast on the banner = 0 violations. Light mode still shows the light-green surface (axe 0). Screenshots `after-dark-verification-banner.png` / `after-light-verification-banner.png`. Also removed an axe contrast failure on the panel's Verify button (`#28a745` white 12px = 3.13:1 → `#1e7e34` 5.9:1).

### 2d. Missing h1 / heading order
* `src/pages/Leave.tsx`: added visible `h1` "Leave & Time Off"; `LeaveGuidelines` h3→h2 so the module h3/h4 outline is h1→h2→h3→h4.
* `src/pages/PerformanceReview.tsx`: added visible `h1` "Performance Reviews" (review modules already start at h2).
* `src/pages/Attendance.tsx` (camera check-in route, previously no heading at all): added an `sr-only` `h1` "Attendance Check-In".
* Fixed remaining skips: Employee Directory card names h3→h2; Announcement card titles h3→h2; Admin Notifications list header h3→h2; Settings `ThemeSelector` "Appearance" h3→h2; Organization tab panels got an `sr-only` h2 `Organization configuration` so the tab h3s no longer skip; new `h1`s on every page that lacked one.
* Verify (sweep S1/S2): all 13 routes exactly one h1 and no level skips; axe `page-has-heading-one` + `heading-order` = **0 violations** on all 13.

### 2e. MANAGER "Filter by managed staff member" select had no focus ring
* Fix: `focus-visible:ring-4 focus-visible:ring-primary-light focus-visible:border-primary` on both audit filter selects.
* Verify (sweep `manager:select-focus`): select is reachable by Tab; computed box-shadow changes from `none` to `rgb(212, 228, 247) 0px 0px 0px 4px` and border darkens to `rgb(63, 95, 143)`.

### 2f. Login "Reset Cache" could be triggered near-accidentally
* Fix: Reset Cache is no longer a top-level utility link. The row now has Install / Updates / **Maintenance**; the Maintenance button is an `aria-expanded`/`aria-controls` disclosure that reveals a short explanation and the `Reset Cache…` button, which still asks for `appConfirm`. Install and Updates are unchanged.
* Verify: probe `login-maintenance-guard` — Reset Cache absent before expanding; disclosure toggles `aria-expanded=false→true`; panel and 24 px+ reset control appear. Screenshot `after-login-maintenance.png`.

### 2g. Remaining axe target-size nodes in edited files
* axe `target-size` (WCAG 2.5.8) on all 13 routes: **0 violations** after the 2b fixes. The pre-existing violations in the shell pass's out-of-scope list (View All, Don't show this again, Reports Select/Clear, per-step View Guide) are now gone.

## Verification artefacts

| File | Contents |
|---|---|
| `probe-modals.cjs` / `results-modals.json` / `probe-modals.log` | 24 modal/keyboard checks (24 PASS), 21 open-dialog axe scans (0 violations), measurements per modal (role, name, labelledby resolution, focus, tab trap, overflow, focus restore, mutating-request guard) |
| `probe-sweep.cjs` / `results-sweep.json` / `probe-sweep.log` | 13 route axe WCAG A/AA scans (0 violations), 13 target-size scans (0), 13 best-practice heading scans (0), hit-area measurements, dark banner + dark modal, MANAGER focus ring (22/22 PASS) |
| `before-modal-evidence.json` | audited build: role=null, aria-modal=null, 10/10 tab escapes, escapeClosed=false for 5 modal types |
| `screens/` | 41 after screenshots (each modal type light, dark banner/modal, maintenance disclosure, employee card focus/opened, manager select focus, representative routes) + `before-*.png` copied from the audit |

Tests: `npm run test:run` → **95/95 passed (9 files)**. `npx tsc --noEmit` → **0 errors**. `vite` dev server compiled the changed tree without HMR errors during the probe runs; probe runs recorded **0 console/page errors**.

## Files changed

New: `src/hooks/useDialogA11y.ts`.

Modified (src only; no server files touched):
`components/announcements/AnnouncementFormModal.tsx`, `components/announcements/AnnouncementCard.tsx`, `components/admin/AdminVerificationPanel.tsx`, `components/attendance/LocationDisplay.tsx`, `components/common/ConfirmHost.tsx`, `components/dashboard/AnnouncementWidget.tsx`, `components/leave/AdminAllLeaves.tsx`, `components/leave/AdminLeaveFlow.tsx`, `components/leave/AdminLeaveFormModal.tsx`, `components/leave/EmployeeLeaveFlow.tsx`, `components/leave/EmployeeLeaveModule.tsx`, `components/leave/HRLeaveModule.tsx`, `components/leave/LeaveGuidelines.tsx`, `components/leave/ManagerLeaveFlow.tsx`, `components/leave/ManagerialLeaveModule.tsx`, `components/notifications/AdminNotificationFormModal.tsx`, `components/onboarding/SetupChecklist.tsx`, `components/review/AdminReviewFormModal.tsx`, `components/review/HRReviewModule.tsx`, `components/settings/ThemeSelector.tsx`, `pages/AdminNotifications.tsx`, `pages/Announcements.tsx`, `pages/Attendance.tsx`, `pages/AttendanceLogs.tsx`, `pages/EmployeeDirectory.tsx`, `pages/Leave.tsx`, `pages/Login.tsx`, `pages/Organization.tsx`, `pages/PerformanceReview.tsx`, `pages/Reports.tsx`.

## Not fixed / notes

* No known remaining WCAG A/AA violations on the 13 authenticated routes or the 21 probed dialogs. The only deliberate visual deltas are small colour darkenings required to clear contrast inside modals (rose-500→rose-600 delete buttons, emerald-500→emerald-700 confirm/green accents, orange/amber-500→700 status labels, verification Verify button #28a745→#1e7e34) plus the 24 px hit-area padding.
* `AdminLeaveFlow`, `ManagerLeaveFlow`, `EmployeeLeaveFlow` are dead components (not imported anywhere) but were patched for completeness; they are not part of the routed UI.
* Search dialog and notification bell were fixed by the shell pass and left untouched; the mobile drawer/backdrop is not a dialog and was not in scope.
* `Career`-style overlays that are pure backdrops (MainLayout drawer scrim) were intentionally not given dialog semantics.
* Backdrop-click close behaviour is unchanged: overlays that closed on backdrop click (location help) still do; overlays that never did (form modals, confirmations) still do not — Escape and the labelled close/cancel controls are the keyboard paths.
