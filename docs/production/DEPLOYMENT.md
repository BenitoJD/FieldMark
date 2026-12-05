# Deployment runbook — Grace Wood Industry HR

Production runs on a single Linux VPS with Docker Compose: PostgreSQL + the
app container (Express API serving the built React SPA) + optional Caddy for
public HTTPS. Images are built by GitHub Actions and pulled from GHCR — the
server never builds anything.

```
git push origin main
  -> CI: typecheck + tests + production build (ci.yml)
  -> image: docker build linux/amd64 -> ghcr.io/benitojd/fieldmark:<sha> (+ :latest)
  -> deploy: scp runtime files -> pull -> restart -> health checks -> backup cron
```

Related docs: [OPERATIONS.md](OPERATIONS.md) (day-2), [SECURITY.md](SECURITY.md)
(hardening), [ENVIRONMENT.md](ENVIRONMENT.md) (every env var),
[deploy/README.md](../../deploy/README.md) (VPS + SSH specifics).

---

## 0. Prerequisites

| What | Requirement |
|---|---|
| Server | Ubuntu 22.04/24.04, 1 vCPU / 1 GB RAM minimum (2 GB swap is installed), 20 GB disk |
| DNS | a hostname with an `A` record pointing at the server (free `<ip>.sslip.io` works) |
| GitHub | the repo with Actions enabled; admin rights to add repo secrets |
| Local | `ssh`, `openssl`, `git` |

Firewall stays closed except **22/tcp, 80/tcp, 443/tcp** — the app port is
loopback-bound and must never be exposed directly.

## 1. One-time server bootstrap

From your Mac, in `deploy/`:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/fieldmark_deploy -N "" -C "fieldmark-deploy"
cat bootstrap.sh | ssh root@SERVER_IP 'bash -s --' "$(cat ~/.ssh/fieldmark_deploy.pub)"
```

`bootstrap.sh` installs Docker + compose plugin, adds 2 GB swap, configures
`ufw` (22/80/443 only, removes a legacy 8080 rule), authorizes the deploy key,
creates `/opt/fieldmark/` and generates `/opt/fieldmark/.env` with strong random
`JWT_SECRET`, `POSTGRES_PASSWORD` and `SEED_ADMIN_PASSWORD`. Idempotent — it
never overwrites an existing `.env`.

Read the generated bootstrap admin password **on the server** (never printed to
the SSH log):

```bash
sed -n 's/^SEED_ADMIN_PASSWORD=//p' /opt/fieldmark/.env
```

## 2. DNS

Point a hostname at the server IP. Options, cheapest first:

1. **sslip.io (free, no domain purchase)** — `<SERVER_IP>.sslip.io` already
   resolves to the server; Let's Encrypt issues a valid certificate for it.
2. **Own domain** — `A` record `hr.example.com -> SERVER_IP`.
3. **DuckDNS (free subdomain)** — create `yourname.duckdns.org`, point its A
   record at the server.

Verify before enabling TLS: `dig +short hr.example.com` must return the IP.

## 3. GitHub repository secrets

Settings -> Secrets and variables -> Actions -> **New repository secret**:

| Secret | Required | Value |
|---|---|---|
| `VPS_HOST` | yes | server IP / hostname |
| `VPS_USER` | yes | `root` |
| `VPS_SSH_KEY` | yes | full private key of `~/.ssh/fieldmark_deploy` (BEGIN/END lines included) |
| `DOMAIN` | recommended once TLS is on | public hostname, used for the post-deploy HTTPS health check |

Until the three `VPS_*` secrets exist, pushes build and publish the image but
skip the deploy job (pipeline stays green).

## 4. First deploy

```bash
git push origin main
```

Watch **Actions -> Release & Deploy**. The deploy job copies
`docker-compose.prod.yml`, `Caddyfile`, `backup.sh`, `restore.sh` and
`restore-drill.sh` to `/opt/fieldmark/`, pins `IMAGE_TAG` in `.env`, pulls the
image, recreates containers, then:

1. health-checks `http://127.0.0.1:8080/api/ready` (falls back to
   `/api/health`) with retries — fails the job if the app never comes up;
2. if `DOMAIN` is set, retries `https://$DOMAIN/api/health` through Caddy;
3. (re-)installs the 02:00 nightly backup cron entry.

The first boot creates the schema and seeds an empty database (org, admin,
defaults) — there is **no manual seed step**.

