# Operations runbook — Grace Wood Industry HR

Day-2 operations for the single-VPS production stack. Deployment is covered in
[DEPLOYMENT.md](DEPLOYMENT.md); hardening in [SECURITY.md](SECURITY.md).

Stack layout on the server (`/opt/fieldmark`):

| Container | Role | Public? |
|---|---|---|
| `app` | Express API + built React SPA (port 8080) | no — loopback only |
| `db` | PostgreSQL 16 + named volume `pgdata` | no port published |
| `caddy` | TLS termination (optional `--profile https`) | 80/443 only |

## Health endpoints

| Endpoint | Meaning | Use |
|---|---|---|
| `GET /api/health` | process is up, does **not** touch the DB | load balancers / cheap liveness |
| `GET /api/ready` | process up **and** DB reachable/schema ready | Docker healthcheck, deploy gate, monitors |
| `GET /` | SPA shell (200) | uptime checks |

```bash
curl -fsS http://127.0.0.1:8080/api/ready          # on the server
curl -fsS https://DOMAIN/api/health                # from outside
docker inspect --format '{{.State.Health.Status}}' $(docker compose -f /opt/fieldmark/docker-compose.prod.yml ps -q app)
```

## Logs

```bash
cd /opt/fieldmark
docker compose -f docker-compose.prod.yml logs -f --tail=200 app   # API + boot/seed logs
docker compose -f docker-compose.prod.yml logs -f db
docker compose -f docker-compose.prod.yml logs -f caddy
docker compose -f docker-compose.prod.yml ps
```

JSON access logs from Caddy live in the `caddy_logs` volume and rotate at
50 MiB (5 files). Docker logs are capped at 10 MiB x 5 per container via the
compose logging limits, so disk cannot fill from logs.

### The app's own log file (survives redeploys)

Docker's json-file logs belong to a container: when a deploy recreates the app
container, its logs are orphaned and garbage-collected. The server therefore
mirrors every structured line to a rotating file on the persistent `appdata`
volume:

```bash
# tail it live
docker compose -f docker-compose.prod.yml exec app tail -f /app/data/logs/app.log

# last 50 API requests, one JSON object per line
docker compose -f docker-compose.prod.yml exec app \
  sh -c 'tail -n 200 /app/data/logs/app.log | grep "\"event\":\"request\""' | tail -50

# every 5xx with its stack
docker compose -f docker-compose.prod.yml exec app \
  sh -c 'grep "\"event\":\"request_failed\"" /app/data/logs/app.log*' | tail -20
```

Format is JSON-lines: `time`, `app`, `level`, `event`, `request_id`, `method`,
`path`, `status`, `duration_ms`, `ip`. The same `request_id` is returned in the
`X-Request-Id` response header, so a user-reported failure can be traced to one
line. Rotation is 10 MiB x 5 (≈50 MiB ceiling); set `LOG_FILE=false` to disable.

The app logs one line per boot, including `[server] database was empty — seeded
automatically` on a fresh volume. It does not log secrets or request bodies.

## Restart / stop

```bash
cd /opt/fieldmark
docker compose -f docker-compose.prod.yml restart app      # graceful (SIGTERM -> tini -> node)
docker compose -f docker-compose.prod.yml stop            # stop everything
docker compose -f docker-compose.prod.yml up -d           # start everything
docker compose -f docker-compose.prod.yml up -d --force-recreate app   # after changing .env
```

`.env` changes (except `APP_PORT`/`APP_BIND`) require recreating the app
container to take effect. `DOMAIN`/`ACME_EMAIL` require recreating caddy.

## Backups

Nightly at 02:00 server time (installed by the deploy job; systemd timer
alternative in `deploy/systemd/`). One timestamped folder per run:

```bash
ls -la /opt/fieldmark/backups/
cat /opt/fieldmark/backups/<stamp>/manifest.txt     # row counts + metadata
cat /opt/fieldmark/backups/<stamp>/SHA256SUMS
bash /opt/fieldmark/backup.sh                       # run one now
tail -n 50 /var/log/fieldmark-backup.log            # cron output
```

Retention: newest **14** folders (~2 weeks). Retention pruning only runs after
the new backup passed checksum/gzip/tar verification, and a failed run exits
non-zero without pruning.

**In-app status.** Every run also writes small status files under
`backups/status/` (last attempt, a 120-entry TSV history, an in-progress
marker; the restore drill writes `restore-drill`). `docker-compose.prod.yml`
mounts `./backups` read-only at `/app/data/backups`, and **ADMIN** users can
open **System Health** (`#/system-health`) to see the last run, a 30-day
success/failure calendar, disk space, the last restore drill and warnings
(failed/stale/interrupted/low disk). A failed run is visible there on the next
page load/refresh.

**Alerting.** The page only helps when someone looks; also set
`BACKUP_ALERT_WEBHOOK` in `.env` (failure POST from `backup.sh`) and use an
external uptime/dead-man's-switch monitor on `https://$DOMAIN/api/ready` — a
dashboard shares fate with the app it is monitoring.

### Restore drill (monthly)

```bash
bash /opt/fieldmark/restore-drill.sh --docker
```

Restores the newest backup into a scratch database, validates checksums, all
14 tables, organization/admin presence and per-table row counts against
`manifest.txt`, then drops the scratch DB. This is the only proof that the
backups are usable — schedule it (e.g. first Monday of the month) and act on
failures.

### Restore

