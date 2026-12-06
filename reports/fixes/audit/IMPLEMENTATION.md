# Audit Trail — implementation & verification report

Date: 2026-12-07
Scope: full audit-trail feature for the Grace Wood HR app (Express + PostgreSQL backend, React 19/Vite SPA).
Environment: fully isolated stack — **production ports :3000/:8080 and database `gracewood_hr` were never touched**; test API on :8090, web on :3010, database `fieldmark_audit` (a `pg_dump` copy of production).

---

## 1. What was built

Two complementary audit layers, exposed through one read-only ADMIN/HR screen:

1. **Per-table row history** — every business table has its own `<table>_audit` mirror, filled by a generic PostgreSQL trigger on INSERT/UPDATE/DELETE with:
   * old and new row snapshots (sanitised),
   * the list of changed fields,
   * actor id / email / role,
   * organization id, request id and client IP.
2. **Central semantic events** — `audit_logs` now records security and out-of-band events that are not a single row mutation:
   `LOGIN_SUCCESS, LOGIN_FAILED, LOGIN_LOCKED, LOGOUT, PASSWORD_CHANGE, PASSWORD_RESET, EXPORT, ACCESS_DENIED`
   (plus the legacy INSERT/UPDATE/DELETE rows written before this feature).

Audited tables (12): `profiles, organizations, attendance, leaves, announcements, notifications, teams, shifts, settings, review_cycles, performance_reviews, location_pings`.

The Audit Trail screen merges both layers into one filterable, paginated feed with an inline old/new diff per entry, CSV export, deep-linkable route, role gating and dark-mode support.

---

## 2. Architecture

### 2.1 Database (`server/src/db/init.sql`, idempotent)

**Central table extensions**

```
audit_logs += request_id text, ip text, user_agent text, actor_email text
action CHECK replaced with: INSERT, UPDATE, DELETE,
  LOGIN_SUCCESS, LOGIN_FAILED, LOGIN_LOCKED, LOGOUT,
  PASSWORD_CHANGE, PASSWORD_RESET, EXPORT, ACCESS_DENIED
```

The old constraint is rebuilt **only** when its existing definition does not already contain `LOGIN_SUCCESS` (`pg_get_constraintdef` check in a DO block), so a normal boot performs no table rewrite/validation.

**Per-table mirror** (exactly the requested shape):

```
<table>_audit(
  id uuid pk default gen_random_uuid(),
  occurred_at timestamptz not null default now(),
  operation text not null,          -- INSERT/UPDATE/DELETE
  record_id text not null,
  old_data jsonb, new_data jsonb,
  changed_fields text[],
  actor_id uuid, actor_email text, actor_role text,
  organization_id uuid,
  request_id text, ip text
)
4 indexes each: (occurred_at desc), (record_id), (actor_id), (organization_id, occurred_at desc)
```

A single `DO $audit$` block loops over the 12-table array and runs `CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS` + `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER ... AFTER INSERT OR UPDATE OR DELETE`. Re-running the file is therefore a no-op for the mirrors/triggers and never duplicates them (verified by restarting the API twice, see §5.3).

**Generic trigger `audit_row_change()`**

* target table is derived from `TG_TABLE_NAME || '_audit'` and written through `EXECUTE format('insert into %I ...', ...)`;
* `old_data` / `new_data` come from `to_jsonb(OLD)` / `to_jsonb(NEW)`;
* `changed_fields` is computed for UPDATE as the set of keys whose value differs (plus dropped keys), excluding the system-managed `created`/`updated`;
* `record_id` = `NEW.id` / `OLD.id`;
* `organization_id` = row `organization_id`, or the row's own `id` for the `organizations` table;
* actor/request metadata is read from transaction-local settings:
  `app.actor_id`, `app.actor_email`, `app.actor_role`, `app.organization_id`, `app.request_id`, `app.ip`, `app.user_agent`;
