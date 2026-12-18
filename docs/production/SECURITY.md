# Security guide — Grace Wood Industry HR

Threat model in one line: an internal HR system holding attendance selfies,
GPS pings, salaries and leave records, reachable from the public internet only
through HTTPS, with a single-tenant Postgres database and no third-party
services. The main risks are exposed secrets, weak bootstrap credentials,
unpatched dependencies and account hygiene.

Related: [DEPLOYMENT.md](DEPLOYMENT.md), [OPERATIONS.md](OPERATIONS.md),
[ENVIRONMENT.md](ENVIRONMENT.md).

## 1. Secrets

| Secret | Where | Rules |
|---|---|---|
| `JWT_SECRET` | `/opt/fieldmark/.env` (0600, root) | REQUIRED in production; 32+ random bytes (`openssl rand -hex 32`); server refuses to boot in `NODE_ENV=production` without it or with the public dev default. Rotating it logs every user out and invalidates refresh tokens. |
| `POSTGRES_PASSWORD` | same | REQUIRED by compose (no fallback); 24+ random bytes; only reachable inside the compose network. |
| `SEED_ADMIN_PASSWORD` | same | used only when the DB is empty; set a generated value before first boot, and rotate it after first login. |
| `VPS_SSH_KEY`, `VPS_HOST`, `VPS_USER` | GitHub repo secrets | deploy key is dedicated, key-only SSH; never commit it. |
| `ACME_EMAIL` | server .env | optional, not sensitive. |

Rules enforced by the repo: `.env` is git-ignored and docker-ignored; the
production server refuses dev JWT defaults; `.env.example` contains only
placeholders. `.env.docker` was retired because it carried obsolete
OpenHR/Supabase placeholder keys.

Generate secrets with `npm run secrets` (or
`bash scripts/generate-secrets.sh`) — values are written to `.env` and
never printed. Read the generated admin password on the server only:
`sed -n 's/^SEED_ADMIN_PASSWORD=//p' /opt/fieldmark/.env`.

**Leak response:** rotate `JWT_SECRET` (invalidates all sessions), rotate
`POSTGRES_PASSWORD` and update the volume with `ALTER USER` inside db, remove
the leaked copy from the host, and audit `audit_logs` / Caddy access logs for
suspicious activity.

## 2. TLS

- Caddy obtains/renews Let's Encrypt certificates automatically.
- Encrypt-only: port 80 serves the ACME challenge and redirects to HTTPS.
- TLS 1.2+ enforced in `deploy/Caddyfile`; HTTP/2 and HTTP/3 enabled.
- HSTS: `max-age=31536000; includeSubDomains`. Remove `includeSubDomains` if other
  subdomains of the same apex are not HTTPS-only.
- Certificates live in the `caddy_data` volume; back it up or let Caddy re-issue.
- The app container is bound to `127.0.0.1:8080` and is never exposed directly.

## 3. Security headers (set at the edge by Caddy)

```
Strict-Transport-Security: max-age=31536000; includeSubDomains
Content-Security-Policy: default-src 'self'; base-uri 'self'; object-src 'none';
  frame-ancestors 'none'; form-action 'self'; script-src 'self';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:
  https://tile.openstreetmap.org https://*.tile.openstreetmap.org;
  font-src 'self'; connect-src 'self'; manifest-src 'self';
  worker-src 'self' blob:; media-src 'self' blob:
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: no-referrer
Permissions-Policy: camera=(self), geolocation=(self), microphone=(), payment=(), usb=()
Server: (removed)
```

CSP notes: the production SPA loads only same-origin scripts, styles, fonts and
images (self-hosted Inter, externalized `/boot.js`, PWA service worker,
no third-party font/CDN calls) — except the duty-trail map
(`src/components/attendance/TrailMap.tsx`), which loads tiles from the
OpenStreetMap standard tile hosts. `img-src` therefore allows only
`https://tile.openstreetmap.org` plus the legacy `https://*.tile.openstreetmap.org`
Leaflet subdomains. `style-src 'unsafe-inline'` is required for React inline
styles and the static boot screen; `img-src data: blob:` covers client-side
selfie previews and PDF export. The page-level `Referrer-Policy: no-referrer`
stays strict; the Leaflet tile layer sets
`referrerPolicy: 'strict-origin-when-cross-origin'` on its own images because
OSM rejects tile requests that omit the Referer (origin only, no path). The CSP
lives in `server/src/csp.ts` and in `deploy/Caddyfile` — change both. If you
change the frontend (new CDN, analytics, fonts), update the CSP in the same PR
— do not relax `script-src` without a written reason.

The Express API also sends `X-Content-Type-Options`, `X-Frame-Options` and
`Referrer-Policy` as defense in depth.

## 4. Rate limiting and abuse

- Login and refresh endpoints are rate-limited in the API (per-IP window,
  429 on excess) — no Caddy plugin needed.
