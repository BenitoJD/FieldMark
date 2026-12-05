# Grace Wood Industry HR

Internal HR system for **Grace Wood Industry** — attendance with selfie + GPS
check-in, leave management, performance reviews, team directory, reports, and
an organization admin console. PWA-capable (installable on phones) with an
offline check-in queue that syncs when connectivity returns.

Built on React 19 + TypeScript (Vite) with a plain **Postgres** database behind
an **Express** API — no third-party backend platform. No email is sent
anywhere: notifications are in-app, and account activation / password resets
are handled by administrators directly.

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
| Container image (multi-stage, non-root, tini) | `Dockerfile`, `.dockerignore` |
| Prod stack, TLS, backups, CI/CD | `deploy/`, `.github/workflows/` |
| Production docs | `docs/production/` |
| Account-hygiene scripts | `scripts/production/` |

### Roles

`ADMIN | HR | MANAGER | TEAM_LEAD | MANAGEMENT | EMPLOYEE` — enforced
server-side on every route. Admins create employee accounts with an initial
password; employees change their own password in My Profile.

### Attendance offline behavior

Check-ins are queued in localStorage when the API is unreachable and drained
on reconnect; selfie uploads retry with backoff (7-day local queue).

### Legacy tooling (kept for provenance, not used in deployments)

- `scripts/migrate-from-pb/` — one-off historical migration from the upstream
  Supabase/OpenHR app. The npm aliases were removed; run the files directly if
  you ever need them.
- `scripts/generate-*.mjs` (sitemap/feed/llms) — generators for a removed
  public-content/blog system. Their npm scripts were removed; they are not part
  of the HR app build.
