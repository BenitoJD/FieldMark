# Notification Platform — Design & API Contract

Status: implementation contract for the production notification upgrade.

The system is the single source of truth for **in-app notifications** in the HR
app. No email is sent (see README) and browser push is out of scope. "Production
level" here means: one server write-path, real-time delivery, honest user
preferences that are enforced server-side, bounded storage, cursor pagination,
dedupe/idempotency, accessible UI and exhaustive tests.

## 1. Product scope

- **Bell** (header, all roles): live unread badge, recent list, view-all link,
  preferences, keyboard/AT support.
- **Notification Center** page `#/notifications` (all roles): filtered, paged,
  grouped inbox; mark read/unread, bulk actions, delete.
- **Live delivery**: server-sent events over authenticated fetch stream. New
  notification → badge, bell list, and a transient in-app toast (unless muted /
  quiet hours). Works across tabs. Polling fallback if the stream is
  unavailable.
- **Preferences** (per user, enforced server-side): muted types, in-app toasts
  on/off, quiet hours (inherit org / custom / off).
- **Org settings** (ADMIN/HR): enabled automatic-notification types, org quiet
  hours.
- **Admin console** `#/admin-notifications` (ADMIN/HR): org-wide log with
  recipient identity, read state, stats, filters/search/pagination, send
  (all / role / specific), delete one / clear all.
- **Data lifecycle**: `NOTIFICATION_RETENTION_DAYS` (default 365, 0 = off)
  daily prune; dedupe keys prevent event-notification storms.
- **Server-side fan-out**: announcements create their notifications on the
  server (not the browser) so delivery never depends on the author's tab.

Out of scope: email, SMS, Web Push/VAPID, native Android notifications,
scheduled/silent sends, notification sounds.

## 2. Domain rules

### Types
`ANNOUNCEMENT | LEAVE | ATTENDANCE | REVIEW | SYSTEM | NEW_REGISTRATION | UPGRADE_REQUEST`
(NEW_REGISTRATION/UPGRADE_REQUEST are legacy but kept for stored rows and
admin sends.)

### Priority
`LOW | NORMAL | HIGH | URGENT`; stored in the existing `priority` column.
URGENT bypasses *toast* suppression (quiet hours) but is still subject to a
muted type.

### Read state
`is_read boolean` (compat) + new `read_at timestamptz`. Marking read sets
`read_at = now()`; marking unread clears it. Admin log shows read state and
time.

### Muting (per user, enforced at read time)
Muted types are **hidden** from the user's list, unread count, and live events;
rows are still stored (admin log sees them) and reappear if unmuted. This is
deliberate: muting is private and reversible.
- `GET /api/notifications` and `/unread-count` / `/counts` exclude muted types
  unless `include_muted=1`.
- SSE events carry `muted: true` instead of being delivered; the client ignores
  them.

### Quiet hours (toasts only)
Inbox/badge are never suppressed. Quiet hours suppress transient toasts (not
inbox rows). Resolution: user `quietHours`:
- `null` → inherit org `quietHours`
- `{start,end}` → use these (HH:MM, org/user local wall clock; crossing
  midnight is supported)
- `false` → explicitly off
If start === end, quiet hours are treated as disabled.
`URGENT` priority always shows a toast.
The server computes `silent` for each SSE notification so all clients agree.

### Org enabled types (automatic events only)
Automatic notifications (leave, attendance, review, cron, announcements) are
only created when the type is enabled in `notification_config.enabledTypes`.
A missing `enabledTypes` key means the default five types; an explicit empty
list means no automatic types are delivered (this is a deliberate admin
choice and the UI shows every toggle off). Explicit admin sends are NOT gated
by this (the administrator chose to send).

### Dedupe
`dedupe_key text` + partial unique index `(organization_id, user_id,
dedupe_key) where dedupe_key is not null`. Event sources pass a stable key;
duplicate inserts are skipped (`on conflict do nothing`). Admin single/bulk
sends use no dedupe key (each send is intentional).

### Retention
Daily cron deletes notifications older than `NOTIFICATION_RETENTION_DAYS`
(default 365; 0 disables), in batches (`limit 50000`) to avoid long locks.
`pruneNotifications(execute)` accepts an injected executor for unit tests.

## 3. Data model (server/src/db/init.sql — idempotent)

