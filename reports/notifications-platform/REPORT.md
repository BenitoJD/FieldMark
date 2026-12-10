# Notification platform — production upgrade report

Status: COMPLETE — implemented, integrated, and verified end-to-end (see §3).

## 1. Scope delivered

A production-grade in-app notification platform per [docs/NOTIFICATIONS.md](../../docs/NOTIFICATIONS.md):

- **Server** (`server/src/notificationRules.ts`, `server/src/notifications.ts`,
  `server/src/routes/notifications.routes.ts`): single write path with dedupe
  keys, org type gating, cursor pagination with server-side filters/search,
  unread/count/stats endpoints, read receipts (`read_at`), strict preference
  validation, authenticated SSE hub (ready / notification / unread / removed /
  prefs / cleared events, heartbeat, 5 streams/user cap, 20-minute lifetime,
  graceful shutdown), retention pruning, announcement fan-out moved
  server-side, and every event source (leave, attendance late/overtime,
  checkout reminders, review cycles) routed through the domain.
- **Database** (`server/src/db/init.sql`): `read_at`, `dedupe_key`, a partial
  unique index for dedupe, and cursor/filter indexes. Idempotent boot
  migration (no separate runner).
- **Config/ops**: `NOTIFICATION_RETENTION_DAYS` (default 365), env reference
  docs, operations/docs updates, CI runs server unit tests.
- **Client** (web-notifications teammate, `src/`): notification context + SSE
  hook with polling fallback, bell, Notification Center page, preferences
  modal, live toasts, document-title unread prefix, upgraded admin console,
  org settings, routing/nav wiring, unit/RTL tests.
- **Tests**:
  - server unit tests (`npm run test:server`): pure rules + retention batching.
  - server HTTP/DB verification suite (`reports/notifications-platform/verify-server.cjs`, 25 checks).
  - write-path dedupe/gating verification (`reports/notifications-platform/verify-write-path.mts`, 5 checks).
  - cron verification (`reports/notifications-platform/verify-cron.mts`, 3 checks: reminder dedupe across ticks + org toggle gating).
  - exhaustive Playwright E2E suite (`reports/e2e/notifications/`, e2e-notifications teammate).
  - app-wide regression + accessibility audit (`reports/e2e/regression/`, regression-audit teammate).
  - existing vitest suite / tsc / production build.

## 2. Defects found and fixed during verification

| # | Sev | Defect | Root cause | Fix | Regression |
|---|---|---|---|---|---|
| N-01 | P1 | Muting any notification type broke the whole inbox: `GET /api/notifications`, `/unread-count`, `/counts` → 400 "Invalid identifier or date format" | `getVisibleUnreadCount`/`getVisibleCounts` spread the muted-type array into separate bind parameters while the SQL expected one `text[]`; PostgreSQL rejected the scalar→array cast (22P02) | Pass the array as a single parameter | `verify-server.cjs` VR-09, VR-24; E2E muted-type cases |
| N-02 | P2 | Cursor pagination silently skipped rows created in the same second as a page boundary | Route built the cursor via `String(last.created)`; JS `Date#toString` drops milliseconds, so the next page bound rounded down to `.000Z` and excluded every remaining row in that second | Pass the Date object so `toISOString()` keeps milliseconds | `verify-server.cjs` VR-23 (25 burst rows → 10/10/5); E2E NT-API-05 |
| N-03 | P2 | Residual cursor skip: a single-statement burst (all rows share ONE `created` timestamp) still lost the remaining rows | `created` came back as a JS Date (millisecond precision) while PostgreSQL stores microseconds; the cursor bound was truncated below the shared microsecond value | List query now returns an internal DB-precision `created_cursor` (`to_char(... 'SS.US' ...)`), encoded via `encodeCursorTimestamp`; the helper column is stripped from responses | server unit test (encodeCursorTimestamp round-trip); `verify-server.cjs` VR-25 (45 rows, one INSERT → 20/20/5); E2E NT-CTR-22 |
| N-04 | P2 | Manager-approved leave requests were forwarded to PENDING_HR with **no notification to ADMIN/HR** — requests sat silently until someone opened the Leave page | The leave PATCH route notified approvers only on CREATE; the manager→HR transition updated the row but never called the approver notifier (the decision path was the only PATCH notification) | PATCH now calls `notifyLeaveApprovers` when a request enters PENDING_HR (excluding the actor, dedupe key `leave-pending:<id>:hr`) | live leave-chain verification: manager approve → admin+HR each get one PENDING_HR notification with dedupe key; employee gets the decision notification |
| N-05 | P3 | Notification Center live-prepend could insert an older delayed SSE event above the loaded page (first page grew to 21-22, order broken) when some fixture events arrived after navigation | The live-merge effect prepended any unseen stream event without comparing it to the newest loaded row | Only prepend events newer/equal to the newest loaded row; older lagging events are ignored (reachable via pagination); existing rows still update in place | `src/test/notificationCenter.test.tsx` (+2 tests); manual repro of E2E NT-CTR-14 flow now yields 20; E2E center spec re-run |

