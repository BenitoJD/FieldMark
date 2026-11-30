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

## SSH access to the VPS

Your Mac holds a dedicated deploy key, `~/.ssh/fieldmark_deploy`; its public
half is authorized on the server for `root`. Log in with:

```bash
ssh -i ~/.ssh/fieldmark_deploy root@45.195.129.157
```

Or add this alias to `~/.ssh/config` and then just type `ssh fieldmark`:

```
Host fieldmark
    HostName 45.195.129.157
    User root
    IdentityFile ~/.ssh/fieldmark_deploy
    IdentitiesOnly yes
    ServerAliveInterval 30
```

This is the same host, user and key that the GitHub repo secrets
(`VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`) hold — the deploy pipeline logs in
with them on every push to `main`.

If the server is ever rebuilt, its host key changes (SSH will warn — that is
expected) and the key needs re-authorizing from your provider's console:

```bash
mkdir -p ~/.ssh && echo 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPFD9V47X5E0dhSRWU1uNuvLk3ORzDyp0Ruv9NAQSLWT fieldmark-deploy' >> /root/.ssh/authorized_keys
```

> Note: this repository is public, so the server IP above is published. The
> box is protected by key-only SSH and a `ufw` firewall, but if you'd rather
> not publish the IP, delete it from this file and keep it only in
> `~/.ssh/config` and the GitHub secrets.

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

## HTTPS (required before real use)

Phone cameras and GPS **only work over HTTPS**, so enable TLS before go-live.
No domain purchase is needed — any of these works:

### Option A: free sslip.io hostname (no domain purchase)

`sslip.io` is a free public DNS mirror: `<your-ip>.sslip.io` resolves to your
IP, and Let's Encrypt issues a trusted certificate for it.

1. On the server, add to `/opt/fieldmark/.env`:
   `DOMAIN=45.195.129.157.sslip.io` (use your server's IP).
2. Start Caddy (ports 80 + 443 are already open by the bootstrap firewall):
   ```bash
   cd /opt/fieldmark
   docker compose -f docker-compose.prod.yml --profile https up -d caddy
   ```
3. Once the certificate is issued (watch `docker logs fieldmark-caddy-1`),
   bind the app to localhost so all traffic goes through TLS:
   ```bash
   echo 'APP_BIND=127.0.0.1:8080' >> .env
   docker compose -f docker-compose.prod.yml --profile https up -d
   ```
4. The app is now at `https://45.195.129.157.sslip.io` — plain `http://IP:8080`
   is no longer reachable from outside. Deploys keep this setup automatically
   (the pipeline enables the https profile whenever `DOMAIN` is set).

### Option B: your own domain

1. Point an `A` record (e.g. `hr.yourdomain.com`) at the server IP.
2. Same as above with `DOMAIN=hr.yourdomain.com`.

### Option C: free DuckDNS subdomain

Create `yourname.duckdns.org` (free), point its A record at the server IP,
then follow option B.

---

## Private repository

If the repo is private, the image on GHCR is private too. The server then needs
a one-time registry login — either pass a fine-grained PAT (read:packages) to
`bootstrap.sh` as shown above, or run on the server:

```bash
echo "ghpat_xxx" | docker login ghcr.io -u YOUR_GITHUB_USERNAME --password-stdin
```

## Backups

Automatic, nightly, on the VPS. Every deploy also (re-)installs a 02:00 cron
job (server local time) that runs `backup.sh` and writes one folder per night
to `/opt/fieldmark/backups/<date>/`:

| File            | Contents                                            |
|-----------------|-----------------------------------------------------|
| `db.sql.gz`     | Full database dump, restore-ready                    |
| `appdata.tar.gz`| Uploaded selfies, avatars, logos (the appdata volume)|
| `env`           | Copy of `/opt/fieldmark/.env` (restore needs it)     |

Only the **newest two** backup folders are kept; older ones are deleted, and
only after the new backup has been verified — a failed run never prunes.
The backup runs online (no downtime) and logs to
`/var/log/fieldmark-backup.log`.

```bash
# run one now by hand, or check the latest backups
bash /opt/fieldmark/backup.sh
ls -la /opt/fieldmark/backups/
```

### Restore

```bash
bash /opt/fieldmark/restore.sh                                # newest backup
bash /opt/fieldmark/restore.sh /opt/fieldmark/backups/2026-11-30
```

It stops the app, restores the database and files, starts the app and
health-checks it. The backup's `.env` lands as `.env.restored` — compare and
replace if the server was rebuilt.

**Known limit:** these backups live on the same server, so a lost server
takes them too. Copy a folder off the box now and then
(`scp root@SERVER_IP:/opt/fieldmark/backups/<date> ./`) for real disaster
insurance. A provider snapshot is optional extra.

## Rollback

Every deploy is tagged with the commit SHA. To go back:

```bash
cd /opt/fieldmark
sed -i "s|^IMAGE_TAG=.*|IMAGE_TAG=ghcr.io/benitojd/fieldmark@sha256:PREVIOUS_SHA|" .env
docker compose -f docker-compose.prod.yml up -d
```