```sql
alter table notifications add column if not exists dedupe_key text;
alter table notifications add column if not exists read_at timestamptz;
create unique index if not exists uq_notifications_org_user_dedupe
  on notifications(organization_id, user_id, dedupe_key)
  where dedupe_key is not null;
create index if not exists idx_notifications_user_created
  on notifications(user_id, created desc);
create index if not exists idx_notifications_org_created
  on notifications(organization_id, created desc);
create index if not exists idx_notifications_user_type_created
  on notifications(user_id, type, created desc);
```

Existing columns are unchanged. `items` stays for legacy rows.

## 4. HTTP API

All endpoints require auth and are organization-scoped. Errors use the app's
standard `{error}` JSON envelope (util.ts helpers).

### DTO (snake_case over the wire; client maps to camelCase)
```ts
{
  id, organization_id, user_id, type, title, message: string|null,
  is_read: boolean, read_at: string|null, priority,
  reference_id: string|null, reference_type: string|null,
  action_url: string|null, metadata: object|null,
  created, updated,
  // only with all=1 (admin console):
  recipient_name?, recipient_email?, recipient_role?
}
```

### GET /api/notifications
Query:
- `limit` 1..100 default 20 (values above 100 are clamped to 100)
- `cursor` opaque from previous `page.nextCursor`
- `type` one of the allowlist
- `unread=1`
- `q` 1..100 chars, case-insensitive substring over title/message
  (escape % and _)
- `include_muted=1` (ignored with all=1)
- `all=1` ADMIN/HR only → organization-wide log with recipient identity
- `recipientId` (uuid, all=1 only) filter
Response:
```json
{
  "data": [DTO],
  "page": { "nextCursor": "…|null", "hasMore": true, "limit": 20 },
  "unreadCount": 3,
  "total": 42
}
```
`unreadCount` is the caller's visible unread count (excludes muted).
`total` is the count matching the current filters (useful for the center).

Ordering: `created desc, id desc`. Cursor = base64url(`<iso>|<uuid>`); invalid
cursor → 400.

### GET /api/notifications/unread-count
→ `{ "count": n, "byType": { "LEAVE": 2, … } }` (visible/unmuted only).

### GET /api/notifications/counts
→ `{ "total": n, "unread": n, "byType": { … }, "unreadByType": { … } }`
(visible only; for center type chips).

### GET /api/notifications/stats (ADMIN/HR)
→ `{ "total", "unread", "today", "last7d": [{date, count}], "byType": {…}, "recipients": n }`

### GET /api/notifications/stream
Authenticated SSE stream (Bearer header, fetched via `fetch` + ReadableStream;
EventSource is NOT used because it cannot send the Authorization header).
Headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache,
no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`.
Events:
```
event: ready
data: {"unreadCount":3}

event: notification
data: {"notification": DTO, "muted": false, "silent": false}

event: unread
data: {"unreadCount":4}

event: removed
data: {"id":"<uuid>"}

event: prefs
data: {"prefs":{...}}

event: cleared
data: {"scope":"mine"|"organization"}