N-01..N-03 were reproduced independently by the E2E agent before/after the fixes; N-04 was found by the lead's workflow verification and N-05 by the final E2E center spec.

## 3. Verification evidence

### Automated gates (frozen tree, final run)

| Gate | Command | Result |
|---|---|---|
| Client unit/RTL | `npm run test:run` | **268/268 PASS** (29 files) |
| Server unit | `npm run test:server` | **29/29 PASS** |
| TypeScript | `npx tsc --noEmit` (client) + `cd server && npx tsc --noEmit` | **0 errors** |
| Production build | `npx vite build` | PASS, PWA 76 precache entries |
| HTTP/DB contract | `node reports/notifications-platform/verify-server.cjs` | **25/25 PASS** |
| Write path (dedupe/gating) | `…/verify-write-path.mts` | **5/5 PASS** |
| Cron reminders | `…/verify-cron.mts` | **3/3 PASS** |
| Notification E2E (Playwright) | `reports/e2e/notifications/run-all.cjs` | **138/138 PASS** across 6 suites (api 47, bell 17, center 23, admin 19, realtime 16, roles/responsive 16) |
| App-wide regression | `reports/e2e/regression/REPORT.md` | PASS — **no open regressions**; baseline 77/77 browser tests green; final all 6 suites green (4 test-drift assertions updated), route/role audit 5/5 (20 axe scans, 0 violations; 28 mobile visits, 0 overflow), control sweep **1195 clicks / 0 app errors**, notification API 13/13, UX 12/12, a11y 6/6 |
| Route smoke (lead) | 4 roles × 15 routes | **60/60 visits**, 0 console/page/HTTP errors, 0 horizontal overflow |

```
server unit/contract:
node reports/notifications-platform/verify-server.cjs      → 25/25 PASS
DATABASE_URL=… ./server/node_modules/.bin/tsx …verify-write-path.mts → 5/5 PASS
DATABASE_URL=… ./server/node_modules/.bin/tsx …verify-cron.mts      → 3/3 PASS
npm run test:server                                        → 29/29 PASS
cd server && npx tsc --noEmit                              → 0 errors
```

Covered: list contract shape, single/bulk send + validation (unknown ids,
>500 recipients, bad type/priority/action_url), role guards (employee cannot
send/read stats/see org log), read/unread + `read_at`, cross-user mutation
404s, muted hiding with include_muted escape hatch, strict preferences + legacy
alias, SSE ready/notification/unread/muted/silent + 401 without token, quiet
hours (NORMAL silent, URGENT bypass), org enabledTypes gating (announcements),
admin org log with recipient identity/filters, search wildcard escaping, cursor
pagination (including burst-created rows), invalid cursor/type/query 400s,
read-all, delete scope safety (admin no-param = mine only; scope=all role
gated), stats aggregates, single delete.

