# Server fixes — HR app (Grace Wood Industry) — root causes, changes, verification

Scope: **server/** only (plus this report/harness under reports/fixes/server/). Client-owned
code was not touched. No database or running user instance (ports 3000/8080, DB
`gracewood_hr`) was modified.

Isolated verification stacks used:
- DB `fieldmark_fix_server` (clone of `gracewood_hr`), data dir `/tmp/fm-fix-server`,
  API on `http://localhost:8084` (`DATABASE_URL=...fieldmark_fix_server PORT=8084
  JWT_SECRET=fix-test-secret DATA_DIR=/tmp/fm-fix-server npm run dev`) — first round.
- Shared browser-E2E stack: API `http://127.0.0.1:8081`, DB `fieldmark_e2e`,
  `DATA_DIR=/tmp/fieldmark-e2e-data` — regression re-verification (read-only for `src/`).
- Organization timezone in both: `Asia/Kolkata`

## Result summary

- **15 of 15 in-scope defects fixed** (defect #16 is client-side and explicitly out of scope; the
  server response shape it depends on was verified correct).
- `cd server && npx tsc -p tsconfig.json --noEmit` → **clean (exit 0)**.
- `node reports/fixes/server/verify.mjs` → **143/143 checks passed, 0 failed**
  (`reports/fixes/server/after-evidence.json`).
- Post-review contract regression (reported by the lead) fixed and guarded — see
  **"Post-review regression & client-contract audit"** below. Re-verified against the shared
  browser-E2E stack (`API=http://127.0.0.1:8081 DB=fieldmark_e2e
  DATA_DIR=/tmp/fieldmark-e2e-data`): **143/143 passed**.
- Pre-fix evidence captured with `node reports/fixes/server/before-probe.mjs`
  (`reports/fixes/server/before-evidence.json`, 27 observations).

## Files changed

| File | Purpose |
|---|---|
| `server/src/util.ts` | `conflict()`, `textField()` length/required validation, `parseIntegerQuery()`, jsonb helpers (`jsonbParam`, `jsonbField`) |
| `server/src/audit.ts` (new) | Central `writeAudit()` + bounded `auditSnapshot()` (moved out of employees routes) |
| `server/src/auth.ts` | JWT algorithm pinned to HS256 on sign **and** verify (access/refresh/file tokens) |
| `server/src/index.ts` | Central error handler maps PG 23502/23503/23505; SPA catch-all no longer swallows bare `/api` |
| `server/src/routes/employees.routes.ts` | Self-delete/self-deactivate/last-admin guards, salary read scoping, password length, text caps |
| `server/src/routes/attendance.routes.ts` | Open-session guard, audit rows for PATCH/DELETE, date/remarks validation |
| `server/src/routes/leaves.routes.ts` | Past-date/type/date/fractional-day validation, 403 authorization, approver_remarks persistence |
| `server/src/routes/notifications.routes.ts` | jsonb serialization/validation, field caps, delete-all semantics |
| `server/src/routes/uploads.routes.ts` | multer file-filter errors are typed `HttpError(400)` |
| `server/src/routes/resources.routes.ts` | Generic-resource validation framework, per-resource rules, announcement read scope, review stage machine, audit limit/offset |
| `server/src/db/init.sql` | Idempotent partial unique index backstop for open attendance sessions |

---

## Post-review regression & client-contract audit (reopened defect)

### Symptom (reported by the lead)
`POST /api/shifts` (and `PATCH /api/shifts/:id`) rejected the payload the **real client** sends:
HTTP 400 `working_days contains an invalid day: Monday`, so creating/editing a shift from the
Organization page failed with "Operation failed.".

### Root cause
The new shifts validator assumed the seed/legacy abbreviation format (`['MON','TUE',…]`). The
actual client contract is **full English day names**: `src/services/shift.service.ts` builds
`working_days: ['Monday','Tuesday','Wednesday','Thursday','Sunday']`, and
`src/pages/Organization.tsx` toggles/stores full names (`OrgShifts.tsx` also compares stored
values against full names). Both formats exist in real deployments (seed default shift uses
abbreviations, UI-created shifts use full names), so the validator was too strict.

### Fix
`server/src/routes/resources.routes.ts`
- `DAY_TOKENS` accepts **both** full names and 3-letter abbreviations, case-insensitively
  (`Monday`/`MON`/`monday` all valid).
- The payload is **preserved as sent** (no silent normalisation), so existing abbreviation rows and
  UI-created full-name rows both round-trip.
- Empty `working_days` arrays are allowed again (the UI lets an admin uncheck every day; this was
  the old behaviour).
- Times keep accepting both `HH:MM` (form) and `HH:MM:SS` (mapped DB value) — verified.

### Systematic re-check against real client payloads (same bug class)
Every validator/enum/required-field added in the first round was compared against the actual payload
builders in `src/services/*` and their page callers (`shift.service.ts`, `organization.service.ts`
teams, `announcement.service.ts`, `review.service.ts`, `leave.service.ts`, `attendance.service.ts`,
`notification.service.ts`, `employee.service.ts`, `Organization.tsx`, `Organization/
OrgSystem.tsx`, `AttendanceLogs.tsx`, `EmployeeDirectory.tsx`, `HRReviewModule.tsx`,
`AdminReviewFormModal.tsx`, `AnnouncementFormModal.tsx`), then replayed the exact payload shapes
against the live API.

One further contract mismatch was found and fixed:
- **Teams with no lead**: `organization.service.ts` sends `leader_id: ""` when no team lead is
  selected (form default) and when clearing a lead. A nullable uuid FK received the empty string and
  PostgreSQL rejected it (22P02 → HTTP 400). `validateResourceBody()` now normalises `''`/`null`
  FK values to `NULL` before validation/insert (also covers reviews' `cycle_id` and any other
  nullable configured FK).
- Reviewed and confirmed compatible (no change needed): announcements (uppercase `target_roles`,
  `NORMAL/URGENT` priority, date-only `expires_at`, author id), review cycles (blank
  `review_start_date`/`review_end_date`, `active_competencies` extra key, `UPCOMING/OPEN/
  CLOSED/ARCHIVED` status, `MID_YEAR`/`YEAR_END` type, boolean `is_active`), reviews (DRAFT +
  ratings/summary JSON, `line_manager_id: ""`, admin status enum, HR finalize), leaves (type ids
  from settings, integer/0.5-day `total_days`, empty reason, admin edit payload with
  `approver_remarks`), attendance (YYYY-MM-DD date + ISO timestamps + 0 coordinates), notifications
  (object metadata, nullable refs), settings (JSON value), employees (camelCase fields, blank
  uuid/date inputs normalised to NULL, password min 8 already enforced by the UI).

### Verification
- New permanent regression section `C1–C9` in `reports/fixes/server/verify.mjs` replays the exact
  client payloads for shifts/teams/announcements/review-cycles/reviews/leaves/attendance/
  notifications/employees.
- Shared E2E stack (`API=http://127.0.0.1:8081 DB=fieldmark_e2e
  DATA_DIR=/tmp/fieldmark-e2e-data`): **143/143 checks passed, 0 failed**.
  Key results: `C1a` POST shift with full day names → 201 with `working_days` preserved;
  `C1b` PATCH with DB `HH:MM:SS` + full names → 200; `C1c` PATCH abbreviations → 200,
  values preserved; `C1d` empty days → 200; `C2a/C2b` team `leader_id: ""` → 201/200 with
  `leader_id = null`.
- `cd server && npx tsc -p tsconfig.json --noEmit` → clean (exit 0).
- Harness is safe on the shared DB: the destructive notification org-purge checks snapshot
  `notifications` to `zzfix_notifications_backup` and restore the rows immediately afterwards;
  seeded ADMIN status is restored in `finally`; all zzFIX fixtures/constraints/tables are removed.

---

## 1. Self-delete lockout (P2) — FIXED

**Root cause.** `DELETE /api/employees/:id` performed the cascade delete with no identity or
last-admin check. An ADMIN could DELETE their own profile (HTTP 200), after which their token was
dead (`/api/auth/me` → 401). `PATCH /api/employees/:id` and `POST .../offboard` could likewise
demote/deactivate the last administrator.

**Fix.** `server/src/routes/employees.routes.ts`
- `DELETE /:id`: 409 `You cannot delete your own account`; 409 `Cannot delete the last administrator account` when `activeAdminCountExcluding(id) === 0`.
- `PATCH /:id`: loads the target first; 409 for last-admin demotion/deactivation (`Cannot remove the last administrator — promote another ADMIN first`) and for self-deactivation.
- `POST /:id/offboard`: 409 for self-offboard / last-admin offboard; all three verify|offboard|reactivate statements are now org-scoped.
- Helpers: `activeAdminCountExcluding()`; role-aware `toClient()`.

**Verification (verify.mjs D1a–D1g).** Before: self-delete 200, token then 401. After: self-delete
409 + session still 200; last-admin demote/deactivate/offboard/HR-delete-last-admin all 409;
deleting a *different* employee still 200 (regression).
**Caveat.** The DELETE last-admin branch is defence-in-depth (an admin actor always remains admin);
it is reachable and tested through an HR actor deleting the only active ADMIN.

## 2. Generic resource writes returning 500 (P2) — FIXED

**Root cause.** Two independent gaps: (a) `makeResourceRouter` had no per-resource field/FK
validation — it inserted whatever body it got, so a missing NOT NULL column / bad FK surfaced as a
PostgreSQL error; (b) the centralized error handler had no mapping for `23502`/ `23503`, so those
errors fell through to the 500 branch (leaking raw DB text in dev).

**Fix.**
- `server/src/routes/resources.routes.ts`: `ResourceDef` gained `requiredFields` (now for shifts
  name/start_time/end_time, teams name, announcements title+content), `fkFields`, and
  `validateBody`; `validateResourceBody()` + `assertForeignKey()` validate types, lengths, UUIDs,
  FK existence, enum values and blanks before SQL for BOTH POST and PATCH. Required strings are
  trimmed (whitespace-only rejected).
- `server/src/index.ts` error handler: `23502` → 400 `A required field is missing`,
  `23503` → 400 `A referenced record does not exist`, `23505` → 409 (was 400) with stable
  non-leaking messages.

**Verification (D2a–D2m).** Before: shifts/teams/announcements empty or bad-FK bodies all 500 with raw
`null value in column … violates not-null constraint` / `violates foreign key constraint`. After:
all 400 with clean messages (no `violates`/`constraint` text); temporary unique constraint test
proves 23505 → **409**; valid shift/team/announcement creates still 201; PATCH with bad FK → 400.
**Caveat.** 23503 is mapped to 400 (not 404) because a bad reference is a bad request body; 23505 is
now 409 (semantic change from the old 400 mapping — no existing flow relied on 400 for a DB
unique violation; duplicate email/employee-id are still pre-validated as 400).

## 3. Employee can self-approve reviews (P2) — FIXED

**Root cause.** `reviewsRouter.patchScope` allowed self-review rows in `DRAFT` to write a
`status` field with no transition authorization, so the subject could PATCH
`{"status":"APPROVED"}`/ `{"status":"COMPLETED"}` and persist it.

**Fix.** `server/src/routes/resources.routes.ts` reviews `validateBody` (runs for every caller,
including privileged ones): non-privileged callers are held to the stage machine —
EMPLOYEE self: `DRAFT -> SELF_REVIEW_SUBMITTED` only; MANAGER: `SELF_REVIEW_SUBMITTED ->
MANAGER_REVIEWED` for a direct report only; anything else **403**. ADMIN/HR may finalize
(`COMPLETED`) and are restricted to the valid status enum. The authorization check runs before
enum validation, so an employee sending `APPROVED` gets 403, not 400.

**Verification (D3a–D3h).** Before: employee PATCH status APPROVED → 200 (persisted). After:
APPROVED/COMPLETED/MANAGER_REVIEWED attempts → 403 and DB row stayed `DRAFT`; employee can still
submit self-assessment (200); manager stage (200); HR finalize to COMPLETED (200).

## 4. Announcement targeting / expiry / empty title (P2/P3) — FIXED

**Root cause.** The announcements resource had no read scoping (`readScope`) and no required/text
validation — GET returned every announcement to every role (including expired and
other-role-targeted rows), and POST accepted `{"title":""}` (201).

**Fix.** `server/src/routes/resources.routes.ts`: announcements `readScope` — ADMIN/HR `true`;
everyone else `(no target_roles OR target_roles contains caller role) AND (expires_at is null OR
expires_at > now())`. POST/PATCH require non-empty trimmed title (≤200) and content (≤5000),
validate priority/target_roles/expires_at. Also fixed the router's LIST path: a `readScope` used to
**replace** `organization_id = $1`; it is now appended (ADMIN `true` no longer returns other
organizations' rows).

**Verification (D4a–D4k).** Before: employee saw manager-targeted and expired announcements;
empty title 201. After: employee/manager visibility matches target+expiry exactly; ADMIN/HR keep
full access; empty/whitespace/missing/oversized title+content all 400.

## 5. Manager salary leak (P2) — FIXED

**Root cause.** `toClient()` in `employees.routes.ts` always included `salary`; the GET route
returns manager/team-lead-scoped rows, leaking compensation.

**Fix.** `toClient(r, { includeSalary })` — salary key only emitted for ADMIN/HR
(`SALARY_ROLES`). Managerial roles get the directory row without the field.

**Verification (D5a–D5e).** Fixture report with salary 54321: before, MANAGER list had `salary`
on every row; after, no manager row contains the key (incl. the 54321 report), while HR/ADMIN
still receive it.

## 6. Notifications jsonb bug + delete-all semantics (P2) — FIXED

**Root cause.** `POST /api/notifications` passed `items`/`metadata` straight to node-postgres. A JS
array becomes a PostgreSQL array literal, so the jsonb column rejected it with 22P02 (mapped to a
confusing 400 `Invalid identifier or date format`). The admin UI's delete-all copy promises an
org-wide purge, but the SPA service calls `DELETE /api/notifications` with **no** query parameter,
while the route only purged org-wide for `?all=1`.

**Fix.** `server/src/routes/notifications.routes.ts`: `jsonbField()` validates + JSON-encodes
`items` (array) and `metadata` (object) for POST and /bulk (JSON-string input accepted); invalid
types are a clean 400. Scalars capped (title 200, message 4000, type 50, refs/url). DELETE: ADMIN/HR
without `?mine=1` (or with `?all=1`) purges org-wide and returns `{scope:"organization"}`;
`?mine=1` keeps own-only; non-privileged callers can only ever delete their own rows (?all=1 ignored,
backward compatible).
**Caveat (coordination).** This makes the admin UI's promised behavior work server-side even before
the client engineer adds `?all=1` to the service call. If the client later sends `?all=1`, it keeps
working; `?mine=1` is the explicit opt-out.

**Verification (D6a–D6k).** Before: array items → 400 22P02-mapped. After: array items/metadata
round-trip as JSON (single + bulk), invalid items/metadata 400; admin ?mine=1 deletes only own,
employee delete only own, admin ?all=1 and parameterless DELETE both purge org-wide (0 remaining).

## 7. Audit limit bug (P2) — FIXED

**Root cause.** `parseInt('-1') || 200` is truthy, so `limit=-1` reached PostgreSQL as
`LIMIT -1` → 500 `LIMIT must not be negative`. `offset` was unsupported.

**Fix.** `server/src/routes/resources.routes.ts` audit route uses `parseIntegerQuery()`: missing
limit → 200 default, malformed/negative → 400, values above 1000 clamped; offset defaults 0,
negative/malformed 400. Other numeric params were audited: notifications limit already clamps,
attendance `maxRows` already clamps.

**Verification (D7a–D7h).** limit=-1/abc/0, offset=-1, limit=5&offset=-2 → 400; valid
limit=5&offset=1 → 200 with metadata; limit=99999 → 200 clamped to 1000; EMPLOYEE 403.

## 8. Upload validation 500 (P2) — FIXED

**Root cause.** multer's `fileFilter` rejected wrong MIME types with a plain `Error`. The central
handler only recognized image messages matching `/Only .*images are allowed/`; the MIME message
"Only image uploads are allowed" does not match, so it fell to the 500 branch (raw text in dev).

**Fix.** `server/src/routes/uploads.routes.ts` uses typed `HttpError(400)` for extension/MIME
rejections (and unknown upload kind); the existing `MulterError` branch keeps oversize as 413.
Magic-byte validation already deleted rejected files and returns 400.

**Verification (D8a–D8e).** Before: text/plain named `evil.png` → 500. After: wrong MIME → 400,
wrong magic bytes → 400, wrong extension → 400 (all clean JSON), valid PNG still 200, 11 MB upload
→ 413 clean JSON.
**Caveat.** Oversized uploads intentionally remain **413** (Payload Too Large, clean JSON) rather than
400 — semantically correct and non-leaking.

## 9. Wrong role 400 vs 403 + bare /api HTML 200 (P3) — FIXED

**Root cause.** (a) `PATCH /api/leaves/:id` used `badRequest` for authorization failures;
(b) the SPA catch-all tested `req.path.startsWith('/api/')` only, so bare `GET /api` (no trailing
slash) was served `index.html` with HTTP 200 while real clients expected JSON.

**Fix.** `server/src/routes/leaves.routes.ts`: non-HR/non-manager deciding for others → 403; manager
deciding a non-report request → 403; non-ADMIN/HR leave-detail edits → 403; own-decision restrictions
→ 403. Invalid *state* transitions by an authorized actor remain 400. `server/src/index.ts` SPA
fallthrough now also excludes `PATH === '/api'`.

**Verification (D9b–D9h, D9i–D9k).** EMPLOYEE approving another leave 403 (was 400); MANAGER
non-report 403; employee field edit 403; HR approval 200; employee self-cancel 200; manager
approve-and-forward 200; `GET /api` → 404 JSON; unknown /api → 404 JSON; wrong method still 405+Allow.

## 10. JWT algorithm not pinned (P3) — FIXED

**Root cause.** `jwt.verify(token, secret)` accepts any HMAC algorithm family member, so an HS512
token signed with the same secret was accepted.

**Fix.** `server/src/auth.ts`: exported `JWT_ALGORITHM = 'HS256'`; `verifyToken` and
`verifyFileToken` pass `{ algorithms: ['HS256'] }`; all signers emit explicit `algorithm: 'HS256'`.
All verify call sites (`requireAuth`, /auth/refresh, /auth/logout, selfie download bearer check)
go through these helpers — grep confirms no bare `jwt.verify` remains.

**Verification (D10a–D10c).** Before: HS512-forged token → 200 on /auth/me. After: HS512 and
`alg:none` tokens → 401; normal HS256 login/token still 200.

## 11. Validation consistency (P3) — FIXED

**Root cause.** Create-employee only checked password presence (1-char accepted) while
change/reset required ≥8; leave type/date/fractional-day values were unvalidated; many key text
fields had no upper bound.

**Fix.**
- `employees.routes.ts`: create enforces ≥8 (≤200) chars like change/reset; name ≤120,
  email ≤254, employeeId/designation/department/mobile/emergencyContact/location caps; PATCH shares caps.
- `leaves.routes.ts`: `leaveDate()` validates real `YYYY-MM-DD` dates; type must be one of the
  organization's configured `leave_types` (settings-driven, seed fallback); `total_days` positive
  ≤366 in **0.5-day increments**; reason/remarks ≤1000.
- `notifications.routes.ts`/`resources.routes.ts`: title/message/announcement/team/shift/review caps.
**Verification (D11a–D11j).** 1-char password 400 and no row created; 8-char 201; oversized name
400; invalid leave type 400; impossible date 400; total_days 1.3 → 400; oversized notification
title/leave reason/announcement title all 400.

## 12. Past-dated leave accepted (P2) — FIXED

**Root cause.** `POST /api/leaves` only compared end vs start; no lower bound.

**Fix.** `leaves.routes.ts`: start_date earlier than **today in the organization timezone**
(`orgTodayKey(orgId)` → Asia/Kolkata for this org; UTC fallback) → 400
`start_date cannot be in the past — the earliest allowed date is <today>`. Applies to
ADMIN/HR on-behalf creation too (they were the ones able to file historical rows through this API).

**Verification (D12a–D12c).** start yesterday 400 with clear message; start today 201; admin
past-dated create 400.

## 13. Admin remarks dropped on leave create (P3) — FIXED

**Root cause.** `POST /api/leaves` never wrote `approver_remarks`/`manager_remarks`, although the
admin Create-Leave modal sends `approver_remarks` and the UI reads it back.

**Fix.** `leaves.routes.ts` POST: validates and inserts `manager_remarks` + `approver_remarks`
(length-capped) alongside the existing decided_* stamping; validation of the admin-supplied status is
now enum-checked. GET already selects both columns.

**Verification (D13a–D13c).** Before: POST response/DB `approver_remarks = null`. After: 201 response,
`GET /api/leaves` and the DB row all show the submitted remark.

## 14. Attendance corrections/deletes not audited (P2) — FIXED

**Root cause.** `PATCH/DELETE /api/attendance/:id` wrote no `audit_logs` row, unlike profiles.

**Fix.** `server/src/routes/attendance.routes.ts` now snapshots the old row, performs the mutation and
calls `writeAudit(user, 'attendance', id, 'UPDATE'|'DELETE', old, new)`. New shared
`server/src/audit.ts` provides `writeAudit()` (same convention as profiles) and
`auditSnapshot()` (drops created/updated, truncates remarks to 1000 / selfie to 300 chars so payloads
stay bounded). Employee check-out updates are audited too (same route).

**Verification (D14a–D14e).** Before: 0 audit rows after PATCH and DELETE. After: exactly one
`UPDATE` row with old+new data (new remarks captured), one `DELETE` row, actor_id = admin.

## 15. Duplicate open attendance sessions (P2) — FIXED

**Root cause.** The replay guard only matched the exact same check-in timestamp, backed by the
`uq_attendance_unique_punch (org, profile, date, check_in)` index. A stale tab checking in a different
minute created a second row with `check_out IS NULL` (two concurrent open sessions).

**Fix.**
- `attendance.routes.ts` POST: when creating a check-in (`check_in` provided, no `check_out`) and an
  open **check-in session** already exists for the same subject+date → **409**
  `An attendance session is already open for this day — check out before checking in again`.
  Manual `ABSENT`/`LEAVE` rows (no `check_in`) are not sessions and never block a check-in.
- `server/src/db/init.sql`: DB backstop `uq_attendance_open_session` — partial unique index on
  `(organization_id, profile_id, date) WHERE check_in IS NOT NULL AND check_out IS NULL`. The
  migration is idempotent: a first-round index built with the broader `check_out IS NULL` predicate
  is detected via `pg_indexes.indexdef`, dropped and recreated; creation is wrapped to catch
  `unique_violation`, so a database with legacy duplicate open sessions still boots (index skipped,
  API guard active) instead of failing `initSchema`, and the index appears once duplicates are
  closed.
- Check-out/finish behavior unchanged; a new check-in after check-out is still allowed.

**Verification (D15a–D15j).** Before: second punch with a different minute → 201, 2 open rows.
After: 409, exactly 1 open row; PATCH check-out 200; fresh check-in after check-out 201; index
present with the narrowed predicate; a direct SQL duplicate insert is rejected. Regression checks
D15h–D15j prove a manual ABSENT row can still be created and does **not** block the employee's
later check-in (201), while a second check-in is still rejected (409). Schema idempotency manually
tested: 2 duplicate open rows + dropped index + restart → boot OK, index skipped; remove duplicates
+ restart → index created; the predicate migration was verified on the shared E2E DB.

## 16. Own-record blank employee ID (P3) — SKIPPED (client-owned), server shape verified

Root cause is the client `buildUserFromProfile` mapping (`profile.employee_id` vs `employeeId`).
The server is correct: `POST /auth/login`, `GET /auth/me` return `user.employeeId` (e.g.
`GW-2002` for arjun@gw.demo) at the top level of the client `User` shape. No server change; left to
the client engineer per instructions.

---

## How to reproduce the verification

```bash
# 1. isolated stack (from repo root)
dropdb --if-exists fieldmark_fix_server && createdb fieldmark_fix_server
pg_dump --no-owner --no-privileges gracewood_hr | psql -q fieldmark_fix_server
psql -q fieldmark_fix_server -c "GRANT USAGE ON SCHEMA public TO gracewood; GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO gracewood; GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO gracewood;"
rm -rf /tmp/fm-fix-server && cp -R server/data /tmp/fm-fix-server
(cd server && DATABASE_URL='postgres://gracewood:gracewood@localhost:5432/fieldmark_fix_server' PORT=8084 JWT_SECRET='fix-test-secret' DATA_DIR='/tmp/fm-fix-server' npm run dev) &
# 2. typecheck + harness
(cd server && npx tsc -p tsconfig.json --noEmit)
node reports/fixes/server/verify.mjs           # 143/143 passed
# shared browser-E2E stack:
API=http://127.0.0.1:8081 DB=fieldmark_e2e DATA_DIR=/tmp/fieldmark-e2e-data node reports/fixes/server/verify.mjs
# (optional) pre-fix evidence on unmodified code
node reports/fixes/server/before-probe.mjs     # writes before-evidence.json
```

## Residual caveats

- Defect 6's org-wide purge checks are destructive by nature; the harness snapshots
  `notifications` into `zzfix_notifications_backup` before them and restores the rows afterwards,
  so it is safe to run against a shared database (the disposable clone simply ends with the snapshot
  restored as well). Seeded ADMIN status and every zzFIX fixture are restored/removed in cleanup.
- Shifts `working_days` accepts both full day names and abbreviations and preserves whichever
  format the caller sent; legacy abbreviation rows and UI-created full-name rows can coexist.
- Review status enum is `DRAFT | SELF_REVIEW_SUBMITTED | MANAGER_REVIEWED | COMPLETED`;
  `APPROVED` is not a review status and now 403s for non-privileged callers / 400s for ADMIN/HR.
- Leave type validation is driven by the organization's `leave_types` setting; a custom type added in
  Org Settings is accepted immediately (fallback seed list if the setting is malformed/missing).
- `23503` is mapped to 400 rather than 404 (bad reference = bad request body).
- No git commit was made; no source outside `server/` was modified.
