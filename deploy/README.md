# Deploying Grace Wood Industry HR (VPS)

> **Canonical runbook:** [docs/production/DEPLOYMENT.md](../docs/production/DEPLOYMENT.md)
> — server prep, DNS, secrets, HTTPS, upgrades and rollback, step by step.
> Day-2 operations: [docs/production/OPERATIONS.md](../docs/production/OPERATIONS.md).
> Hardening: [docs/production/SECURITY.md](../docs/production/SECURITY.md).
> Every env var: [docs/production/ENVIRONMENT.md](../docs/production/ENVIRONMENT.md).

This folder holds the files that run on the server (they are copied there by the
release pipeline):

| File | Purpose |
|---|---|
| `docker-compose.prod.yml` | production stack: Postgres + app + optional Caddy |
| `Caddyfile` | Caddy HTTPS termination, security headers, access logs |
| `backup.sh` | nightly backup: DB dump + uploads, checksums, 14-day retention |
| `restore.sh` | verified restore from a backup folder |
| `restore-drill.sh` | restore the newest backup into a scratch DB and verify it |
| `bootstrap.sh` | one-time fresh-VPS setup (docker, swap, firewall, secrets) |
| `systemd/` | optional systemd timer alternative to the backup cron |

Pushes to `main` are automatic: GitHub Actions runs the tests and builds the
production image, pushes it to GitHub Container Registry, then deploys it to the
VPS over SSH and health-checks it.

```
git push origin main
   -> CI: typecheck + tests (+ production SPA/api build in ci.yml)
   -> release: docker build (linux/amd64) -> ghcr.io/benitojd/fieldmark:<sha> + :latest
   -> deploy: scp deploy files -> pull image -> restart -> local + public HTTPS health check
```

## SSH access to the VPS

Your Mac holds a dedicated deploy key, `~/.ssh/fieldmark_deploy`; its public half is
authorized on the server for `root`. Log in with:

```bash
ssh -i ~/.ssh/fieldmark_deploy root@103.194.228.240
```

Or add this alias to `~/.ssh/config` and then just type `ssh fieldmark`:

```
Host fieldmark
    HostName 103.194.228.240
    User root
    IdentityFile ~/.ssh/fieldmark_deploy
    IdentitiesOnly yes
    ServerAliveInterval 30
```

This is the same host, user and key that the GitHub repo secrets
(`VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`) hold — the deploy pipeline logs in
with them on every push to `main`.

> Note: this repository is public, so the server IP above is published. The
> box is protected by key-only SSH and a `ufw` firewall (22/80/443 only), but if
> you would rather not publish the IP, remove it here and keep it only in
> `~/.ssh/config` and the GitHub secrets.

## One-time setup

### 1. VPS (5 minutes, from your Mac)

Generate a dedicated SSH deploy key locally (never stored in the repo):

```bash
ssh-keygen -t ed25519 -f ~/.ssh/fieldmark_deploy -N "" -C "fieldmark-deploy"
```

Bootstrap the server (installs Docker, 2 GB swap, firewall on 22/80/443,
authorizes the deploy key, generates `/opt/fieldmark/.env` secrets):

```bash
cd /path/to/FieldMark/deploy
cat bootstrap.sh | ssh root@SERVER_IP 'bash -s --' \
  "$(cat ~/.ssh/fieldmark_deploy.pub)"          # public repo
# or, if the repository is PRIVATE:
cat bootstrap.sh | ssh root@SERVER_IP 'bash -s --' \
  "$(cat ~/.ssh/fieldmark_deploy.pub)" YOUR_GITHUB_USERNAME ghpat_xxx   # PAT with read:packages
```

The generated bootstrap admin password is **not printed**. Read it on the server:

```bash
sed -n 's/^SEED_ADMIN_PASSWORD=//p' /opt/fieldmark/.env
```

### 2. GitHub repo secrets (Settings -> Secrets and variables -> Actions)

| Secret | Value |
|---|---|
| `VPS_HOST` | the server IP |
| `VPS_USER` | `root` |
| `VPS_SSH_KEY` | full contents of `~/.ssh/fieldmark_deploy` (private key, including BEGIN/END lines) |
| `DOMAIN` (optional) | public hostname, used for the post-deploy HTTPS health check |

Until `VPS_HOST`/`VPS_USER`/`VPS_SSH_KEY` exist, pushes to `main` build and publish
the image but skip the deploy step, so the pipeline stays green.

### 3. First deploy

```bash
git push origin main
```

Watch it in the repo's **Actions** tab. The deploy job:
1. copies the `deploy/*` files and `restore-drill.sh` to `/opt/fieldmark/`,
2. pulls the new image and recreates the containers,
3. health-checks `http://127.0.0.1:8080/api/health` on the server,
4. if `DOMAIN` is configured, retries `https://$DOMAIN/api/health` (public TLS path),
5. (re-)installs the nightly backup cron entry.

