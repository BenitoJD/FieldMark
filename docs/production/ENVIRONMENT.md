# Environment variables — Grace Wood Industry HR

Single source of truth for every runtime knob. Copy
[.env.example](../../.env.example) to `.env` and edit; Docker Compose passes
these values into the app container, and the API reads them from `process.env`.
On the server the file lives at `/opt/fieldmark/.env` (0600, root-owned,
git-ignored and docker-ignored).

Legend: **R** = REQUIRED (stack refuses to start without it) ·
**D** = has a safe default (set explicitly in production) · **O** = optional.

## Application / auth

| Variable | R/D/O | Default | Description |
|---|---|---|---|
| `NODE_ENV` | D | `production` in the image | Enables production safety checks (JWT secret refusal, CORS default). Never set to `development` on the server. |
| `PORT` | D | `8080` | Container port the API listens on. Keep 8080; change both the compose mapping and healthcheck if changed. |
| `JWT_SECRET` | **R** in production | — (dev-only public fallback; refused in production) | Signs access + refresh JWTs. 32+ random bytes: `openssl rand -hex 32`. Rotating it invalidates all sessions. |
| `JWT_ACCESS_TTL` | D | `15m` | Access-token lifetime (`15m@@BT@, `1h@@BT@, `900s` …). |
| `JWT_REFRESH_TTL` | D | `30d` | Refresh-token lifetime; effectively the session length. |
| `SEED_ADMIN_EMAIL` | D | `admin@gracewood.example` | Bootstrap admin created only when the database is empty. |
| `SEED_ADMIN_PASSWORD` | D (rotate!) | `gracewood123` fallback | Initial password for the bootstrap admin. Set a generated value before first boot and change it after first login. Ignored once any org exists. |
| `ORG_NAME` | D | `Grace Wood Industry` | Organization name written by the seed. |
| `CORS_ORIGINS` | O | empty (production: no cross-origin) | Comma-separated allowed browser origins, e.g. `https://localhost` for the Capacitor Android app (WebView origin). Empty is correct when only the same-origin SPA is used; production deployments that ship the Android app **must** include `https://localhost`. |

## Database

| Variable | R/D/O | Default | Description |
|---|---|---|---|
| `POSTGRES_PASSWORD` | **R** (compose) | — | Password of the Postgres role. `openssl rand -hex 24`. |
| `POSTGRES_USER` | D | `gracewood` | Postgres role name. |
| `POSTGRES_DB` | D | `gracewood_hr` | Database name. |
| `DATABASE_URL` | D (built by compose) | compose: internal `postgres://…@db:5432/…`; server default `postgres://gracewood:gracewood@localhost:5432/gracewood_hr` | Connection string. Compose builds it from `POSTGRES_*`; set it explicitly when running the API outside Docker (`npm run dev@@BT@, `npm run seed@@BT@, account scripts). |
| `DATABASE_SSL` | O | `false` | `true` only when Postgres requires TLS (managed database). Pair with `sslmode=require`/`verify-full` in `DATABASE_URL`. Leave false on the private compose network. |
| `TRUST_PROXY` | D | `1` | Reverse-proxy hops to trust for `X-Forwarded-*`. `1` = Caddy directly in front. `false`/`0` only when exposed with no proxy. Needed so minted selfie URLs are https. |

## Network / ports (compose-level)

| Variable | R/D/O | Default | Description |
|---|---|---|---|
| `APP_PORT` | O | `8080` | Root `docker-compose.yml` (local stack) host port for the app. |
| `APP_BIND` | O | `127.0.0.1:8080` (prod) | `deploy/docker-compose.prod.yml` host bind for the app. Loopback-only by default; Caddy is the public entry point. Set `0.0.0.0:8080` only for a temporary pre-TLS bootstrap, then revert. |
| `DOMAIN` | **R** with `--profile https` | — | Public hostname Caddy serves and gets a certificate for. Must resolve to the server (A record). |
| `ACME_EMAIL` | O | empty | Contact email for Let's Encrypt expiry notices. Optional; Caddy works without it. |

