# Deploying Grace Wood Industry HR

Pushes to `main` are automatic: GitHub Actions runs the tests, builds the
production image (linux/amd64), stores it in GitHub Container Registry, and
deploys it to the VPS over SSH. You never build on the server.

```
git push origin main
   → CI: typechecks + tests
   → image: docker build (amd64) → ghcr.io/benitojd/fieldmark
   → deploy: ssh to VPS → pull image → restart → health check
```

---

## One-time setup

### 1. VPS (5 minutes, from your Mac)

Generate a dedicated SSH deploy key locally (never stored in the repo):

```bash
ssh-keygen -t ed25519 -f ~/.ssh/fieldmark_deploy -N "" -C "fieldmark-deploy"
```

Bootstrap the server (installs Docker, 2 GB swap, firewall, authorizes the
deploy key, generates `.env` secrets):

```bash
cd /path/to/FieldMark/deploy
cat bootstrap.sh | ssh root@SERVER_IP 'bash -s --' \
  "$(cat ~/.ssh/fieldmark_deploy.pub)"          # public repo
# or, if the repository is PRIVATE:
cat bootstrap.sh | ssh root@SERVER_IP 'bash -s --' \
  "$(cat ~/.ssh/fieldmark_deploy.pub)" YOUR_GITHUB_USERNAME ghpat_xxx   # PAT with read:packages
```

### 2. GitHub repo secrets (Settings → Secrets and variables → Actions)

| Secret        | Value                                        |
|---------------|----------------------------------------------|
| `VPS_HOST`    | the server IP                                |
| `VPS_USER`    | `root`                                       |
| `VPS_SSH_KEY` | full contents of `~/.ssh/fieldmark_deploy` (private key, including BEGIN/END lines) |

Until these exist, pushes to `main` build and publish the image but skip the
deploy step, so the pipeline stays green.

### 3. First deploy

```bash
git push origin main
```

Watch it in the repo's **Actions** tab. When the deploy job finishes, the app
is live at `http://SERVER_IP:8080` and the database has been seeded with the
admin account from `.env` (`admin@gracewood.example` / `gracewood123` —
change it after first sign-in).

---

## HTTPS (recommended before real use)

Phone cameras and GPS only work over HTTPS, so set a domain before go-live:

1. Point an `A` record (e.g. `hr.yourdomain.com`) at the server IP; open ports
   80 + 443 (the bootstrap firewall already did).
2. On the server, set `DOMAIN=hr.yourdomain.com` in `/opt/fieldmark/.env`.
3. Enable the Caddy profile (automatic Let's Encrypt certificates):
   ```bash
   cd /opt/fieldmark
   # bind the app to localhost only — TLS is Caddy's job now
   sed -i 's/ - "8080:8080"/ - "127.0.0.1:8080:8080"/' docker-compose.prod.yml
   docker compose -f docker-compose.prod.yml --profile https up -d
   ```
The app is then at `https://hr.yourdomain.com`.

---

## Private repository

If the repo is private, the image on GHCR is private too. The server then needs
a one-time registry login — either pass a fine-grained PAT (read:packages) to
`bootstrap.sh` as shown above, or run on the server:

```bash
echo "ghpat_xxx" | docker login ghcr.io -u YOUR_GITHUB_USERNAME --password-stdin
```

## Backups (do this on day one)

```bash
# nightly 02:00 dump of the database into /opt/fieldmark/backups/
( crontab -l 2>/dev/null; echo '0 2 * * * docker compose -f /opt/fieldmark/docker-compose.prod.yml exec -T db pg_dump -U gracewood gracewood_hr | gzip > /opt/fieldmark/backups/db_$(date +\%F).sql.gz && find /opt/fieldmark/backups -name "*.sql.gz" -mtime +14 -delete' ) | crontab -
mkdir -p /opt/fieldmark/backups
```

The selfie/avatar volume lives in `/opt/fieldmark/data` (docker volume
`appdata`) — include it in any off-site backup plan.

## Rollback

Every deploy is tagged with the commit SHA. To go back:

```bash
cd /opt/fieldmark
sed -i "s|^IMAGE_TAG=.*|IMAGE_TAG=ghcr.io/benitojd/fieldmark@sha256:PREVIOUS_SHA|" .env
docker compose -f docker-compose.prod.yml up -d
```