The app is **not** published publicly on 8080. Enable HTTPS next (below), then
reach it at `https://$DOMAIN`.

## HTTPS (required before real use)

Phone cameras and GPS **only work over HTTPS**, so enable TLS before go-live.
No domain purchase is needed — any of these works:

### Option A: free sslip.io hostname (no domain purchase)

`sslip.io` is a free public DNS mirror: `<your-ip>.sslip.io` resolves to your
IP and Let's Encrypt issues a trusted certificate for it.

```bash
cd /opt/fieldmark
echo 'DOMAIN=103.194.228.240.sslip.io' >> .env    # use your server's IP
docker compose -f docker-compose.prod.yml --profile https up -d
docker logs -f fieldmark-caddy-1                 # watch certificate issuance
```

The app is then live at `https://103.194.228.240.sslip.io`. The app port stays
bound to `127.0.0.1:8080`, so plain `http://IP:8080` is unreachable from outside.

### Option B: your own domain

1. Point an `A` record (e.g. `hr.yourdomain.com`) at the server IP.
2. Set `DOMAIN=hr.yourdomain.com` (and optionally `ACME_EMAIL=you@example.com`)
   in `/opt/fieldmark/.env`, then run the `--profile https` command above.

### Option C: free DuckDNS subdomain

Create `yourname.duckdns.org` (free), point its A record at the server IP, then
follow option B.

Deploys keep the HTTPS profile automatically: the deploy script enables
`--profile https` whenever `DOMAIN` is set in `.env`.

## Private repository

If the repo is private, the image on GHCR is private too. The server then needs
a one-time registry login — either pass a fine-grained PAT (read:packages) to
`bootstrap.sh` as shown above, or run on the server:

```bash
echo "ghpat_xxx" | docker login ghcr.io -u YOUR_GITHUB_USERNAME --password-stdin
```

## Backups

Automatic, nightly, on the VPS. The deploy job installs a 02:00 cron entry that
runs `backup.sh` (a systemd timer alternative is in `systemd/`). Each run writes
one timestamped folder to `/opt/fieldmark/backups/<UTC-stamp>/`:

| File | Contents |
|---|---|
| `db.sql.gz` | full database dump (plain SQL, restore-ready) |
| `appdata.tar.gz` | uploaded selfies, avatars, logos (the appdata volume) |
| `env` | copy of `/opt/fieldmark/.env` (a restore needs it) |
| `manifest.txt` | what/when + row counts around the dump |
| `SHA256SUMS` | checksums of the payload files |

The newest **14** backups are kept (one per day, so ~2 weeks). Pruning happens
only after the new backup passed gzip/tar/checksum verification — a failed run
never deletes the last good backups, and it exits non-zero so cron mail /
monitoring catches it. Logs: `/var/log/fieldmark-backup.log`.

```bash
bash /opt/fieldmark/backup.sh            # run one now by hand
ls -la /opt/fieldmark/backups/           # see the retained backups
```

### Test a restore (do this monthly)

```bash
# server (docker mode): restores newest backup into a scratch DB and verifies counts
bash /opt/fieldmark/restore-drill.sh --docker

# dev machine (local Postgres / libpq env):
scripts/production/restore-drill.sh --dir /path/to/backup-folder
```

### Restore for real

```bash
bash /opt/fieldmark/restore.sh                                # newest backup
bash /opt/fieldmark/restore.sh /opt/fieldmark/backups/20261201T020000Z
FORCE=1 bash /opt/fieldmark/restore.sh                        # non-interactive
```

It verifies checksums, stops the app, restores the database and files, starts
the app, health-checks it and verifies row counts against `manifest.txt`. The
backup's `.env` lands as `.env.restored` — compare and replace if the server was
rebuilt.

**Known limit:** these backups live on the same server, so a lost server takes
them too. Copy a folder off the box now and then
(`scp root@SERVER_IP:/opt/fieldmark/backups/<stamp> ./`) for real disaster insurance.
A provider snapshot is optional extra.

## Rollback

Every deploy is tagged with the commit SHA. To go back:

```bash
cd /opt/fieldmark
sed -i "s|^IMAGE_TAG=.*|IMAGE_TAG=ghcr.io/benitojd/fieldmark:<previous-sha-or-latest>|" .env
docker compose -f docker-compose.prod.yml up -d
curl -fsS http://127.0.0.1:8080/api/health
```

If the rollback also needs the database, restore the matching backup with
`restore.sh` (schema changes are forward-only in practice — prefer rolling
forward over rolling the DB back).

## Firewall

Only **22/tcp, 80/tcp and 443/tcp** are open. `bootstrap.sh` installs those
rules (and removes a legacy `8080` rule if present). Verify:

```bash
ufw status numbered
ss -ltnp | grep -E ':(22|80|443|8080)\b'   # 8080 should be 127.0.0.1 only
```