* **no triggers exist on any `*_audit` table or on `audit_logs`**, so the trigger can never recurse;
* payload safety inside `audit_sanitize_payload(jsonb)`:
  * keys matching `password|passwd|secret|token|authorization|credential|api_key` → `"[redacted]"`,
  * any single text value > 2000 chars → truncated with `...[truncated]` (selfie/base64, long remarks),
  * a sanitised row that still exceeds 64 KB → stored as `{"_truncated":true,"_reason":"payload_exceeds_64kb"}`.

### 2.2 Actor propagation (the critical part)

Triggers run inside the application's own database session, so the request identity has to travel with that session:

1. `server/src/db.ts` adds an `AsyncLocalStorage<AuditContext>` with
   `{actorId, actorEmail, actorRole, organizationId, requestId, ip, userAgent}`
   plus `runWithAuditContext(ctx, fn)` and `getAuditContext()`.
2. `query()` — **fast path unchanged** when no context exists (`pool.query`). With a context it takes a dedicated client, runs `BEGIN`, applies all seven settings with `select set_config('app.…', $n, true)` (parameterised), runs the statement, `COMMIT`s, and always releases the client (`ROLLBACK` on error). Because `is_local = true`, settings evaporate at transaction end and can never leak to another request that reuses the connection.
3. `withTransaction()` applies the same settings immediately after its own `BEGIN`, so trigger writes inside explicit transactions are attributed too. The bulk-notification route was refactored onto `withTransaction()` for exactly this reason.
4. `requireAuth` (server/src/auth.ts) wraps the rest of the Express chain:
   `runWithAuditContext({actorId: user.id, actorEmail, actorRole, organizationId, requestId, ip, userAgent}, () => next())`.
   Every downstream route handler therefore runs inside the context; async continuations keep it through AsyncLocalStorage.
5. Cron jobs, seeds and startup work have no context → their rows are stored with `actor_id = NULL` and render as **System** in the UI. (Not misleading: they genuinely have no human actor.)

### 2.3 Semantic events

Written explicitly by `writeAuditEvent()` / `recordAuditEvent()` in `server/src/audit.ts` (payload goes through `sanitizeAuditPayload`; passwords/tokens are never written):

| Action | Where |
|---|---|
| `LOGIN_SUCCESS` | POST /api/auth/login (also contains role/email) |
| `LOGIN_FAILED` | unknown email, bad password, inactive, unverified, invalid/revoked refresh token |
| `LOGIN_LOCKED` | login lockout gate (8 failures / 15 min per IP+email) |
| `LOGOUT` | POST /api/auth/logout (flags which tokens were revoked) |
| `PASSWORD_CHANGE` | POST /api/auth/change-password |
| `PASSWORD_RESET` | POST /api/employees/:id/reset-password and admin PATCH with password |
| `EXPORT` | GET /api/audit/export.csv (filters + row count, never the CSV content) |
| `ACCESS_DENIED` | `requireRole` failures (403 on an authenticated user) + deactivated/unverified accounts |

The legacy per-request `writeAudit()` calls in employees/attendance were removed: the row triggers now record those changes (including old/new data), so central `audit_logs` no longer gets duplicate row-change entries for new writes. Employee deletion no longer purges the actor's `audit_logs` rows — audit history survives the employee record (verified).

### 2.4 Retention (`server/src/cron.ts`)

`pruneOldData()` (daily 03:30, existing `AUDIT_RETENTION_DAYS`, default 730, 0 = disabled):
* prunes `audit_logs` (as before),
* prunes every `<table>_audit` mirror with the same window and the same 100 000-row batched delete,
* logs the totals per table (e.g. `deleted 1 audit_logs row(s) and 1 per-table audit row(s) older than 730 days (teams_audit=1)`),
* a missing/broken mirror is logged and skipped, never fatal.

### 2.5 Read-only by construction

`server/src/routes/audit.routes.ts` defines **GET handlers only**; the API method map in `server/src/index.ts` lists the audit paths with `['GET']`, so POST/PATCH/PUT/DELETE receive `405 + Allow: GET, HEAD`. Every table name that reaches SQL as an identifier comes from the fixed `AUDITED_TABLES` allowlist; filter values, ids and dates are parameterised. The UI has no edit/delete affordance.

