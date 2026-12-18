# Grace Wood Industry HR

Internal HR system for **Grace Wood Industry** — attendance with **front + rear
dual-camera** proof, GPS check-in and a durable **15-minute duty location
trail**, overtime derived from attendance, leave management, performance
reviews, team directory, reports, and an organization admin console. PWA-capable (installable on phones) with an offline
check-in queue that syncs when connectivity returns.

Built on React 19 + TypeScript (Vite) with a plain **Postgres** database behind
an **Express** API — no third-party backend platform. No email is sent
anywhere: notifications are in-app, and account activation / password resets
are handled by administrators directly.

**Latest Android APK:** [download from GitHub Releases](https://github.com/BenitoJD/FieldMark/releases/latest).
Every version is published there with its signed APK.

## Quick start (Docker)

```bash
cp .env.example .env      # set JWT_SECRET + POSTGRES_PASSWORD (required)
docker compose up -d --build
```

Open `http://127.0.0.1:8080` and sign in with the seeded admin. On an empty
database the API creates the schema and seeds the org/admin/defaults on first
boot (**no manual seed step**):

- email `admin@gracewood.example` (override with `SEED_ADMIN_EMAIL`)
- password `SEED_ADMIN_PASSWORD` from `.env` (default `gracewood123`) — change
  it after first login (My Profile → change password).

## Production deployment

Production runs on a single Linux VPS via Docker Compose: GitHub Actions builds
and pushes the image, deploys it over SSH, Caddy terminates HTTPS, the app port
is loopback-only, and a nightly backup + restore drill protects the data.

- **[docs/production/DEPLOYMENT.md](docs/production/DEPLOYMENT.md)** — server
  prep, DNS, secrets, first deploy, HTTPS, verification, upgrades, rollback.
- **[docs/production/OPERATIONS.md](docs/production/OPERATIONS.md)** — health
  endpoints, logs, restart, backup/restore/drill, DB maintenance, monitoring,
  single-instance caveat for the in-process cron.
- **[docs/production/SECURITY.md](docs/production/SECURITY.md)** — secrets, TLS,
  headers/CSP, rate limits, account hygiene, incident basics.
- **[docs/production/ENVIRONMENT.md](docs/production/ENVIRONMENT.md)** — every
  environment variable with its default and whether it is required.
- **[deploy/README.md](deploy/README.md)** — VPS/SSH specifics and the files the
  release pipeline installs on the server.
- **[docs/UPDATES.md](docs/UPDATES.md)** — self-updating clients: service-worker
  updates for the PWA and a signed-APK updater for the installed Android app,
  including the release runbook, signing key rules and rollback.

Generate strong secrets with `bash scripts/generate-secrets.sh` (or
`openssl rand -hex 32`). Never commit `.env`; the production server refuses to
boot with development secrets.

## Local development

```bash
# 1. Frontend + API in two terminals
npm install                 # root (React app)
cd server && npm install    # backend

# 2. Database (any local Postgres 14+)
createdb gracewood_hr
DATABASE_URL=postgres://gracewood:gracewood@localhost:5432/gracewood_hr npm run seed

# 3. Run
DATABASE_URL=postgres://gracewood:gracewood@localhost:5432/gracewood_hr npm run dev   # server :8080
cd .. && VITE_API_URL=http://localhost:8080 npm run dev                               # web :3000
```

## What's inside

| Piece | Where |
|---|---|
| React SPA (login-first, hash routing) | `src/` |
| Express API (JWT auth, role-gated) | `server/src/` |
| Consolidated Postgres schema | `server/src/db/init.sql` |
| Seed (org, admin, default shift/settings) | `server/src/db/seed.ts` |
| Scheduled jobs (auto-close, auto-absent, reminders, review cycles) | `server/src/cron.ts` |
| File storage (selfies private, avatars/logos public) | `server/src/routes/uploads.routes.ts` → `data/` volume |
| Dual-camera capture engine (native / simultaneous / sequential / single) | `src/services/dualCamera/` |
| Android Camera2 dual-camera plugin | `android/app/src/main/java/com/gracewood/industry/dualcam/` |
| Camera Lab diagnostics + JSON report (`#/camera-lab`) | `src/pages/DualCameraLab.tsx` |
| Duty location worker (15 min, app closed) | `android/app/src/main/java/com/gracewood/industry/pings/` |
| Overtime calculation + policy | `server/src/overtime.ts` → `GET /api/attendance` |
| Overtime page + CSV export (`#/overtime`) | `src/pages/Overtime.tsx` |
| Notifications: live SSE, bell, inbox, preferences, admin console | `src/context/NotificationContext.tsx`, `src/pages/Notifications.tsx`, `server/src/notifications.ts`, [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md) |
| System Health (ADMIN): backup/restore status page | `src/pages/SystemHealth.tsx`, `server/src/backupStatus.ts`, `deploy/backup.sh` |
| Duty location guide and test results | `docs/DUTY-LOCATION.md`, `reports/location-tracking/` |
| Android launcher icon (adaptive + legacy) | `scripts/generate-android-icons.py`, `reports/android-icon/` |
| Auto updater (PWA service worker + Android APK) | `src/services/updates/`, `src/components/updates/`, `android/app/src/main/java/com/gracewood/industry/updates/`, `docs/UPDATES.md` |
| Release certification + Android smoke | `reports/release-certification/`, `reports/android-smoke/` |
| Dual-camera guide and test results | `docs/DUAL-CAMERA.md`, `reports/dual-camera/` |
| Container image (multi-stage, non-root, tini) | `Dockerfile`, `.dockerignore` |
| Prod stack, TLS, backups, CI/CD | `deploy/`, `.github/workflows/` |
| Production docs | `docs/production/` |
| Account-hygiene scripts | `scripts/production/` |

### Roles

`ADMIN | HR | MANAGER | TEAM_LEAD | MANAGEMENT | EMPLOYEE` — enforced
server-side on every route. Admins create employee accounts with an initial
password; employees change their own password in My Profile.

### Dual-camera attendance

Each punch captures the **front camera** (identity) and the **rear camera**
(place) in one action. On devices that can run both sensors at once the pair is
captured simultaneously; otherwise the app captures the front, then switches
and captures the rear, and records the real gap. The pair, capture mode, skew
and capability metadata are stored on the attendance row for check-in and
check-out, shown in the record detail, and preserved in the offline queue.
Legacy records keep working with their single selfie.

A device-specific **Dual Camera Lab** at `#/camera-lab` (linked from the
attendance preview) reports native Camera2 support and video inputs, captures a
test pair and exports a JSON report. See
**[docs/DUAL-CAMERA.md](docs/DUAL-CAMERA.md)** for the architecture, API,
native plugin, deployment and field-test procedure.

### Duty location trail

While a duty session is open, the Android app logs a GPS point every 15 minutes
(and immediately at check-in) through a **WorkManager** worker, so the trail
keeps going when the app is backgrounded, closed, or its process is killed.
The server issues a session-scoped ping token; points are queued privately on
the device and posted in batches, so offline time is not lost. The app asks for
**background location ("Allow all the time")** and shows a dashboard notice
until it is granted — without it, Android pauses the trail when the app is
closed. A browser/PWA can only log while the tab is open.

Force-stopping the app or aggressive OEM battery savers can still delay
Android scheduling; see **[docs/DUTY-LOCATION.md](docs/DUTY-LOCATION.md)** for
the guarantees, troubleshooting and the physical-device checklist.

### Overtime

Overtime is **derived from the attendance you already capture** — there is no
separate timesheet or punch flow. For each session the API compares the time
worked with the employee's scheduled shift length and applies the organisation
policy (Organization → System → **Overtime Tracking**):

- **Minimum** — extra time below this many minutes is not recorded (default 30)
- **Grace** — ignore the first N minutes of extra time (default 0)
- **Rounding** — round counted overtime *down* to this step (default 15)
- **Session cap** — maximum counted minutes per attendance session, 0 = no cap
  (default 240)

Overtime starts only **after the employee completes the full shift length**, so
a late arrival pushes the overtime start forward: on a 09:00–18:00 (9-hour)
shift, someone arriving at 11:00 reaches zero overtime at 20:00 and starts
earning it after that.

Every calculated entry starts as **Pending**. On the **Overtime** page
(`#/overtime`) an ADMIN or HR user can approve it (optionally reducing the
payable minutes) or reject it, with an optional note. Approval freezes
`overtime_approved_minutes` — later shift or policy changes cannot silently
change an approved figure — and changing the punch window (date/check-in/
check-out) resets the entry to Pending. Rows that existed before this feature
was deployed start as Pending. Employees and managers see the status
but cannot decide it; the API enforces ADMIN/HR on the approval endpoint. The
moment a check-out creates overtime, every active ADMIN/HR receives an in-app
**Overtime needs approval** notification that opens the Overtime page. The
employee receives a matching **Overtime approved** / **Overtime rejected**
notification with the approved amount. Both respect the organisation's
ATTENDANCE notification toggle and appear in the notification bell with a
status-specific icon and deep link.

The result appears as an `OT` badge and approval status in attendance logs, in
the attendance CSV/PDF exports, as a calculated **Overtime calc (hrs)** column
in Reports, and on the **Overtime** page with period/employee/approval filters,
per-employee totals and a CSV export that includes status, approved hours and
the deciding admin.

Sessions closed automatically by the nightly cron (`[System: Auto-Closed]` /
`[System: Max Time Reached]`) are excluded, so a forgotten check-out is not
counted as overtime. Overtime is tracked in **hours only** — payroll rates are
not calculated by this module.

### Notifications

Everything is in-app (no email is sent, and the deployment needs no mail or push
provider). The header bell and the **Notification Center** (`#/notifications`)
show a live inbox for every role; the **Manage Notifications** console
(`#/admin-notifications`, ADMIN/HR) sends and audits organisation-wide
notifications.

- **Live delivery** — the browser opens an authenticated server-sent-event
  stream. New notifications update the bell badge, the inbox and an in-app toast
  immediately, in every open tab. If the stream cannot connect, the client
  falls back to polling and reconnects with backoff.
- **Preferences** — per user: mute notification types, turn toasts off, and
  choose quiet hours (inherit the organisation's window, custom times, or off).
  Muting hides a type from the inbox and unread count without deleting the row,
  so it is fully reversible. Quiet hours never silence `URGENT` notifications.
- **Organisation settings** — Organization → Notifications controls which
  automatic event types are delivered (announcements, leave, attendance,
  reviews, system) and the organisation's quiet-hours window.
- **Event sources** — leave requests/decisions, late check-ins, overtime
  pending/decision, checkout reminders, review-cycle openings, and
  announcements (created server-side so delivery never depends on the author's
  browser) all flow through one server write path with dedupe keys, so retries
  and overlapping cron ticks cannot double-notify anyone.
- **Lifecycle** — `NOTIFICATION_RETENTION_DAYS` (default 365, 0 = keep forever)
  prunes old rows in batches from the daily retention job.

See **[docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md)** for the data model, HTTP
and SSE contract, preference semantics, dedupe/retention rules and the test
strategy (unit + API + Playwright E2E).

### Attendance offline behavior

Check-ins are queued in localStorage when the API is unreachable and drained
on reconnect; front and rear photo uploads retry with backoff (7-day local
queue).

### Legacy tooling (kept for provenance, not used in deployments)

- `scripts/migrate-from-pb/` — one-off historical migration from the upstream
  Supabase/OpenHR app. The npm aliases were removed; run the files directly if
  you ever need them.
- `scripts/generate-*.mjs` (sitemap/feed/llms) — generators for a removed
  public-content/blog system. Their npm scripts were removed; they are not part
  of the HR app build.
