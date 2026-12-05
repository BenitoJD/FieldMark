# FieldMark / Grace Wood Industry HR — Production Readiness Report

**Date:** 2026-12-01 · **Verdict: CONDITIONAL GO** — the application, security posture, deployment assets and runbooks are production-ready; go-live is gated only on the infrastructure/secret steps in §6 (VPS, DNS/TLS, real secrets, demo-account cleanup, backup destination).

---

## 1. What was done in this production pass

### Frontend / PWA
- **Strict Content-Security-Policy compatibility:** removed every inline script from `index.html` (moved dark-mode pre-boot + PWA install-prompt capture to an external `/boot.js`), removed the PWA-injected inline registration (single registration path via `useRegisterSW`), and self-hosted **Inter** (`/fonts/*.woff2`) so there are **no third-party origins** in the production bundle.
- **API origin is build-safe:** production builds now default to **same-origin** via a build-time `__API_URL__` constant (a developer `.env` can no longer leak `localhost:8080` into a shipped bundle); split-origin deploys must pass `VITE_API_URL` explicitly. Verified: `dist/assets/*.js` contains no localhost/external URLs.
- **Private media not cached:** service worker now serves `/api/uploads/*` (selfies/avatars) NetworkOnly, and **logout purges cached API responses/user files** from Cache Storage (shared-device privacy).
- **Dark-mode accessibility:** fixed the dark theme's contrast (was 1172 axe violations across pages) with a dark token/surface/badge remap; plus a mobile-only icon button (`Mark Absent`) got an accessible name. Result: **axe WCAG 2 A/AA = 0 violations in light, dark and 390×844 mobile** (18 page/role loads).
- **PWA:** single service-worker registration, offline app shell verified, update prompt flow retained; robots/noindex for an internal tool.
- **Android:** manifest hardened (no cleartext traffic, `allowBackup=false`, unnecessary RECORD_AUDIO removed), `androidScheme: https`, `@capacitor/filesystem` added, and a **debug APK builds successfully** with the final web assets.

### Server / security / operations
- **Fail-closed production config:** production requires a real `JWT_SECRET` (public dev default rejected), `DATABASE_URL` validated, typed/validated env parsing, production CORS defaults to same-origin.
- **Security headers:** strict CSP (`script-src 'self'`, no inline/eval; `style-src 'self' 'unsafe-inline'`; `connect-src 'self'` + optional `CSP_CONNECT_SRC`; `frame-ancestors 'none'`), HSTS behind TLS proxy, Permissions-Policy, COOP, `X-Robots-Tag: noindex`, correct cache policy (immutable assets, no-store API, no-cache HTML).
- **Rate limiting:** global per-IP budget plus stricter auth and upload buckets, `429 + Retry-After`, health probes exempt.
- **Observability:** structured JSON request logs with `X-Request-Id` echo, 5xx logged server-side only, `/api/health` (liveness) + `/api/ready` (DB readiness with latency), app version/uptime.
- **Graceful shutdown:** SIGTERM stops cron, drains HTTP, ends the pool, exits 0 (watchdog force-exit for hung requests); unhandled rejection/exception handling.
- **Data hardening:** DB pool limits/timeouts, optional TLS (`DATABASE_SSL`), statement timeout, upload magic-byte validation (fake PNG rejected, no orphan file), idempotent retention jobs for `audit_logs` (730d) and `location_pings` (365d), cron overlap guards + jitter, boot warnings for default admin password and demo accounts.
- **Session stability fix found during the production sweep:** single-use refresh-token rotation caused random logouts when several client refresh paths raced (timer + 401 retry + multiple tabs) — refresh tokens are now stable for their lifetime and logout still revokes access+refresh (verified: 3 concurrent refreshes → 3 × 200; reuse after logout → 401).
- **Review workflow fixes found during verification:** non-admin roles can read `review_config` (correct competency set — previously silent fallback to wrong competencies), and employees can now start their own self-assessment on an open cycle (was a silent 403), with visible success/error toasts.
- **Repo hygiene:** untracked PII media (`server/data` avatars/selfies) and added to `.gitignore`; removed stale `.env.docker`/Supabase-era `nginx.conf`; replaced the Supabase secret generator; removed stale npm scripts; production npm deps have **no high/critical vulnerabilities**.