---

## 3. API

All routes require a valid access token **and** role ADMIN or HR, and are scoped to the caller's organization.

| Method / path | Description |
|---|---|
| `GET /api/audit` | Unified feed (per-table rows + semantic events). Filters: `table, action, actorId, actorEmail, recordId, from, to, q, order=asc\|desc, limit (1-500, default 100), offset`. Returns `{data, total, limit, offset, order}`; each entry: `{id, source: 'table'\|'event', table, recordId, action, actorId, actorEmail, actorRole, changedFields, oldData, newData, occurredAt, requestId, ip, organizationId}`. |
| `GET /api/audit/tables` | Audited tables + labels + row counts, and semantic-event groups (auth/authz/audit) for the filter UI. |
| `GET /api/audit/record/:table/:recordId` | Full history for one record, oldest first (row history + matching semantic events). |
| `GET /api/audit/export.csv` | Same filters, server-generated CSV (headers: Timestamp, Actor, Role, Action, Table, Record, Changed fields, Old data, New data), `text/csv` + attachment filename, capped at 10 000 rows; writes an `EXPORT` audit event. |
| `GET /api/audit/:id` | Single entry detail (UUID lookup across all mirrors + audit_logs). |

Validation errors are 400s (`limit=abc`, negative offset, invalid UUID/date/order/table/action); unknown entry id is 404. The feed still exposes the historical row-change rows in `audit_logs` (as `source: 'event'`), so pre-migration history is not lost.

Examples:

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://localhost:8090/api/audit?table=leaves&action=UPDATE&order=desc&limit=20"
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://localhost:8090/api/audit?actorEmail=man&from=2026-12-01&to=2026-12-07&q=APPROVED"
curl -s -H "Authorization: Bearer $TOKEN" -o audit.csv \
  "http://localhost:8090/api/audit/export.csv?action=LOGIN_SUCCESS"
```

---

## 4. UI — “Audit Trail”

* New lazy page `src/pages/AuditTrail.tsx`; route id `audit`, hash `#/audit` (`src/utils/deeplink.ts`), mounted in `src/App.tsx`; `ROLE_GATED_ROUTES.audit = ['ADMIN','HR']`; document title “Audit Trail”.
* Sidebar item “Audit Trail” (`FileClock` icon, ADMIN/HR) in `src/components/Sidebar.tsx`; the mobile drawer iterates the same list, so it follows automatically (verified in the mobile Playwright pass).
* Layout follows the app's visual language: white rounded cards, primary blue/teal accent, uppercase micro-labels, global dark-mode overrides plus explicit `dark:` classes for the action badges/diff highlight.
* Header: title + subtitle, **Refresh**, **Export CSV**.
* Filter bar (all labelled with `aria-label`): table select (from `/api/audit/tables`, with counts), action select grouped Row changes / Security events, actor email, record id, from/to date, free-text search, Clear all. Text inputs are debounced (320 ms); any filter change resets to page 1.
* Summary chips: total entries, “Showing X–Y”, read-only badge, Filtered badge.
* Feed rows: relative time + full timestamp, actor avatar/email + role badge (System + CPU icon for null actors), colour-coded action badge, entity + short record id, changed-fields summary; click expands an inline panel with request id, IP, source, and a side-by-side Previous value → New value table (changed keys highlighted). Semantic events show an “Event details” JSON block instead. `aria-expanded`/`role="region"` wiring included.
* Pagination: Page N of M, Previous/Next (50/page). Loading skeletons, empty state (with Clear filters), inline retry + error toast.
* CSV export downloads the server-generated file for the current filters.
* The page never offers edit/delete actions; a footer note states the history is append-only.

### Service (`src/services/audit.service.ts`, rewritten)

