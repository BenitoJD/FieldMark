#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Nightly backup of Grace Wood HR, on the VPS itself.
#
# Writes one folder per night under /opt/fieldmark/backups/<date>/ containing:
#   db.sql.gz      — full database dump, restore-ready (--clean --if-exists)
#   appdata.tar.gz — uploaded files: selfies, avatars, logos (appdata volume)
#   env            — copy of /opt/fieldmark/.env (a restore needs these secrets)
#
# Keeps only the newest KEEP folders (default 2). Older ones are deleted only
# AFTER the new backup has been verified — a failed run never prunes anything.
#
# The deploy pipeline installs this as a 02:00 cron job (server local time).
# It runs online: pg_dump takes a consistent snapshot while the app serves.
#
# Run by hand anytime:   bash /opt/fieldmark/backup.sh
# Restore:               bash /opt/fieldmark/restore.sh [backup-folder]
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
umask 077

DIR=${FIELDMARK_DIR:-/opt/fieldmark}
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.prod.yml}
KEEP=${KEEP:-2}
STAMP=$(date +%F)
OUT="$DIR/backups/$STAMP"

cd "$DIR"
# Read POSTGRES_USER / POSTGRES_DB from the server .env (compose reads the rest)
set -a; . "./.env" 2>/dev/null || true; set +a
PG_USER=${POSTGRES_USER:-gracewood}
PG_DB=${POSTGRES_DB:-gracewood_hr}

echo "[$(date -u +%FT%TZ)] backup → $OUT"
mkdir -p "$OUT"

# 1. Database dump
docker compose -f "$COMPOSE_FILE" exec -T db \
  pg_dump -U "$PG_USER" --clean --if-exists "$PG_DB" | gzip > "$OUT/db.sql.gz"

# A truncated dump is worse than no dump: verify it is complete before
# anything else touches the backups (and before old ones get deleted).
# pg_dump ≥16.8/17.4 ends with a "\unrestrict <token>" line; older versions
# end with the "-- PostgreSQL database dump complete" comment.
zcat "$OUT/db.sql.gz" | tail -n 8 | grep -q -e '^-- PostgreSQL database dump complete' -e '^\\unrestrict '

# 2. Uploaded files (selfies, avatars, logos) — the appdata docker volume
VOL=$(docker volume ls --format '{{.Name}}' | grep -E '(^|_)appdata$' | head -n 1)
if [[ -z "$VOL" ]]; then
  echo "appdata volume not found — is the stack up?" >&2
  exit 1
fi
docker run --rm -v "$VOL":/src:ro -v "$OUT":/out alpine \
  tar -czf /out/appdata.tar.gz -C /src .
# the container's umask (022) would leave this world-readable
chmod 600 "$OUT/appdata.tar.gz"
tar -tzf "$OUT/appdata.tar.gz" > /dev/null   # integrity check

# 3. Environment / secrets
cp "$DIR/.env" "$OUT/env"
chmod 600 "$OUT/env"

# 4. Keep only the newest KEEP backups (date-named folders sort correctly)
ls -1d "$DIR"/backups/*/ | sort -r | tail -n +$((KEEP + 1)) | xargs -r rm -rf

echo "[$(date -u +%FT%TZ)] backup OK ($(du -sh "$OUT" | cut -f1)) — keeping: $(cd "$DIR/backups" && ls -1d */ | tr -d '/' | tr '\n' ' ')"