### Deployment / CI / runbooks
- **Dockerfile:** 3-stage, `npm ci`, node:22-alpine, non-root `node` user, tini PID1, HEALTHCHECK on `/api/ready` (fallback health), `chmod -R a+rX` on build output (fixed a 0600 `boot.js` image bug), init.sql copied, `STOPSIGNAL SIGTERM`.
- **Compose:** dev/prod compose hardened — required DB password, app bound to `127.0.0.1:8080` in prod, cap_drop, read-only FS + tmpfs, CPU/memory limits, log rotation, healthchecks; Caddy HTTPS profile with TLS 1.2+, HSTS, CSP, compression, body limits, rotated JSON access logs.
- **CI/CD:** CI runs typecheck + tests **plus production SPA/server builds with output assertions**; release workflow builds/pushes the image, ships deploy assets, runs a restore drill, and post-deploy health-checks both local `/api/ready` and public HTTPS; deploy jobs skip cleanly until `VPS_*` secrets exist.
- **Backups/restore:** timestamped, checksummed, manifest-verified backup (DB + uploads, 14-day retention, flock, docker+local backends) and a restore script + **restore drill executed successfully** (14/14 tables, row counts verified, scratch DB dropped); systemd timer example included.
- **Docs:** `docs/production/{DEPLOYMENT,OPERATIONS,SECURITY,ENVIRONMENT}.md`, updated README/deploy README, complete `.env.example`, scripts for `remove-demo-accounts`, `rotate-admin-password`, `generate-secrets`, `restore-drill`.

---

## 2. Verification matrix (all re-run on the final code)

| Area | Result | Evidence |
|---|---|---|
| TypeScript — client + server | **clean** | `tsc --noEmit` both |
| Unit tests | **95/95 pass** (9 files) | `npm run test:run` |
| Production SPA build | **pass** — 63 precache entries, no inline scripts, no external origins | `vite build` |
| Server build | **pass** — includes `dist/db/init.sql` | `cd server && npm run build` |
| Production config (own `NODE_ENV=production` instance, final code) | **25/25 pass** — CSP/headers/HSTS/cache, health+ready, strict-CSP page+guide load, upload magic bytes, rate limit 429, SIGTERM exit 0 | `data/production-readiness/prod-config-verification.json` |
| Independent review chain (HR cycle → employee self-assessment → manager review → HR finalize) | **PASS end-to-end (UI + DB)** — all statuses/timestamps/ratings persisted; UI reflects finalization | `data/prod-verify/`, `screenshots/prod-verify/` |
| Review-workflow fixes re-check | **6/6 pass** — correct competency set, employee self-start → DRAFT, no 403 | root re-verification |
| Full button sweep, 4 roles, production build | **489 clicks** (admin 211, HR 190, manager 44, employee 44) across 34 route/role combinations — **488 clean**, 1 recorded 401 during the admin settings sweep that was traced to the old single-use refresh-token rotation racing the sweep's burst requests (fixed: refresh tokens no longer rotate on use — see §1; concurrent-refresh re-test now 3/3 200 with logout still 401). Admin sign-out check reported false only because that 401 had already ended the session. DB restored to baseline after the sweep. | `data/production-readiness/final-sweep-4-roles.json` |
| Accessibility (axe WCAG 2 A/AA) | **0 violations** light, dark, mobile (admin+employee, 18 page/role loads) | `data/production-readiness/axe-dark-mobile.json` |
| Production-build smoke (4 roles, all routes) | **PASS** — 4/4 logins, 42/42 route loads, 0 page errors, 0 HTTP/console errors; PWA SW registers + offline shell | prod-verify report |
| API fix/security regression suite (re-run on final server) | **23/23 pass** | `data/production-readiness/` (API script output) |
| API security spot checks | **27/27 pass** — unauth 401, role 403, forged/alg-none JWT 401, selfie privacy, traversal, upload validation, CORS | prod-verify report |
| Dependency audit (production deps) | **0 high / 0 critical** | `npm audit --omit=dev` root+server |
| Database state after all testing | restored to seeded baseline (8 profiles, 147 attendance, 6 leaves, 2 announcements, 3 teams, 17 notifications, 0 cycles/reviews, 9 settings) | psql + pre-sweep snapshot restore |
| Android | debug APK builds with final assets + hardened manifest | `android/app/build/outputs/apk/debug/app-debug.apk` |
| Deployment assets | Dockerfile assertions, `bash -n` scripts, `node --check` scripts, PyYAML parse of 2 workflows + 2 compose files, docs/env coverage | validation run |