Keeps the historical exported names (`AuditEntry`, `AuditFilters`, `AUDITED_TABLES`, `auditService.getAuditLog`, `getRecordHistory`) and adds `getTables()`, `getEntry()`, `exportCsv()` and `buildAuditQuery()`. Filtering/pagination/search all happen server-side.

---

## 5. Verification (all commands actually executed)

Isolated stack used for every check (production untouched):

```bash
dropdb --if-exists fieldmark_audit && createdb -O gracewood fieldmark_audit
pg_dump --no-owner --no-privileges gracewood_hr | PGPASSWORD=gracewood psql -q -h 127.0.0.1 -U gracewood -d fieldmark_audit
rm -rf /tmp/fm-audit && cp -R server/data /tmp/fm-audit

# API (server/)
PORT=8090 DATABASE_URL='postgres://gracewood:gracewood@127.0.0.1:5432/fieldmark_audit' \
JWT_SECRET='audit-test-secret' DATA_DIR=/tmp/fm-audit npm run dev

# Web
VITE_API_URL=http://localhost:8090 npx vite --port 3010 --strictPort
```

### 5.1 API integration — `reports/fixes/audit/api-integration.mjs` → **480/480 checks passed** (`results-api.json`)

Runs as real HTTP against :8090 and inspects the database directly. Coverage:

* create/update/delete on **every** audited table: employee (profiles), team, shift, announcement, leave (apply → manager forward → HR approve, plus HR-filed/admin-deleted), attendance (check-in, correction, delete), notification (single + bulk), settings (upsert/update/delete), review cycle, performance review (employee self-review → manager review → HR finalize → admin delete), location ping, organization update;
* each mirror row asserted for: correct `operation`, `record_id`, `actor_id/email/role`, `organization_id`, `changed_fields`, `old_data`/`new_data`, `request_id`, `ip`;
* actor attribution across ADMIN, HR, MANAGER and EMPLOYEE (including `update-me` via the request context and bulk notifications);
* `LOGIN_SUCCESS`, `LOGIN_FAILED` (unknown email / bad password / revoked refresh token), `LOGIN_LOCKED` (429 after 8 failures), `LOGOUT`, `PASSWORD_CHANGE`, `PASSWORD_RESET`, `EXPORT`, `ACCESS_DENIED` (EMPLOYEE hitting /api/audit);
* no passwords/tokens in audit payloads (password_hash stored as `[redacted]`);
* feed filters (table/action/actor/record/date/q/semantic-group), ordering, pagination (limit/offset/total), single-entry detail, record history (oldest first);
* CSV export: status, content type, attachment filename, header row, data rows, EXPORT event with filters;
* authorization: ADMIN/HR 200, EMPLOYEE 403, MANAGER 403; `POST/PATCH/DELETE` on audit paths 405 + `Allow: GET, HEAD`; invalid filters 400; oversize limit clamped to 500;
* trigger catalog: 12 mirrors, 12 triggers, no duplicate trigger names, no triggers on audit tables, 1 `audit_row_change()`, 4 explicit indexes per mirror (+ PK);
* audit coverage > 0 rows for all 12 tables; every API-triggered mirror row has request id, IP and actor;
* employee deletion: `profiles` DELETE audited, and the deleted employee's `LOGIN_SUCCESS` event **survives**.

Final database snapshot at the end of the run: 51 central events (8 action types) + 69 mirror rows (32 INSERT / 25 UPDATE / 12 DELETE) across the 12 tables, attributed to 8 distinct actors.

### 5.2 Retention — `reports/fixes/audit/retention-check.mts` → **8/8 checks passed** (`results-retention.json`)

Inserts stale (retention+30 days) and fresh rows into `teams_audit` and `audit_logs`, calls the real `pruneOldData()` cron function and asserts stale rows are deleted, fresh rows kept, and all 12 mirrors exist. Cron output captured:
`[cron] retention: deleted 1 audit_logs row(s) and 1 per-table audit row(s) older than 730 days (teams_audit=1)`.

### 5.3 Trigger idempotency — `results-idempotency.json`