: keepalive            (comment line every 25s)
```
Server caps 5 concurrent streams per user (oldest closed), closes each stream
after a 20-minute lifetime (forces periodic re-authentication so a revoked or
expired token cannot keep receiving events indefinitely), and ends every
stream during graceful shutdown. A comment heartbeat is written every 25s;
the client treats 55s of silence as a dead connection. Client reconnects with
exponential backoff + jitter (1s→30s), pauses when the tab is hidden and
refreshes page 1 on reconnect. `cleared` is emitted when a bulk delete removes
the user's rows so open tabs clear their local list immediately.

### POST /api/notifications (ADMIN/HR)
Body: `{ user_id, type, title, message?, priority?, action_url?, metadata? }`
→ 201 `{ data: DTO, delivered: 1 }`. Unknown recipient → 400. `action_url` must
be an internal navigable path (allowlist below). Returns 400 otherwise.

### POST /api/notifications/bulk (ADMIN/HR)
Body: `{ userIds: [uuid…], type, title, message?, priority?, action_url?, metadata? }`
(1..500 users; all must exist → else 400 with the unknown ids).
→ 201 `{ data: DTO[], delivered: n }`. No dedupe.

### PATCH /api/notifications/:id
Body `{ is_read: boolean }` → `{ data: DTO, unreadCount }`. Owner or ADMIN/HR.
Marking read sets `read_at`; unread clears it. Empty payload → 400.

### POST /api/notifications/read-all
→ `{ success: true, updated: n, unreadCount: 0 }`. Sets `read_at`.

### DELETE /api/notifications/:id
Owner or ADMIN/HR → `{ success: true }`; 404 otherwise. Publishes `removed`.

### DELETE /api/notifications?scope=mine|all
- default / `scope=mine`: caller's own rows → `{ success, deleted, scope:"mine" }`
- `scope=all`: ADMIN/HR only, whole organization → `{ success, deleted, scope:"organization" }`
Legacy `?all=1` maps to `scope=all`; `?mine=1` maps to `scope=mine`.
**Safety change:** no query/params no longer means org-wide.

### Preferences — GET/PUT /api/notifications/preferences
Stored in `settings` key `user_notif_prefs_<userId>` (JSON).
```ts
{
  mutedTypes: NotificationType[],       // default []
  quietHours: {start,end} | null | false, // default null (inherit)
  toasts: boolean                        // default true
}
```
GET → `{ prefs, org: { quietHours, enabledTypes } }`
PUT replaces the whole preferences object: omitted fields reset to their
defaults, unknown/legacy keys (including `emailDigestFrequency`) are ignored
for backward compatibility, and invalid type/HH:MM/shape values → 400.
`GET|PUT /api/settings/user-prefs/notification` remain as compatibility
aliases backed by the same store (GET `{value: prefs}`).

## 5. Server module layout

- `server/src/notificationRules.ts` — pure, DB-free: constants, allowlists,
  cursor encode/decode, prefs/config normalization, quiet-hours math, action
  URL validation, dedupe key helpers. Unit-tested under a node vitest project.
- `server/src/notifications.ts` — DB-backed domain + SSE hub:
  `createNotificationBatch`, `getOrgConfig`, `getUserPrefs`,
  `saveUserPrefs`, `publish`, `subscribe`, `pruneNotifications`,
  `getStats`, count helpers.
- `server/src/routes/notifications.routes.ts` — HTTP surface + SSE.
- Event sources refactored to `createNotificationBatch`: leaves, attendance
  (late / overtime pending / overtime decision), cron (checkout reminder, review
  cycle open), announcements (new `afterCreate` hook in resources.routes.ts).
- `server/src/env.ts`: `NOTIFICATION_RETENTION_DAYS`.
- `server/src/index.ts`: 405 map entries for new paths; close SSE streams on
  shutdown.

## 6. Client layout

- `src/services/notification.service.ts` — typed API surface.
- `src/types.ts` — `AppNotification` (+readAt), `NotificationPriority` =
  4 levels, `UserNotificationPreferences` v2, `OrgNotificationConfig`
  (enabledTypes + quietHours; email digest removed).
- `src/utils/notificationPreferences.ts` — normalize/effective quiet-hours +
  `shouldToast(notification, prefs, org, now)`.
- `src/utils/notificationTime.ts` — relative labels + day grouping
  (Today/Yesterday/Earlier).
- `src/utils/documentTitle.ts` — combines page label + unread prefix
  `(3) Dashboard — Grace Wood Industry HR`.
- `src/hooks/useNotificationStream.ts` — fetch-based SSE reader with
  reconnect/backoff, visibility pause, parsing helper exported for tests.
- `src/context/NotificationContext.tsx` — provider owning list/unread/prefs/
  stream/toasts; mounted for authenticated users.
- `src/components/notifications/NotificationBell.tsx` — popover (recent 8,
  unread dot, priority marker, view-all, preferences). 
- `src/components/notifications/NotificationPreferencesModal.tsx`.
- `src/components/notifications/NotificationToasts.tsx` — transient toasts for
  live arrivals (action link, dismiss, max 3, aria-live polite).
- `src/components/notifications/NotificationRow.tsx` (shared row/item).
- `src/pages/Notifications.tsx` — Notification Center.
- `src/pages/AdminNotifications.tsx` — upgraded admin console.
- `src/components/organization/OrgNotifications.tsx` — enabled types + org
  quiet hours (no email digest).
- Routing/nav: `#/notifications` in deeplink.ts + App.tsx + Sidebar (all
  roles, unread badge); admin log item relabelled "Manage Notifications"
  (ADMIN/HR only).
- `NotificationBell` no longer owns data fetching; it consumes the context.

### UI requirements (center)
h1, tabs All/Unread, type filter chips (with counts), debounced search,
day groups (Today/Yesterday/Earlier label), rows with type icon, priority badge,
relative time, unread dot, message clamp, deep link; per-row mark read/unread +
delete (confirm via appConfirm); selection mode with bulk mark read / delete;
Load more (cursor); skeleton loading; empty state; inline error + retry;
aria-live status for counts; keyboard-operable; 375px and dark-mode support.

