# Client fixes — Grace Wood Industry HR

Scope: functional client-side defects in src/ (no accessibility work, no server edits, no feature gaps).
Verification stack: isolated clone DB fieldmark_fix_client + API :8085 + web :3005. All fixtures use the zzFIX- prefix.
Date: 2026-12-06.

## Result summary

| # | Defect | Status | Browser test |
|---|---|---|---|
| 1 | Announcement authoring shown to EMPLOYEE/MANAGER + swallowed 403 | FIXED | AN-01, AN-02 |
| 2 | Notifications "Delete All" not org-wide | FIXED | NOTIF-01 |
| 3 | Self-delete / self-offboard exposed on own Team Directory card | FIXED | SELF-01 |
| 4 | Past-dated leave accepted | FIXED | LEAVE-01 |
| 5 | Duplicate punch (409) misreported as offline-saved + queued | FIXED | ATT-01 |
| 6a | CSV Summary "Employee ID" used profile UUIDs | FIXED | REP-01 |
| 6b | From > To custom range silently accepted | FIXED | REP-02 |
| 6c | Department-filtered exports reused the full filename | FIXED | REP-03 |
| 7 | Own-record blank employee ID (buildUserFromProfile) | FIXED | AUD-01 |

Playwright suite: **10/10 PASS** (RESULTS.json). Vitest: 95/95 passed. tsc --noEmit: clean.

## Root cause → fix → files

### 1. Announcement authoring for every role; failed writes swallowed
Root cause: Announcements page gated authoring on useSubscription().canPerformAction('write'), a stub that
always returns true (SubscriptionContext). The page even computed isAdminHR but used it only to choose which
list to display. POST/PATCH/DELETE /api/announcements are ADMIN/HR-only server-side, so an EMPLOYEE/MANAGER
could open the modal, submit, get a 403, and the modal's catch only console.error'd it — no message, modal open.
Fix: canWrite = user.role === 'ADMIN' || user.role === 'HR' (matches server). AnnouncementFormModal keeps the
existing required title/content validation but now shows an inline role=alert error and keeps the modal open;
Announcements page catches create/update/delete failures, shows an error toast (403 mapped to a permission
message) and rethrows so the inline error appears. Successful ADMIN authoring/deleting still works.
Files: src/pages/Announcements.tsx, src/components/announcements/AnnouncementFormModal.tsx
Verified (AN-01/AN-02): EMPLOYEE and MANAGER see no New/Edit/Delete controls; HR still sees New; ADMIN creates
and deletes an announcement; a forced 403 (Playwright route) shows inline text AND toast
"You do not have permission to manage announcements — only ADMIN or HR can do that." while the modal stays open.

### 2. Notifications "Delete All" only deleted the caller's rows
Root cause: notificationService.deleteAllNotifications called DELETE /api/notifications. Server deletes the
whole organization only with ?all=1 for ADMIN/HR; without the flag it deletes where user_id = caller. The
confirm dialog's copy ("permanently remove all notifications ... for the entire organization") and the
server capability agree on org-wide intent, so the client call was the bug (not the copy).
Fix: DELETE /api/notifications?all=1 (documented in the service comment). The admin console route is already
ADMIN/HR-gated.
Files: src/services/notification.service.ts
Verified (NOTIF-01): seeded notifications for other users (10 rows not owned by admin); after UI Delete All
confirm + toast "Successfully deleted ...", GET /api/notifications?all=1 returned 0 rows and the EMPLOYEE's own
notification list/unread count was 0.

### 3. Self-delete / self-offboard on the signed-in admin's own card
Root cause: EmployeeDirectory rendered Offboard/Delete for every card whenever isAdmin, with no check against
user.id. Server-side self-delete is owned by the concurrent server fix; the UI still exposed the actions.
Fix: for the current user's card both controls render disabled with aria-disabled and a title explaining why
("You cannot delete/offboard your own account. Ask another administrator."). Both handlers also hard-guard
isOwnCard() and show an error toast if invoked. Other employees' Delete/Offboard remain enabled.
Files: src/pages/EmployeeDirectory.tsx
Verified (SELF-01): own card has exactly one Delete and one Offboard button, both disabled, no enabled
self-delete control, titles explain the restriction; Arjun Patel's Delete button is still enabled.

### 4. Past-dated leave request accepted
Root cause: EmployeeLeaveModule only validated calculatedDays > 0 and balance; the start/end date inputs had no
min and nothing compared the start date with today (Asia/Kolkata). The server fix is separate; the client had no
guard at all.
Fix: today = todayYMD() (existing utils/date org-timezone helper), native min={today} on Start Date (and
min={start || today} on End Date), live inline warning when start < today, and explicit submit-time validation
for start < today and end < start that sets an inline error + error toast and returns before any POST. The
existing net-days/balance validation is untouched.
Files: src/components/leave/EmployeeLeaveModule.tsx
Verified (LEAVE-01): Start Date min is today; submitting 2026-12-03 shows
"Start date cannot be in the past. Please choose today or a future date.", issues 0 POST /api/leaves, and keeps
the modal open. Regression: a future working-day request still returns 2xx, shows the success toast and lands
in the DB (then cancelled by the test).