The API was booted twice against the already-migrated database (each boot re-runs `initSchema()`), then the catalog was checked:

| check | result |
|---|---|
| boot 1 / boot 2 health | 200 / 200 |
| `listening` log lines / error lines per boot | 1 / 0 |
| per-table audit tables | 12 |
| audit triggers attached | 12 |
| duplicate trigger names | 0 |
| `audit_row_change` / `audit_sanitize_payload` functions | 1 / 1 |
| audit_logs new columns present | 4 |
| action CHECK includes all 11 actions | yes |

### 5.4 Browser (Playwright, real login) — `reports/fixes/audit/browser-audit.cjs` → **51/51 checks passed** (`results-browser.json`)

* sidebar “Audit Trail” navigation, `#/audit` deep link and page reload;
* every filter narrows/expands results correctly (table, action, actor email, record id, date range with empty state + clear, free-text search hitting JSON payloads);
* inline detail panel expands with request id, IP, and Previous/New value diff showing the old and new title;
* semantic-event detail (“Event details”);
* pagination next/previous with “Page N of M”;
* CSV download: `.csv` filename, non-empty (≈60–70 KB), header row + data rows (file saved in `evidence/audit-trail-export.csv`);
* dark-mode toggle renders the page (screenshot), mobile drawer opens the page;
* EMPLOYEE: no sidebar item, `#/audit` redirects to dashboard with the access-denied toast;
* **no console errors, no page errors, no failed requests, no HTTP errors** on desktop/mobile/employee runs.

Screenshots: `screens/audit-light.png`, `audit-detail.png`, `audit-dark.png`, `audit-employee-gated.png`, `audit-mobile.png`.

### 5.5 Repo checks

| check | command | result |
|---|---|---|
| unit/regression tests | `npm run test:run` | **95/95 passed** (9 files) |
| client typecheck | `npx tsc --noEmit` | clean |
| server typecheck | `cd server && npx tsc -p tsconfig.json --noEmit` | clean |
| production build | `npx vite build --outDir /tmp/audit-build` | success (PWA injectManifest, 65 precache entries) |

---

## 6. Files changed

**Server**

| file | change |
|---|---|
| `server/src/db/init.sql` | audit_logs columns + widened action CHECK (idempotent DO block); `audit_sanitize_payload()`; `audit_row_change()`; 12 `<table>_audit` tables, 48 indexes and 12 triggers via one re-runnable DO block |
| `server/src/db.ts` | `AuditContext` + AsyncLocalStorage, `runWithAuditContext`/`getAuditContext`, context-aware `query()` and `withTransaction()` (`set_config(..., true)` on one client/transaction; unchanged fast path) |
| `server/src/audit.ts` | `writeAuditEvent`/`recordAuditEvent`, recursive payload sanitiser, request-meta extraction, legacy `writeAudit`/`auditSnapshot` kept |
| `server/src/auditTables.ts` | **new** — audited-table allowlist/labels, action vocabulary, event labels |
| `server/src/routes/audit.routes.ts` | **new** — read-only unified feed/tables/record/CSV/detail API |
| `server/src/auth.ts` | downstream chain runs inside the audit context; ACCESS_DENIED events for role/account failures |
| `server/src/util.ts` | `loginLockStatus()` / `respondLoginLocked()` extracted from `loginGuard` |
| `server/src/routes/auth.routes.ts` | login/lockout/logout/password-change + refresh-failure semantic events |
| `server/src/routes/employees.routes.ts` | PASSWORD_RESET events; removed duplicate central row writes; audit history survives employee deletion |
| `server/src/routes/attendance.routes.ts` | removed duplicate central row writes (triggers now own row history) |
| `server/src/routes/notifications.routes.ts` | bulk insert uses `withTransaction()` so bulk notifications are attributed |
| `server/src/routes/resources.routes.ts` | removed the old GET-only audit router (replaced by audit.routes.ts) |
| `server/src/index.ts` | mounts `auditRoutes`; read-only method map for all audit paths |
| `server/src/cron.ts` | retention prunes every `<table>_audit` mirror (batched) and logs per-table counts |