## Storage / runtime paths (image defaults)

| Variable | R/D/O | Default | Description |
|---|---|---|---|
| `DATA_DIR` | D | `/app/data` (image) / `server/data` (local) | Where uploads live (selfies private, avatars/logos public). The compose volume `appdata` is mounted here. |
| `STATIC_DIR` | D | `/app/dist` (image) | Built SPA directory the API serves. |
| `IMAGE_TAG` | D | `ghcr.io/benitojd/fieldmark:latest` | Image the production compose pulls. Pinned per release by the deploy job; change to roll back. |
| `VITE_API_URL` | O, **build-time** | empty (same-origin) | API origin baked into the SPA. Empty for the single-container deployment; set for split-origin/dev builds. **The Android APK must be built with the public API origin** — an empty value makes the installed app call `https://localhost`. |
| `RELEASES_DIR` | D | `$DATA_DIR/releases` | Published Android releases (`android.json` + signed APK) served by `/api/app/release` and `/downloads/android/*`. Compose bind-mounts `./releases` here read-only. |

## Auto-updater / build provenance

| Variable | R/D/O | Default | Description |
|---|---|---|---|
| `APP_VERSION` | D | from `version.json` | Version reported by `/api/health`, `/api/ready` and `GET /api/app/release`. CI passes the `version.json` value into the image. |
| `GIT_SHA` | O | empty | Commit SHA of the deployed image; exposed as `build` in health responses and as the web build id in the release manifest. |
| `BUILD_TIME` | O | empty | ISO build timestamp reported in the release manifest. |

## Deploy / backup tooling (shell, not app)

| Variable | Default | Used by | Description |
|---|---|---|---|
| `FIELDMARK_DIR` | `/opt/fieldmark` | `deploy/*.sh` | Server install directory (compose file, `.env`, `backups/`). |
| `COMPOSE_FILE` | `docker-compose.prod.yml` | backup/restore/drill | Compose file name inside `FIELDMARK_DIR`. |
| `KEEP` | `14` | `backup.sh` | Number of timestamped backup folders retained (one per night). |
| `BACKUP_BACKEND` | `auto` | `backup.sh` | `docker` (compose exec + volume) or `local` (pg_dump + `DATA_DIR` tar). Auto-detects Docker. |
| `FORCE` | `0` | `restore.sh` | `FORCE=1` skips the interactive "type restore" confirmation. |
| `HEALTH_URL` | `http://127.0.0.1:8080/api/health` | `restore.sh` | Post-restore health probe. |
| `ENV_FILE` | repo `.env` | `scripts/generate-secrets.sh` | Target file for generated secrets. |

## Account-hygiene scripts

| Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` or `--url` | `.env` lookup | Connection for `remove-demo-accounts.mjs` and `rotate-admin-password.mjs`. |
| `FM_NEW_PASSWORD` | — | Non-interactive new password for `rotate-admin-password.mjs` (prefer `--stdin`; the value is never logged). |

## Behaviour notes

- Variables are read at **container start**, not per request: after editing
  `.env` recreate the affected service
  (`docker compose -f docker-compose.prod.yml up -d --force-recreate app`).
- `VITE_*` variables are baked into the SPA at **build time** (Docker build
  arg / `npm run build`); changing them requires a new image.
- Production fails closed: a missing `JWT_SECRET` or the public development
  default aborts startup with a clear error (see `server/src/env.ts`).
- `.env` is git-ignored, docker-ignored, and must stay `0600` on the server.
  Backups include a copy (`backups/<stamp>/env`, also `0600`).

## Server runtime tuning (added with prod-server hardening)

All optional; the defaults below are the code defaults in
`server/src/env.ts`. Set them in `/opt/fieldmark/.env` only when you need
to override.

| Variable | Default | Description |
|---|---|---|
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | `true` | When `DATABASE_SSL=true`, verify the Postgres server certificate. Set `false` only for a managed DB with a self-signed/private CA (documented risk). |
| `DB_POOL_MAX` | `10` | Maximum Postgres pool connections per app instance. Lower for a tiny VPS; raise with `db` container memory/`max_connections`. |
| `DB_IDLE_TIMEOUT_MS` | `30000` | Close idle pool clients after this many ms. |
| `DB_CONNECTION_TIMEOUT_MS` | `10000` | Fail fast when Postgres is unreachable (connect timeout). |
| `DB_STATEMENT_TIMEOUT_MS` | `30000` | Server-side statement timeout per query; protects the API from runaway reports. |
| `DB_READY_TIMEOUT_MS` | `2000` | Max time `/api/ready` waits for its DB ping before reporting not-ready (keeps Docker healthchecks fast). |
| `SHUTDOWN_TIMEOUT_MS` | `10000` | Graceful-shutdown budget after SIGTERM (stop accepting, drain, close the pool). tini forwards the signal; Docker's 10s default stop timeout applies. |
| `LOG_REQUESTS` | `true` | Log one line per API request (method/path/status/ms, no bodies, no tokens, no query strings). Health/readiness probes and static assets stay quiet. Set `false` only to silence traffic in a demo. |
| `LOG_FILE` | `true` | Mirror every structured log line (requests, boot, shutdown, errors with stacks) to `DATA_DIR/logs/app.log`, rotating at 10 MiB x 5. Docker's json-file logs die with the container on redeploy; this file lives on the persistent `appdata` volume so the trail survives deploys. |
| `RATE_LIMIT_DISABLED` | `false` | Emergency escape hatch for the in-process rate limiter (e.g. a false positive during a demo). Prefer fixing limits over disabling. |
| `RATE_LIMIT_MAX` | `300` | Global per-IP request budget per window. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Global rate-limit window. |
| `AUTH_RATE_LIMIT_MAX` | `10` | Login/refresh attempts per IP per window (brute-force guard). |
| `UPLOAD_RATE_LIMIT_MAX` | `120` | Upload requests per IP per window. A dual-camera punch uses up to four (check-in front + rear, check-out front + rear); raise this if many employees share one office/factory NAT. A per-user budget of 40/min is also applied after authentication. |
| `CSP_CONNECT_SRC` | `'self'` | Value used by the API's CSP `connect-src` when the API (rather than Caddy) serves headers; add origins only if the SPA must call another API. |
| `APP_VERSION` | `package.json version` | Version string shown in logs and the `/api/ready` response; set to the release SHA/tag for traceability. |
| `AUDIT_RETENTION_DAYS` | `730` | Days of `audit_logs` (and its per-table mirrors) to retain in the built-in daily cleanup; 0 disables pruning. Regulatory/policy dependent — agree with HR before changing. |
| `PING_RETENTION_DAYS` | `365` | Days of `location_pings` duty-period trail to retain; 0 disables pruning. Location traces are the most sensitive data — set a retention policy if required. |
| `NOTIFICATION_RETENTION_DAYS` | `365` | Days of in-app notifications to retain; the daily 03:30 job deletes older rows in batches (50k per batch). 0 disables pruning. Read state and muted rows are pruned alike — muting only hides rows, it does not delete them. |
| `BACKUP_STATUS_DIR` | `$DATA_DIR/backups/status` | Where the host backup job writes its small run-status files. The production compose file bind-mounts `./backups` at `$DATA_DIR/backups` read-only so the admin **System Health** page can show backup/restore status. Override only for a non-standard layout. |
| `BACKUP_ALERT_WEBHOOK` | unset | Optional Slack/Discord/ntfy/healthchecks-style webhook; `deploy/backup.sh` POSTs a short message when a nightly run fails. The in-app page is visibility, not paging — pair it with an external monitor/dead-man's switch. |