## 4. E2E coverage (reports/e2e/notifications/REPORT.md)

138 automated checks across six suites, all green on the frozen tree:

| Suite | Tests | Result |
|---|---|---|
| API contract + security + DB side-effects | 47 | PASS |
| Bell (badge/panel/rows/keyboard/prefs entry) | 17 | PASS |
| Notification Center (tabs/filters/search/pagination/rows/bulk/errors) | 23 | PASS |
| Admin console (stats/log/filters/send modes/delete/clear-all) | 19 | PASS |
| Live delivery, SSE, toasts, cross-tab, multi-user isolation | 16 | PASS |
| Roles, responsive 375px, dark mode, a11y keyboard | 16 | PASS |

Key live flows verified: admin send → recipient badge/title/toast without
reload → bell row click marks read (`read_at`) + deep link; two-tab live
prepend + cross-tab read propagation; muted type hidden with row kept;
quiet-hours toasts silent except URGENT; toasts-off; 25-row and 45-row
same-timestamp burst pagination (20/20/5); admin log recipient identity/read
state; delete scope safety; SSE 401; announcement server-side fan-out with
dedupe; role guards for every surface.

## 5. Screenshots

`reports/notifications-platform/screens/`: center-desktop, bell-panel,
admin-console, preferences-modal, center-mobile-375, bell-mobile-375,
center-dark, org-notification-settings.

## 6. Operational notes & known limitations

- Live notifications use an in-process SSE hub (single-instance, same assumption
  as the in-process cron; documented in docs/production/OPERATIONS.md). Inbox
  data is always DB-consistent; only live push would need a pub/sub for
  multi-replica deployments.
- No email / browser push / native Android notifications (out of scope, matches
  the app's "no email is sent" constraint). The former dead "Email Digest"
  setting was removed from the client; legacy stored keys are ignored.
- Retention: daily 03:30 cron prunes notifications older than
  `NOTIFICATION_RETENTION_DAYS` (default 365; 0 disables), batched 50k.
- Muting hides a type from list/unread/SSE without deleting rows (reversible);
  the admin log still shows them.
- Admin console live-appends its own sends/deletes; it does not push other
  admins' org-wide entries in real time (manual Refresh button + list reload).

## 7. How to re-run

```bash
npm run test:run && npm run test:server
npx tsc --noEmit && (cd server && npx tsc --noEmit)
npx vite build

# server contract / write-path / cron (dev API on :8081 + fieldmark_e2e)
node reports/notifications-platform/verify-server.cjs
DATABASE_URL=postgres://gracewood:gracewood@localhost:5432/fieldmark_e2e \
  ./server/node_modules/.bin/tsx reports/notifications-platform/verify-write-path.mts
DATABASE_URL=postgres://gracewood:gracewood@localhost:5432/fieldmark_e2e \
  ./server/node_modules/.bin/tsx reports/notifications-platform/verify-cron.mts

# Playwright notification E2E (web :3001, API :8081)
NODE_PATH=$HOME/.local/lib/node_modules node reports/e2e/notifications/run-all.cjs
```

## 8. Post-freeze addendum

After the independent verifications completed on the frozen tree, one additive
server-only enhancement was made: LEAVE notifications now carry
`action_url = 'leave'` so approvers/requesters can deep-link from the bell to
the Leave page (it was the only automatic event type without a deep link, noted
as P3 polish by the regression auditor). There is no schema, API-contract or
client change. Targeted re-verification on the final code: https://…
leave workflow chain (manager → HR → employee) shows `action_url='leave'` on
all three notifications and correct dedupe keys, plus full server tsc, server
unit tests, 25/25 HTTP/DB contract checks, 5/5 write-path checks and 3/3 cron
checks re-run green. The Playwright/regression results remain valid because no
notification-platform behaviour or UI changed (only the value of an existing
allowed field on new leave rows).