- JSON bodies are capped at 2 MB (`express.json`) and uploads at 10 MB
  (multer), with an image-extension/type whitelist. Caddy rejects bodies over
  12 MB before they reach Node.
- Caddy has no built-in rate-limit module; for brute-force protection beyond
  the app's own limiter use `ufw` + `fail2ban` on SSH and monitor 429s in the
  Caddy access log.
- Uploaded files are served with `nosniff`; selfies are private (auth/token
  gated) and never exposed by the public `/files/` routes; SVG uploads are
  rejected to prevent stored XSS.
- SQL access is parameterized throughout the API; CSV exports neutralize
  formula-injection prefixes.

## 5. Firewall / network

- Host firewall: **22/tcp, 80/tcp, 443/tcp only** (`deploy/bootstrap.sh`
  installs these and removes any legacy 8080 rule).
- Postgres has no published port. App port is loopback-only.
- SSH: key-only (no password auth), dedicated deploy key; disable root SSH
  login or move it behind a bastion if your policy requires it.
- Verify: `ufw status numbered` and
  `ss -ltnp | grep -E ':(22|80|443|8080)'` (8080 must be `127.0.0.1` only).

## 6. Account hygiene

Production starts from a seeded bootstrap admin. Do this before real staff data:

1. Sign in as the seeded admin over HTTPS and change the password
   (My Profile), or from an operator shell:
   `node scripts/production/rotate-admin-password.mjs admin@example.com --yes`
   (prompts for the password if `--stdin`/`FM_NEW_PASSWORD` are not set; never logs it).
2. Remove demo accounts — the E2E suite uses `%@gw.demo` accounts, which must
   never exist on a production database:

```bash
# dry run first (transaction is rolled back, nothing changes)
DATABASE_URL=... node scripts/production/remove-demo-accounts.mjs
# commit
DATABASE_URL=... node scripts/production/remove-demo-accounts.mjs --apply
```

   The script refuses to run if it would delete the last ADMIN; cascade removes
   the demo users' attendance/pings/notifications and revoked-token rows.
3. Create real accounts through the admin console (employees get an initial
   password and are prompted to change it). One ADMIN minimum; do not share it.
4. Offboard promptly: deactivating/offboarding a user blocks future logins.
   Existing JWTs remain valid until they expire — for an immediate cut-off
   rotate `JWT_SECRET` (logs everyone out) or shorten
   `JWT_ACCESS_TTL`/`JWT_REFRESH_TTL`.
5. Password changes do **not** revoke already-issued tokens (stateless JWTs);
   `revoked_tokens` handles explicit logout/refresh rotation only.

## 7. Dependencies and builds

- CI runs typecheck + tests + a production build on every PR; image builds use
  `npm ci` against committed lockfiles and a pinned Node LTS base image.
- `npm audit --omit=dev` runs informationally in CI (advisories do not fail
  PRs). Review monthly and upgrade with a tested release.
- The runtime image contains no build toolchain (no TypeScript/tsx/dev deps) and
  runs as the unprivileged `node` user with tini as PID 1.
- Reproducibility: pin the base image by digest
  (`FROM node:22-alpine@sha256:...`) for bit-for-bit builds.

## 8. Container hardening (production compose)

- `read_only: true` root filesystem for app and caddy, with `/tmp` on tmpfs.
- `cap_drop: ALL` (caddy re-adds only `NET_BIND_SERVICE`).
- `no-new-privileges:true`, CPU/memory limits, bounded JSON logs.
- Postgres is not hardened the same way (official image behaviour, needs
  writable volume); it is not reachable from outside the compose network.

## 9. Mobile / Android build

The Capacitor Android wrapper points at the production HTTPS origin. The
Android manifest is hardened: no cleartext traffic, `allowBackup=false` (so
attendance/selfie data is not extracted via device backups), and no
`RECORD_AUDIO` permission (camera/geolocation only, matching the web app's
Permissions-Policy). Release builds must be signed with a private keystore
that is never committed.

## 10. Incident basics

1. **Contain**: stop public exposure (`docker compose ... stop caddy` or
   `ufw deny 443`), keep SSH access.
2. **Preserve evidence**: copy Caddy access logs and app logs off the box
   (`docker compose logs > incident-<date>.log`), do not wipe volumes.
3. **Assess**: what data lives in `profiles`, `attendance`, `leaves`,
   `audit_logs` and the `appdata` volume (selfies/avatars); check `audit_logs`
   for unexpected writes.
4. **Recover**: restore the last known-good backup with `restore.sh`, rotate
   all secrets (JWT, Postgres, SSH, GitHub deploy secrets), redeploy from a
   reviewed commit.
5. **Learn**: rotate the exposed credential, add the missing check to
   OPERATIONS.md monitoring, and update this document in the same PR.

## 11. Reporting

This is an internal application; security issues should be reported straight to
the maintainers (do not open a public issue in the repo). Include the affected
endpoint, a reproduction and the impact (data category + role required).
