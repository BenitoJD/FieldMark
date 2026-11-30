#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Restore Grace Wood HR from a backup folder made by backup.sh.
#
#   bash /opt/fieldmark/restore.sh                                    # newest
#   bash /opt/fieldmark/restore.sh /opt/fieldmark/backups/2026-11-30
#
# Stops the app, restores the database and the uploaded files, starts the app
# again, and health-checks it. Works on a running server and on a fresh one
# (it starts the db container first if needed).
#
# The .env from the backup is placed next to the current one as .env.restored.
# Compare them: if the server was rebuilt, the old JWT_SECRET is what makes
# existing login tokens keep working — copy it over .env if that's wanted.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

DIR=${FIELDMARK_DIR:-/opt/fieldmark}
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.prod.yml}
FROM=${1:-}

cd "$DIR"
if [[ -z "$FROM" ]]; then
  FROM=$(ls -1d "$DIR"/backups/*/ | sort | tail -n 1)
fi
if [[ ! -f "$FROM/db.sql.gz" || ! -f "$FROM/appdata.tar.gz" ]]; then
  echo "no complete backup in $FROM (need db.sql.gz and appdata.tar.gz)" >&2
  exit 1
fi

set -a; . "./.env" 2>/dev/null || true; set +a
PG_USER=${POSTGRES_USER:-gracewood}
PG_DB=${POSTGRES_DB:-gracewood_hr}

echo "Restoring from: $FROM"

echo "— database container"
docker compose -f "$COMPOSE_FILE" up -d db
for i in $(seq 1 30); do
  docker compose -f "$COMPOSE_FILE" exec -T db pg_isready -U "$PG_USER" >/dev/null 2>&1 && break
  sleep 2
done
docker compose -f "$COMPOSE_FILE" exec -T db pg_isready -U "$PG_USER" >/dev/null

echo "— stopping the app"
docker compose -f "$COMPOSE_FILE" stop app

echo "— database (drops current tables, restores the backup)"
gunzip -c "$FROM/db.sql.gz" | docker compose -f "$COMPOSE_FILE" exec -T db \
  psql -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB"

echo "— uploaded files"
VOL=$(docker volume ls --format '{{.Name}}' | grep -E '(^|_)appdata$' | head -n 1)
if [[ -z "$VOL" ]]; then
  echo "appdata volume not found" >&2
  exit 1
fi
docker run --rm -v "$VOL":/data -v "$FROM":/bak:ro alpine \
  sh -c 'rm -rf /data/* && tar -xzf /bak/appdata.tar.gz -C /data'

if [[ -f "$FROM/env" ]]; then
  cp "$FROM/env" "$DIR/.env.restored"
  echo "— .env.restored written (compare with .env; replace it if the server was rebuilt)"
fi

echo "— starting the app"
docker compose -f "$COMPOSE_FILE" up -d

ok=""
for i in 1 2 3; do
  sleep 3
  if curl -fsS --max-time 10 http://127.0.0.1:8080/api/health > /dev/null 2>&1; then
    ok=1
    break
  fi
done
if [[ -n "$ok" ]]; then
  echo "Restore OK — app healthy."
else
  echo "Restore finished, but /api/health is not answering yet." >&2
  echo "Check: docker compose -f $DIR/$COMPOSE_FILE logs app" >&2
  exit 1
fi