## 5. Enable HTTPS (required before real use)

Phone cameras and GPS only work on secure origins, so TLS is mandatory before
anyone uses the app on a phone.

```bash
ssh root@SERVER_IP
cd /opt/fieldmark
echo 'DOMAIN=hr.example.com' >> .env          # or <ip>.sslip.io
# optional: echo 'ACME_EMAIL=ops@example.com' >> .env
docker compose -f docker-compose.prod.yml --profile https up -d
docker logs -f fieldmark-caddy-1             # watch certificate issuance
```

Then verify from your Mac:

```bash
curl -fsS https://hr.example.com/api/health          # {"ok":true,...}
curl -fsS -o /dev/null -w '%{http_code}\n' https://hr.example.com/   # 200
curl -sI https://hr.example.com/ | grep -Ei 'strict-transport|content-security|x-content-type|permissions-policy|referrer|server'
```

The app container stays bound to `127.0.0.1:8080` — `http://SERVER_IP:8080`
is unreachable from outside. All traffic goes through Caddy (port 80 only
redirects to HTTPS).

### Verification checklist (production go-live)

- [ ] `ufw status` shows only 22/80/443
- [ ] `docker compose -f docker-compose.prod.yml ps`: db + app (+ caddy) healthy
- [ ] `curl -fsS https://DOMAIN/api/health` -> `{"ok":true,...}`
- [ ] security headers present (HSTS, CSP, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, no `Server@@BT@
- [ ] login works over HTTPS; a selfie check-in works from a phone
- [ ] `ls /opt/fieldmark/backups/@
- [ ] `crontab -l | grep backup.sh` shows the nightly entry
- [ ] bootstrap admin password replaced (rotate-admin-password / in-app My Profile)
- [ ] demo `%@gw.demo` accounts removed if they exist
- [ ] `bash /opt/fieldmark/restore-drill.sh --docker` passes

## 6. Upgrades

Automatic on every push to `main`. Manual upgrade:

```bash
cd /opt/fieldmark
sed -i '/^IMAGE_TAG=/d' .env
echo 'IMAGE_TAG=ghcr.io/benitojd/fieldmark:latest' >> .env
docker compose -f docker-compose.prod.yml pull app
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml ps
curl -fsS http://127.0.0.1:8080/api/health
```

Schema changes are applied idempotently at boot (`initSchema()` runs the
consolidated `init.sql`), so upgrades do not need a manual migration step.

**Take a backup before a manual upgrade** if the release touches data:
`bash /opt/fieldmark/backup.sh`.

## 7. Rollback

Every release is tagged with the commit SHA. Pin a previous tag (or
`:latest`) and recreate:

```bash
cd /opt/fieldmark
PREV=ghcr.io/benitojd/fieldmark:<previous-sha>
sed -i '/^IMAGE_TAG=/d' .env && echo "IMAGE_TAG=$PREV" >> .env
docker compose -f docker-compose.prod.yml pull app
docker compose -f docker-compose.prod.yml up -d
curl -fsS http://127.0.0.1:8080/api/health
```

If the rollback also needs the database state from that release, restore the
matching backup folder — `bash /opt/fieldmark/restore.sh /opt/fieldmark/backups/<stamp>`
(see OPERATIONS.md). Prefer rolling forward when only code changed.

## 8. Local / development

```bash
cp .env.example .env        # set JWT_SECRET + POSTGRES_PASSWORD (or: npm run secrets)
docker compose up -d --build
open http://127.0.0.1:8080
```

The root `docker-compose.yml` is the local stack (app port published on
`APP_PORT` so a phone on the LAN can test the PWA). Production uses
`deploy/docker-compose.prod.yml` — do not mix them on the same host.

## 9. Troubleshooting

| Symptom | Check |
|---|---|
| deploy job skipped | `VPS_*` secrets missing |
| app unhealthy after deploy | `docker compose -f /opt/fieldmark/docker-compose.prod.yml logs --tail=200 app` |
| 502 from Caddy | app container down/unhealthy, or @`DOMAIN` changed without restarting caddy |
| certificate not issued | DNS not pointing at server, ports 80/443 blocked, `docker logs fieldmark-caddy-1` |
| database auth errors | `POSTGRES_PASSWORD` changed after the volume was initialized — restore the matching `.env` or reset the DB password inside Postgres |
| "JWT_SECRET is set to the public development default" | production refuses demo secrets — generate a real one |
