# Shell / global accessibility fixes — Grace Wood Industry HR (a11y-shell)

Date: 2026-12-06 · Workspace: /Users/benito/Desktop/FieldMark · Owner: a11y-shell-fixer
Scope: the 12 shell/global defects assigned to this track. Strict file ownership respected: only the
allowed shell files (+ new evidence/helper files under reports/fixes/a11y-shell/) were edited.

## Test environment (self-contained)

| Component | Command |
|---|---|
| DB (clone) | dropdb --if-exists fieldmark_fix_a11y; createdb fieldmark_fix_a11y; pg_dump --no-owner --no-privileges gracewood_hr \| psql -q fieldmark_fix_a11y; then GRANTs to gracewood |
| API | cd server && DATABASE_URL='postgres://gracewood:gracewood@localhost:5432/fieldmark_fix_a11y' PORT=8086 JWT_SECRET='fix-a11y-secret' DATA_DIR='/tmp/fm-fix-a11y' npm run dev |
| Web | VITE_API_URL=http://localhost:8086 npm run dev -- --port 3006 --strictPort |
| Probe | cd reports/fixes/a11y-shell && MODE=after NODE_PATH=/Users/benito/.local/lib/node_modules node probe.cjs   (env: E2E_BASE, E2E_API) |

The user instance (:3000/:8080, DB gracewood_hr) and the shared fieldmark_e2e / fieldmark_fix_* DBs were not touched.
axe-core 4.10.2 is loaded from https://cdn.jsdelivr.net/npm/axe-core@4.10.2/axe.min.js (cached at /tmp/axe.min.js).

## Result

**49/49 probe assertions pass on the fixed build; 0 axe violations on every scanned shell surface; 0 console/page errors;
vitest 95/95 pass; npx tsc --noEmit reports 0 errors.** 10 of 12 defects fully fixed, 2 partially
(one target-size item is outside the file-ownership list; the 375px header is fixed and 320px now wraps instead of clipping).

Before evidence: before-run-partial.log (D1–D4), before-run-rest.log (D5–D11), screens/before-*.png,
screens/before-rest-*.png. After evidence: results-after.json, final-run.log, screens/after-*.png.

| # | Defect (P) | Status | Key evidence |
|---|---|---|---|
| 1 | Login wordmark contrast (P2) | Fixed | 1.93:1 → **5.48:1** (axe login color-contrast 1 node → 0) |
| 2 | Toast accessibility (P2) | Fixed | live region added; warning 2.15:1 → **5.05:1**; duplicate toasts 2 → **1**; keyboard dismiss works |
| 3 | Notification bell semantics (P2) | Fixed | accessible name "4" → **"Notifications, 4 unread"**; dialog role+label; focus in / Escape / focus return |
| 4 | Search dialog focus (P2) | Fixed | Tab escaped to BODY → **trapped**; Escape with focus on body failed → **closes**; focus not restored → **restored to trigger** |
| 5 | Mobile drawer Escape / scroll lock (P3) | Fixed | overflow "" → "hidden"; Escape closes (aria-expanded true → false); nav landmarks labelled |
| 6 | 375px brand clipped to "Gra…" (P3) | Fixed | clientWidth/scrollWidth 55/186 → **98/98**; short brand "Grace Wood" <640px, full name via aria-label and ≥640px; 320px wraps to 2 lines (80/80) instead of clipping |
| 7 | h1/landmarks on owned pages (P3) | Fixed | one visible h1 per dashboard/attendance/organization route; nav labels "Main navigation"/"Primary"; Login main landmark; h1→h4 record-row skip removed (h2); dashboard h1→h3 skip removed via sr-only h2 |
| 8 | Static page titles (P3) | Fixed | every route had "Grace Wood Industry HR" → per-route titles (6 routes asserted + login title) |
| 9 | Mouse-only cards/rows/chips (P2) | Fixed | shortcuts are real buttons; record rows role=button tabindex=0 + Enter opens dialog; employee chips button[aria-pressed] + Space toggles |
| 10 | Target sizes ≥24×24 (P2) | Partially fixed | sidebar help 22×22 → **24×24**; page-header help 26×26; 3 out-of-scope controls listed below |
| 11 | EMPLOYEE Team Directory hidden route (P3) | Fixed | nav entry added for EMPLOYEE; click loads page, no 403 /api/employees |
| 12 | Help "?" focus visibility (P3) | Fixed | idle opacity 0 → focused opacity **1**; :focus-visible ring present |