---

## 3. Go-live prerequisites (must do on the real server)

1. **Provision** a small VPS (2 vCPU / 4 GB), Ubuntu 22.04+, open only 22/80/443 (bootstrap script does this).
2. **DNS**: point the HR hostname (e.g. `hr.yourdomain.com`) at the server.
3. **Secrets**: `cp .env.example .env`, run `npm run secrets` (generates JWT + Postgres password, mode 600). Never reuse the example values.
4. **Deploy**: follow `docs/production/DEPLOYMENT.md` — CI builds the image, deploy job pins `IMAGE_TAG`, Caddy profile issues TLS automatically.
5. **Account hygiene (required):**
   - `npm run prod:rotate-admin-password -- --email admin@… ` (or set a strong `SEED_ADMIN_PASSWORD` before first seed) — the seed default `gracewood123` is **not** acceptable in production.
   - `npm run prod:remove-demo-accounts` (dry-run first) to delete the `@gw.demo` demo accounts; the script refuses to remove the last ADMIN.
6. **Backups**: configure the systemd timer (`deploy/systemd/fieldmark-backup.timer`) and copy backups off-server (documented, not automated).
7. **Monitoring**: add an uptime check on `https://DOMAIN/api/health` (liveness) and `/api/ready` (DB readiness); alert on 5xx rate from the JSON logs.
8. **Post-deploy smoke**: log in as the real admin, run one attendance check-in on a phone, one leave request, one report export, and confirm `https://DOMAIN/api/ready` is green.
9. **Change the seeded admin email** away from `admin@gracewood.example` if that address is not real.

---

## 4. Known limitations / residual risks

1. **No Docker daemon / VPS in this environment** — Dockerfile/compose/Caddy were validated statically and the app was run as a compiled production instance locally; the first real `docker build`/`compose up` and TLS issuance must be verified on the server/CI.
2. **Single instance only** — cron and rate limits are in-process; do not scale the app container horizontally without moving cron to a worker and rate limiting to a shared store (documented in OPERATIONS.md).
3. **Backups are on-server by default**; off-site copy is documented but not automated. `.env` is included in backups (mode 600) — protect backup storage accordingly.
4. **Default seeded credentials / demo accounts** exist in the current local database (not production data); production must run the account-hygiene steps in §3. The server logs a warning at boot if they are still present.
5. **Android release signing/Play Store packaging** is out of scope; the debug APK validates the build, not a signed release.
6. **Performance at scale** was not load-tested; 30s DB statement timeout may need raising for very large report exports (documented).
7. Browser coverage for this pass was Chromium (desktop + mobile emulation); Safari/Firefox smoke is recommended on real devices.
8. `TRUST_PROXY=1` assumes exactly one reverse proxy (Caddy); never expose the app port publicly without it.

---

## 5. Rollback

- **App:** pin `IMAGE_TAG` in `/opt/fieldmark/.env` to the previous image tag and `docker compose -f docker-compose.prod.yml up -d` (documented in deploy/README + DEPLOYMENT.md).
- **Database:** restore the matching backup with `deploy/restore.sh` (checksum + row-count verification built in).
- **Emergency:** keep the previous image on GHCR; health checks gate the deploy job.

---

## 6. Evidence index

- `gui-test-screenshots/e2e-2026-12-01/E2E-TEST-REPORT.md` — original end-to-end test report
- `gui-test-screenshots/e2e-2026-12-01/FIXES-2026-12-01.md` — fix-pass report
- `gui-test-screenshots/e2e-2026-12-01/data/prod-verify/` — independent verification JSON + screenshots
- `gui-test-screenshots/e2e-2026-12-01/data/production-readiness/` — production config verification, dark/mobile axe, final sweep
- `docs/production/` — deployment, operations, security, environment reference
- `deploy/` — compose/Caddy/backup/restore/bootstrap/systemd assets