**Client**

| file | change |
|---|---|
| `src/pages/AuditTrail.tsx` | **new** — full Audit Trail screen |
| `src/services/audit.service.ts` | rewritten for the new API (feed/tables/record/entry/CSV) |
| `src/App.tsx` | lazy route `audit`, role gate ADMIN/HR, page title |
| `src/utils/deeplink.ts` | `#/audit` forward + reverse mapping |
| `src/components/Sidebar.tsx` | “Audit Trail” item (FileClock, ADMIN/HR) |

**Reports** — `reports/fixes/audit/`: scripts, results JSONs, exported CSV, screenshots.

---

## 7. Migration / idempotency notes

* `initSchema()` runs `init.sql` on **every** boot; PostgreSQL executes the file as one implicit transaction, so either the whole migration applies or nothing does. All new DDL is `IF NOT EXISTS` / drop-and-create.
* The `audit_logs` action constraint is dropped/re-added **only** when the existing definition lacks the new event actions. Existing rows only contain the old three actions, so the re-validation can never fail.
* New triggers are attached to the existing (already-populated) business tables on the first boot after deploy. No data rewrite or backfill happens: **history starts at deployment**. Pre-existing `audit_logs` row-change rows remain visible (source `event`).
* Re-running the file never duplicates tables, indexes, triggers, or functions (verified in §5.3). Rollback is safe: drop the 12 triggers/function/mirrors and restore the 3-action CHECK; no business data is touched.
* Index creation on the empty mirrors is instant even in production; the only scan is the one-time constraint validation over `audit_logs`.
* Retention keeps the existing `AUDIT_RETENTION_DAYS` behaviour and now applies to all mirrors.

---

## 8. Known limitations

1. **No historical backfill** — rows changed before this deployment have no old/new snapshots. The audit trail is complete from the first boot forward.
2. **Actorless system writes** — cron/seed/startup writes legitimately have no actor and appear as “System”. Background geocoding updates run in the request's async context and are attributed to the employee who caused them.
3. **Actor name** — entries store actor id/email/role, not a denormalised display name. The screen shows the email (role badge); a deleted actor's history stays intact (no FK).
4. **Payload truncation** — text values longer than 2000 chars are truncated, and a row whose sanitised JSON exceeds 64 KB is stored as a truncation summary. Redaction is top-level-key based (nested JSON blobs inside arbitrary `metadata` are size-capped, not recursively key-redacted).
5. **Filter-table allowlist** — identifiers interpolated into SQL always come from the fixed 12-table allowlist; the *filter value* accepts identifier-shaped names so semantic groups (`auth`, `authz`, `audit`) are filterable, but it is always a bound parameter, never interpolated.
6. **CSV export cap** — 10 000 rows per export (server-generated); the feed itself is paginated/large and unfiltered counts scan each mirror's org/time index, which can be slow on multi-year histories.
7. **Append-only is enforced at the API layer** — no write route exists, but a PostgreSQL superuser can still alter rows directly; DB-level WORM/checksums were out of scope.
8. **Single-organization deployment assumption** — scoping uses `organization_id`; the app itself is single-company, and semantic events resolve the (one) org when the attempted account is unknown.
9. **High-volume tables are audited too** — `location_pings` and `notifications` generate an audit row per change; retention (and the batched prune) is the control for that volume.

---

## 9. Artifacts

```
reports/fixes/audit/
├── IMPLEMENTATION.md            (this document)
├── api-integration.mjs          API/DB integration suite (480 checks)
├── lib.mjs                      shared HTTP/psql helpers
├── browser-audit.cjs            Playwright suite (51 checks)
├── retention-check.mts          pruneOldData() verification (8 checks)
├── results-api.json
├── results-browser.json
├── results-retention.json
├── results-idempotency.json
├── evidence/audit-trail-export.csv
└── screens/audit-{light,detail,dark,employee-gated,mobile}.png
```