## Per-defect detail

### D1 — Login "Industry" wordmark contrast (P2, WCAG 1.4.3)
* Root cause: src/pages/Login.tsx → BrandLogo rendered span.text-emerald-400 "Industry". Tailwind v4 emerald-400 computes
  to oklch(0.765 0.177 163.223) (#00d492, confirmed from computed style); on the white login card that is **1.93:1**
  (needs ≥3:1 for large text).
* Fix: src/pages/Login.tsx — fixed brand emerald text-[#047857] (emerald-700 equivalent). A literal value is deliberate:
  src/index.css only remaps emerald-600/700 in light mode and lifts them in dark mode, while the login surface is always
  light, so a token class would be lightened to #34d399 if a dark preference is persisted.
* Verification: probe L1a — computed rgb(4, 120, 87) on rgb(255,255,255) = **5.48:1 PASS**; axe login scan 0 violations.

### D2 — Toast accessibility (P2, WCAG 4.1.3 / 1.4.3 / 2.1.1)
* Root cause: src/context/ToastContext.tsx rendered bare divs into a non-live container; warning used bg-amber-500
  (2.15:1 with white); dismissal was onClick on a div (mouse only); every showToast appended a new entry, so retry loops
  stacked identical toasts.
* Fix (ToastContext.tsx):
  * container: role="status", aria-live="polite", aria-atomic="true", aria-relevant="additions";
  * each toast: message + labelled close button (aria-label="Dismiss notification: …", 26×26, focus-visible ring),
    auto-dismiss kept at 4 s;
  * warning style bg-amber-700 text-white (computed oklch(0.555 0.163 48.998) = 5.05:1);
  * dedupe: a synchronous toastsRef + timer map refresh the existing toast instead of appending an identical one
    (works for two calls in the same tick, before re-render); timers cleaned up on unmount.
* Verification: L2a live region present polite/atomic PASS; L2b two same-tick toasts render **1** (was 2);
  L2c focus close button + Enter removes toast PASS; L2d auto-dismiss PASS; L2e warning **5.05:1** (was 2.15) PASS;
  L2f warning inside live region PASS.

### D3 — Notification bell semantics (P2, WCAG 4.1.2 / 2.4.3)
* Root cause: src/components/notifications/NotificationBell.tsx — the bell button only had title="Notifications",
  but its text content is the unread badge, so the accessible name was the badge number (**"4"** measured); the dropdown was
  an unlabelled div with no focus management (focus stayed on the bell; Escape removed the panel and focus fell to BODY).
* Fix: bell gets aria-label="Notifications[, N unread]", aria-haspopup="dialog", aria-expanded, aria-controls;
  badge aria-hidden="true"; panel is role="dialog" + aria-label + tabIndex={-1} and receives focus on open;
  Escape closes and returns focus to the bell (requestAnimationFrame after unmount); panel headings h3→h2;
  preferences gear got an explicit aria-label.
* Verification: aria snapshot - button "Notifications, 4 unread"; L3a–L3e all PASS; axe on the open panel 0 violations.

### D4 — Search dialog focus (P2, WCAG 2.1.2 / 2.4.3)
* Root cause: src/components/search/SearchDialog.tsx — role="dialog" aria-modal="true" but the keydown handler lived on
  the inner panel only: Tab walked out into the page; Escape only worked while focus was inside; focus was never restored.
* Fix: dialogRef; Tab/Shift+Tab wrap-trap over visible focusables inside the panel; document-level Escape listener while
  open; previous document.activeElement stored on open and restored on close (fallback: the header search trigger);
  dialog semantics moved onto the real panel (backdrop is now a plain overlay); mobile close button got
  aria-label="Close search". Ctrl+K / arrow navigation / Enter selection unchanged.
* Verification: L4a 16 Tabs stay inside + Shift+Tab wraps PASS; L4b Escape after blurring focus closes PASS;
  L4c focus restored to trigger PASS; L4d Ctrl+K opens PASS; L4e close button named PASS; axe search-open 0 violations.

### D5 — Mobile drawer Escape + scroll lock (P3)
* Root cause: src/layouts/MainLayout.tsx had no Escape listener and never changed document.body.style.overflow for the drawer.
* Fix: effect while isMobileMenuOpen adds a document Escape listener and locks body scroll (previousOverflow restored on
  close); menu button also has aria-controls="mobile-navigation" (id on the slide-over wrapper).
* Verification: L5e body overflow hidden PASS; L5f Escape → aria-expanded="false" and overflow restored PASS.

### D6 — Mobile header brand clipped at 375px (P3)
* Root cause: at 375px the header's fixed right-hand controls (search/theme/bell/avatar) + the decorative 44px logo left
  only **55px** for the brand h2 (truncate), while the text needs **186px** — it rendered "Gra…".
* Fix (MainLayout.tsx): hide the decorative logo box below sm; show an intentional short brand "Grace Wood" below 640px and
  the full "Grace Wood Industry" from 640px up; keep the full company name as aria-label on the heading; tighten header
  gaps/padding and use 36px touch targets below sm; allow wrapping instead of truncating (320px shows two readable lines).
* Verification: at 375px applied-header clientWidth = scrollWidth = 98 (nothing clipped) and aria-label="Grace Wood Industry";
  probe L5a/L5b PASS; screenshots after-mobile-header.png, after-mobile-header-320.png.

### D7 — Headings and landmarks (P3)
* Root cause: missing main landmark on Login; unlabelled navs; AttendanceLogs used h4 for every record date (h1→h4 skip)
  and h3 modal headings; EmployeeDashboard cards were h3 directly after the page h1; dashboard stats use h3
  (DashboardStats component is outside this track's file list).
* Fix: Login content wrapped in main; Sidebar nav aria-label="Main navigation"; mobile bottom nav aria-label="Primary" +
  aria-current; AttendanceLogs record dates h4→**h2**, detail/absent modal h3→**h2**; EmployeeDashboard card labels
  h3→**h2**; each dashboard got an sr-only h2 "Dashboard summary" before DashboardStats so the stats h3 is no longer an
  h1→h3 skip; Login install-guide h3→h2.
* Verification: probe §L6 — one visible h1 on dashboard / attendance-audit / attendance-logs / organization; no heading skip
  on attendance-audit ([h2, h1, h2, h2 …], was [h2, h1, h4 …]); employee dashboard h2 labels present; admin/manager/employee
  dashboard heading sequences have no skip ([2,1,2,3,3,3,2,3,3,3] etc.).

### D8 — Static page titles (P3, WCAG 2.4.2)
* Root cause: hash-routed SPA; document.title was never updated after boot (index.html title only).
* Fix: src/App.tsx — PAGE_TITLES map + effect on [user, isLoading, currentPath]; authenticated routes =
  "<Page> — Grace Wood Industry HR"; unauthenticated = "Sign In — Grace Wood Industry HR"; unknown paths fall back to
  the original title, so login/logout restoration works. No router changes.
* Verification: probe titles for dashboard, attendance-audit, attendance-logs, organization, employees, profile all exact
  PASS; login title PASS. (Routing/deep-link behaviour unchanged — hash changes still handled by the existing applyRoute.)

### D9 — Mouse-only primary cards/rows/chips (P2, WCAG 2.1.1 / 4.1.2)
* Root causes: AdminDashboard "Global Directory" and ManagerDashboard "Team Directory" shortcut cards were div onClick;
  AttendanceLogs record rows were div onClick; Organization team-member chips were div onClick.
* Fix: dashboard shortcuts are real button type="button" (layout classes preserved, w-full text-left, focus-visible ring,
  nested h4 replaced with a styled span to avoid a heading in a button); AttendanceLogs rows are role="button"
  tabIndex={0} with an Enter/Space handler, aria-label and focus-visible ring; Organization chips are
  button type="button" aria-pressed={selected} with Space/Enter toggle and focus-visible ring (the surrounding
  label-wrapped checkbox row was left untouched as instructed).
* Verification: probe §L8 — all 5 PASS; Enter on an audit row opens the detail dialog; Space toggles a chip aria-pressed.

### D10 — WCAG 2.5.8 target sizes (P2)
* Root cause: sidebar help "?" buttons were size+8 = **22×22**; other owned controls were already ≥24 except out-of-scope ones.
* Fix: src/components/onboarding/HelpButton.tsx — width/height = max(size + 8, 24) (sidebar 14→24, page headers 18→26,
  inline 12→24), icon size unchanged; type="button", explicit aria-label.
* Verification: probe L7a sidebar help all 24×24 PASS; L7c page-header help 26×26 PASS; L7b no owned control <24 PASS.
* **Not fixed (outside the allowed file list):** src/components/onboarding/SetupChecklist.tsx per-step "View Guide" icon
  **22×22** and "Don't show this again" **15px**; src/components/dashboard/AnnouncementWidget.tsx "View All" **16px**.
  These render inside dashboard pages but are owned by other files; the probe allowlists exactly these three controls.
  "Row action icons 26px" already meet 2.5.8's 24px minimum (no action needed; 44px would be preferable on touch).

### D11 — EMPLOYEE hidden Team Directory route (P3)
* Root cause: src/components/Sidebar.tsx menu entry employees was ['ADMIN','HR','MANAGER'], while App.tsx does not gate the
  employees route — deep links rendered "My Teammates" for employees but there was no navigation entry (and no 403: the
  page already calls the employee-scoped endpoints).
* Fix: added 'EMPLOYEE' to the entry's roles (label stays "Team Directory"). Route gating unchanged.
* Verification: probe L9a/L9b — nav contains "Team Directory" for arjun@gw.demo, clicking it renders the page and produces
  **no** 403 /api/employees response (and no page errors).

### D12 — Help "?" focus visibility (P3, WCAG 2.4.7)
* Root cause: sidebar help buttons used opacity-0 group-hover:opacity-100 only — hover-only, invisible while keyboard-focused.
* Fix: src/components/onboarding/HelpButton.tsx — sidebar variant gains focus:opacity-100 focus-visible:opacity-100
  (hover behaviour kept); base focus-visible ring added.
* Verification: measured opacity 0 idle → opacity 1 focused; keyboard Tab confirms :focus-visible and a ring box-shadow;
  screenshot after-help-focus.png.

## Verification outputs

* reports/fixes/a11y-shell/results-after.json — 49/49 PASS, all measurements + axe node lists; final-run.log.
* Axe (axe-core 4.10.2, tags wcag2a/2aa/21a/21aa/22aa): login **0**, notification panel **0**, search dialog **0**,
  dashboard **0**, attendance-audit **0**, organization **0** violations (login was 1 color-contrast node before).
* Console: the probe records console errors / page errors / HTTP ≥400 per scenario — consoleErrors: [].
* npm run test:run: **9 files, 95 tests passed**. npx tsc --noEmit: **0 errors**.
* Screenshots (before/after): login, toast success/warning, notification panel, search dialog, mobile header/drawer
  (375 + 320), organization chips, help focus, employee team directory.

## Leftovers / honest limitations

1. The three controls in D10 remain below 24px because their files are outside this track's ownership list
   (SetupChecklist.tsx, AnnouncementWidget.tsx) — hand off to the engineer who owns dashboard widgets.
2. DashboardStats.tsx still emits h3; the skip is neutralised from the owned dashboard components with a visually hidden h2,
   but the cleaner fix is to lower those stats headings to h2 in that file.
3. The notification panel is a non-modal dialog: it does not trap Tab (only modals need trapping; explicitly out of scope for
   this pass). Escape and focus restoration are implemented.
4. Mobile brand is intentionally shortened to "Grace Wood" below 640px (full name remains the accessible name and is shown
   from sm up); at 320px it wraps to two lines rather than clipping. This is the documented trade-off for the 375px defect.
5. No dark-mode regressions were investigated beyond the login surface (always light; the fixed emerald is theme-independent).
6. The Playwright probe uses one shared dev server; concurrent edits by other engineers can trigger Vite HMR during a run.
   Runs were repeated and the final run was clean.