### 5. Duplicate punch (HTTP 409) shown as "saved offline" and queued
Root cause: attendanceService.saveAttendance's catch enqueued the punch into checkInSyncQueue on ANY failure
and then tagged the error queued=true; the classifier (classifySyncError) was computed but not used to decide
whether the failure was retryable. useAttendance then displayed the queued-success toast. A deterministic 409
"Duplicate punch — already recorded" was therefore reported as a success, retried and dead-lettered.
Fix: only queue when there is no HTTP status (real network failure) or status >= 500 (server outage). For 4xx
the original ApiError is rethrown untouched and nothing is enqueued. useAttendance now shows err.message as an
error toast for 4xx (e.g. the server's duplicate message) instead of the generic "try again" text; the queued
offline/5xx path is unchanged.
Files: src/services/attendance.service.ts, src/hooks/attendance/useAttendance.ts
Verified (ATT-01): two tabs opened before any punch; a same-minute second check-in hits the real 409. Tab 2 shows
the red toast "Duplicate punch — already recorded", localStorage openhr_checkin_sync_queue has 0 entries, the
server has exactly one attendance row and one open session. (No server code was changed.)

### 6. Reports
6a. Summary CSV employee IDs were profile UUIDs.
Root cause: calculateEmployeeSummaries set employeeId: emp.id (profile UUID). The detail export already mapped
via employees[].employeeId (GW-####).
Fix: employeeId: emp.employeeId || emp.id in the shared summary calculation.
Files: src/utils/attendanceUtils.ts
Verified (REP-01): CSV Summary header unchanged, 8 rows, every "Employee ID" value matches /^GW-\d+$/ and
includes GW-3678 and GW-2002.

6b. Inverted custom range accepted silently.
Root cause: no start/end comparison; the report simply produced zero rows while exports stayed enabled.
Fix: hasInvalidRange = startDate > endDate. When invalid: inline role=alert "Invalid date range — the 'From'
date must be on or before the 'To' date.", all four export buttons disabled, the preview shows an invalid-range
alert and hides its stats, and the download handlers re-check the range as a last resort.
Files: src/pages/Reports.tsx
Verified (REP-02): validation text visible, preview flagged invalid, CSV Summary / PDF Summary / CSV Export /
PDF Export all disabled.

6c. Department-filtered exports had the same filename as full exports.
Root cause: hard-coded filenames ignored selectedDepts.
Fix: getReportFilename(base, ext) mirrors the Team Directory convention — full export keeps the old exact name;
a single filtered department inserts its name; multiple insert "N_Departments". Applied to summary CSV/PDF and
detail CSV/PDF (full names preserved: Grace Wood Industry_Employee_Summary_<from>_to_<to>.csv and
Grace Wood Industry_<REPORT>_Export.csv).
Files: src/pages/Reports.tsx
Verified (REP-03): full summary = ..._Employee_Summary_2026-11-01_to_2026-11-30.csv;
Design-filtered summary = Grace Wood Industry_Design_Employee_Summary_2026-11-01_to_2026-11-30.csv;
Design-filtered detail = Grace Wood Industry_Design_ATTENDANCE_Export.csv.

### 7. Blank employee ID on the signed-in admin's own audit record
Root cause: buildUserFromProfile read profile.employee_id, but /api/auth/login and /api/auth/me return the
camelCase employeeId. user.employeeId was always empty, and the audit modal renders "ID: " for the current
user's own record.
Fix: employeeId: profile.employeeId || profile.employee_id || '' (both shapes supported).
Files: src/services/api.ts
Verified (AUD-01): ADMIN -> Attendance Audit -> filter own employee -> open record shows "ID: GW-3678"
(record also shows the GW-3678 code on the card).

## Verification commands / artifacts

Stack (must be running first; see below):
  NODE_PATH=/Users/benito/.local/lib/node_modules E2E_BASE=http://localhost:3005 E2E_API=http://127.0.0.1:8085 node reports/fixes/client/verify.cjs

Files:
- reports/fixes/client/verify.cjs — Playwright suite (10 end-to-end tests, one per defect + HR/positive checks).
- reports/fixes/client/lib.cjs — harness (login/camera/geo/download/toast/API helpers, suite runner).
- reports/fixes/client/vite.test.config.ts — verification-only Vite config. The default dev config watches the
  whole repo and full-reloads the page on ANY file change; this suite writes artifacts and other engineers write
  reports concurrently, which would wipe React state mid-test. This config keeps the watcher on app sources.
  Runtime artifacts are written to /tmp/fm-fix-client-artifacts and copied into this folder after the browser closes.
- reports/fixes/client/RESULTS.json — machine-readable pass/fail (10/10 pass).
- reports/fixes/client/screens/ — 15 screenshots.
- reports/fixes/client/downloads/ — the real CSV exports inspected by REP-01/REP-03.
- reports/fixes/client/evidence/ — JSON evidence (toast text, queue contents, filenames, counts, modal tail).

Unit/type checks:
  npm run test:run   -> 9 files / 95 tests passed
  npx tsc --noEmit   -> clean