### UI requirements (toasts)
Live arrival only; skip muted types; skip when `silent` (quiet hours) unless
URGENT; skip when document hidden; dedupe by id; auto-dismiss ~6s; pause on
hover/focus; "View" navigates and marks read; max 3 stacked; bottom-right
(above mobile nav); accessible live region; never overlaps generic toasts.

## 7. Security & robustness

- Every endpoint org-scoped and role-checked; a user can only mutate their own
  notifications (ADMIN/HR may manage any in their org).
- `action_url` allowlist: dashboard, employees, attendance, attendance-logs,
  attendance-audit, overtime, leave, announcements, notifications,
  admin-notifications, audit, performance-review, reports, settings,
  organization, camera-lab, profile. Reject `javascript:`, protocols,
  absolute URLs, traversal, length > 200.
- `q` escaped for ILIKE; all SQL parameterised.
- Bulk send max 500 recipients; title ≤200, message ≤4000, metadata JSON size
  capped by express json limit.
- SSE: clean close on logout/shutdown, heartbeat, per-user cap.
- Retention prune batched + logged.

## 8. Testing contract

1. **Server unit** (`npm run test:server`): notificationRules + prune with fake
   executor: cursor round-trip/invalid, prefs normalization, quiet-hours
   (same-day, cross-midnight, start===end disabled, inherit/off), action URL
   allowlist, type/priority validation, dedupe key helpers.
2. **Client unit** (vitest existing config): prefs utils, time grouping, SSE
   parser, documentTitle, context/toast logic, bell + center RTL behaviour.
3. **E2E Playwright** (`reports/e2e/notifications/`): see test plan in that
   folder's REPORT. Must cover all roles, every control, API contract + auth,
   SSE real-time, cross-tab, pagination, filters, bulk actions, preferences,
   admin send modes, delete scope safety, retention/dedupe side effects (DB
   assertions), mobile + dark + a11y keyboard, empty/error states.
4. **Regression**: existing vitest suite, tsc (client+server), production build,
   app-wide E2E suites for auth/employees/organization/settings/global/controls.
5. Any defect found must get a root cause and a regression test.

## 9. Test environment

- Web dev: `http://localhost:3001` (Vite)
- API: `http://127.0.0.1:8081` (`fieldmark_e2e` database)
- Seed accounts: admin@gracewood.example (ADMIN, gracewood123),
  priya@gw.demo (HR), deepa@gw.demo (MANAGER), arjun@gw.demo (EMPLOYEE),
  kavya@gw.demo (EMPLOYEE) — all `gracewood123`.
- psql: `psql fieldmark_e2e -c "…"` (local trust auth).

## 10. Verification status

Delivered and verified on 2026-12-10 (worktree: notification platform on top
of `48eddce` plus the pre-existing update feature):

| Gate | Result |
|---|---|
| `npm run test:run` (client) | 268/268 tests, 29 files |
| `npm run test:server` (rules + retention) | 29/29 tests |
| `npx tsc --noEmit` (client & server) | 0 errors |
| `npx vite build` (production/PWA) | success, 76 precache entries |
| HTTP/DB contract verification (`reports/notifications-platform/verify-server.cjs`) | 25/25 checks |
| Write-path dedupe/gating (`verify-write-path.mts`) | 5/5 checks |
| Cron reminder dedupe/gating (`verify-cron.mts`) | 3/3 checks |
| Playwright notification E2E (`reports/e2e/notifications/`) | **138/138 PASS** across 6 suites (api 47, bell 17, center 23, admin 19, realtime 16, roles/responsive 16) |
| App-wide regression + a11y (`reports/e2e/regression/REPORT.md`) | PASS: all 6 existing suites green (baseline 77/77; 4 intentional-copy drift assertions updated), route/role audit 5/5 (20 axe scans 0 violations), control sweep 1195 clicks 0 app errors, notification API 13/13 / UX 12/12 / a11y 6/6 |

Defects found and fixed during verification (root cause + regression test for
each) are itemised in `reports/notifications-platform/REPORT.md` §2: muted-type
SQL binding (P1), cursor millisecond + microsecond truncation (P2 ×2), a missing
manager→HR leave notification (P2), and a live-prepend ordering race (P3).