```bash
bash /opt/fieldmark/restore.sh                              # newest backup (prompts)
bash /opt/fieldmark/restore.sh /opt/fieldmark/backups/<stamp>
FORCE=1 bash /opt/fieldmark/restore.sh                      # no prompt (disaster automation)
```

The script verifies checksums, stops the app, restores DB + uploads, starts the
app, health-checks it and verifies row counts. It writes the backup's env as
`/opt/fieldmark/.env.restored` — diff it against `.env`; keep the old
`JWT_SECRET` if existing sessions should survive a rebuilt server.

**Off-site copies:** backups live on the same server. Copy a folder off the box
periodically (`scp root@SERVER_IP:/opt/fieldmark/backups/<stamp> .`) or use
provider snapshots; a lost VPS otherwise loses its own backups.

## Database maintenance

- The schema is created/updated at boot from `server/src/db/init.sql`
  (idempotent `CREATE TABLE IF NOT EXISTS` / `ADD CONSTRAINT IF NOT EXISTS` style).
  There is no separate migration runner.
- Automatic: PostgreSQL autovacuum; `revoked_tokens` rows are pruned at boot and
  hourly by the app.
- Occasional: `VACUUM (ANALYZE)` after large imports; `REINDEX` only if you
  diagnose index bloat. Check size with:

```bash
docker compose -f /opt/fieldmark/docker-compose.prod.yml exec -T db \
  psql -U gracewood -d gracewood_hr -c "select pg_size_pretty(pg_database_size('gracewood_hr'));"
```

- Restore/upgrade size grows mostly from `attendance`, `selfies` (appdata volume),
  `audit_logs` and `notifications`. Watch `df -h`; prune nothing in the DB by hand.
- The daily 03:30 retention job prunes `audit_logs`, their per-table mirrors,
  `location_pings` and `notifications` in batches. Notification retention is
  controlled by `NOTIFICATION_RETENTION_DAYS` (default 365; 0 = keep forever).
  Muting a notification type hides rows from the user but does not delete them,
  so muted types are pruned on the same schedule as everything else.

## Scaling notes — single instance only

The scheduled jobs (`server/src/cron.ts`: auto-close, auto-absent, reminders,
review transitions) run **inside the app process** via node-cron. Running two
app replicas would run them twice and duplicate notifications, so:

- Do **not** scale the app service horizontally (compose `scale app=2`) without
  first splitting cron out or adding a distributed lock.
- Vertical scaling (more CPU/RAM) is the supported path; the compose limits live
  in `deploy/docker-compose.prod.yml` (`deploy.resources.limits`).
- The DB is the bottleneck for large exports/reports; increase `db` limits and
  `shared_buffers` only with matching RAM.
- For a multi-instance future: move cron to a separate worker, keep sessions
  stateless (they already are — JWTs plus the shared `revoked_tokens` table),
  and terminate TLS at a load balancer.
- **Live notifications use an in-process SSE hub** (`server/src/notifications.ts`):
  a connection opened on instance A only receives events published by instance A.
  With multiple replicas behind a load balancer, users would need sticky sessions
  for reliable delivery, or the hub should be replaced with PostgreSQL
  LISTEN/NOTIFY (or another pub/sub). The inbox itself is fully DB-backed and
  always consistent — only live push would be partial.
- SSE connections are capped at 5 per user and expire after 20 minutes; clients
  reconnect with exponential backoff (and poll while the stream is unavailable),
  so a proxy restart during deploy is handled gracefully.

## Monitoring checklist (suggested)

| Check | Frequency | How |
|---|---|---|
| `/api/ready` == 200 | every 1–5 min | external uptime monitor over HTTPS |
| container health | every 5 min | `docker inspect ... State.Health` via a local script |
| disk `> 80%` | hourly | `df -h` |
| backup folder exists for yesterday | daily | `ls /opt/fieldmark/backups | grep $(date -u -d yesterday +%Y%m%d)` |
| TLS certificate expiry | weekly | `echo | openssl s_client -connect DOMAIN:443 2>/dev/null | openssl x509 -noout -dates` (Caddy renews automatically) |
| failed logins / 429 spikes | weekly | Caddy access log + app logs |
| notifications table size / retention job | monthly | `psql -c "select pg_size_pretty(pg_total_relation_size('notifications'));"` and grep logs for `retention prune removed` |
| backup freshness / restore drill | daily glance, monthly drill | ADMIN → **System Health** (`#/system-health`): green/red 30-day strip, warning banner, last restore drill. Also grep `/var/log/fieldmark-backup.log` for `FAILED`. |
| dependency advisories | monthly | `npm audit --omit=dev` locally (CI reports informationally) |

Alert channels are deployment-specific (email, ntfy, Pingdom, provider alarms) —
point them at `https://DOMAIN/api/ready` and the backup exit status.

## Certificate renewal

Caddy renews Let's Encrypt certificates automatically (30 days before expiry)
and stores them in the `caddy_data` volume. If the volume is deleted,
recreate the caddy container and it will re-issue. Keep ports 80/443 open —
the HTTP-01 challenge needs port 80.

## Routine server upkeep

```bash
sudo apt-get update && sudo apt-get -y upgrade       # monthly
sudo reboot                                           # after kernel updates (compose restarts)
docker image prune -f                                 # reclaim old app images
```

Do not run `docker system prune -a` casually: it can delete the `pgdata`/
`appdata`-backing images' build cache and, with volumes, the data itself. The
application data lives in named volumes (`pgdata`, `appdata`, `caddy_data`,
`caddy_config`, `caddy_logs`) — back them up via `backup.sh`, never by
deleting volumes.
