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
cp .env.example .env      # set JWT_SECRET (required)
docker compose up -d --build
docker compose exec app node server-dist/db/seed.js   # first run only
```

Open `http://localhost:8080` and sign in with the seeded admin:

- email `admin@gracewood.example` (override with `SEED_ADMIN_EMAIL`)
- password `gracewood123` (override with `SEED_ADMIN_PASSWORD`) — change it
  after first login (My Profile → change password).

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

### Roles

`ADMIN | HR | MANAGER | TEAM_LEAD | MANAGEMENT | EMPLOYEE` — enforced
server-side on every route. Admins create employee accounts with an initial
password; employees change their own password in My Profile.

### Attendance offline behavior

Check-ins are queued in localStorage when the API is unreachable and drained
on reconnect; selfie uploads retry with backoff (7-day local queue).

## License

MIT — derived from [OpenHRApp](https://github.com/mimnets/OpenHRApp) (MIT),
rebranded and re-architected for Grace Wood Industry. See `LICENSE`.
