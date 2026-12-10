#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Restore Grace Wood Industry HR from a backup folder made by backup.sh.
#
#   bash /opt/fieldmark/restore.sh                        # newest backup
#   bash /opt/fieldmark/restore.sh /opt/fieldmark/backups/20261201T200000Z
#   FORCE=1 bash /opt/fieldmark/restore.sh                # no confirmation prompt
#
# Steps: verify checksums → start db → stop app → load the dump → unpack the
# uploaded files into the appdata volume → restore .env as .env.restored →
# start the app → health-check it → verify row counts against manifest.txt.
#
# The .env from the backup is placed next to the current one as .env.restored.
# Compare them: if the server was rebuilt, the old JWT_SECRET is what keeps
# existing login tokens valid — copy it over .env if that is wanted.
# ─────────────────────────────────────────────────────────────────────────────
set -Eeuo pipefail
umask 077

DIR=${FIELDMARK_DIR:-/opt/fieldmark}
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.prod.yml}
FORCE=${FORCE:-0}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:8080/api/health}
FROM=${1:-}

log() { echo "[$(date -u +%FT%TZ)] $*"; }
fail() { echo "[$(date -u +%FT%TZ)] ERROR: $*" >&2; exit 1; }

# Load KEY=VALUE pairs from an env file WITHOUT executing it. Sourcing the
# file (set -a; . .env) broke the nightly backup once a value contained spaces
# ("ORG_NAME=Grace Wood Industry" -> "Wood: command not found", exit 127).
# Docker's env_file parser is not a shell, so server .env files legitimately
# contain unquoted spaces; parse them instead of evaluating them.
load_env_file() {
  local file=${1:-} line key value
  [[ -n "$file" && -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    [[ -z "${line//[[:space:]]/}" ]] && continue
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    [[ "$line" == *=* ]] || continue
    key=${line%%=*}
    value=${line#*=}
    key=${key//[[:space:]]/}
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    if [[ ${#value} -ge 2 ]]; then
      if [[ "$value" == \"*\" && "$value" == *\" ]] || [[ "$value" == \'*\' && "$value" == *\' ]]; then
        value=${value:1:${#value}-2}
      fi
    fi
    printf -v "$key" '%s' "$value"
    export "$key"
  done < "$file"
}


cd "$DIR"

if [[ -z "$FROM" ]]; then
  FROM=$(find "$DIR/backups" -mindepth 1 -maxdepth 1 -type d -name '20*' -print | sort | tail -n 1)
  [[ -n "$FROM" ]] || fail "no backup folders under $DIR/backups"
fi
[[ -f "$FROM/db.sql.gz" && -f "$FROM/appdata.tar.gz" ]] \
  || fail "no complete backup in $FROM (need db.sql.gz and appdata.tar.gz)"

# ── 1. verify the artefact before touching live data ───────────────────────
if [[ -f "$FROM/SHA256SUMS" ]]; then
  ( cd "$FROM"
    if command -v sha256sum >/dev/null 2>&1; then sha256sum -c SHA256SUMS
    else shasum -a 256 -c SHA256SUMS; fi
  ) || fail "checksum verification failed for $FROM — refusing to restore"
else
  log "WARN: no SHA256SUMS in $FROM — skipping checksum verification"
fi
gzip -t "$FROM/db.sql.gz" || fail "db.sql.gz is corrupt"

# ── 2. confirmation ───────────────────────────────────────────────────────
if [[ "$FORCE" != "1" ]]; then
  echo
  echo "This will REPLACE the live database and uploaded files from:"
  echo "  $FROM"
  echo
  read -r -p "Type 'restore' to continue: " answer
  [[ "$answer" == "restore" ]] || { echo "Aborted."; exit 1; }
fi

load_env_file "$DIR/.env"
PG_USER=${POSTGRES_USER:-gracewood}
PG_DB=${POSTGRES_DB:-gracewood_hr}

echo
log "restoring from: $FROM"

# ── 3. database container up + ready ──────────────────────────────────────
log "starting db container"
docker compose -f "$COMPOSE_FILE" up -d db
ready=0
for _ in $(seq 1 30); do
  if docker compose -f "$COMPOSE_FILE" exec -T db pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
[[ "$ready" == "1" ]] || fail "db did not become ready in 60s"
log "db ready"

# ── 4. stop the app so nothing writes while restoring ─────────────────────
log "stopping app"
docker compose -f "$COMPOSE_FILE" stop app >/dev/null

# ── 5. database (dump carries --clean --if-exists, so it drops current tables)
log "loading database dump"
gunzip -c "$FROM/db.sql.gz" | docker compose -f "$COMPOSE_FILE" exec -T db \
  psql -v ON_ERROR_STOP=1 -q -U "$PG_USER" -d "$PG_DB" \
  || fail "psql restore failed"
log "database restored"

# ── 6. uploaded files ─────────────────────────────────────────────────────
log "restoring uploaded files"
VOL=$(docker volume ls --format "{{.Name}}" | grep -E "(^|_)appdata$" | head -n 1 || true)
[[ -n "$VOL" ]] || fail "appdata volume not found (is the stack up?)"
docker run --rm -v "$VOL":/data -v "$FROM":/bak:ro alpine \
  sh -c 'rm -rf /data/* && tar -xzf /bak/appdata.tar.gz -C /data' \
  || fail "uploads restore failed"
log "uploads restored"

# ── 7. secrets copy ───────────────────────────────────────────────────────
if [[ -f "$FROM/env" ]]; then
  cp "$FROM/env" "$DIR/.env.restored"
  chmod 600 "$DIR/.env.restored"
  log ".env.restored written — compare with .env (JWT_SECRET must match for old tokens)"
fi

# ── 8. start the app and wait for health ──────────────────────────────────
log "starting the app"
docker compose -f "$COMPOSE_FILE" up -d --remove-orphans

healthy=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 10 "$HEALTH_URL" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 3
done
[[ "$healthy" == "1" ]] || fail "app is not answering $HEALTH_URL — check: docker compose -f $COMPOSE_FILE logs app"
log "app healthy at $HEALTH_URL"

# ── 9. verify restored row counts against the backup manifest ─────────────
if [[ -f "$FROM/manifest.txt" ]]; then
  log "verifying row counts against manifest.txt"
  while IFS= read -r line; do
    [[ "$line" =~ ^([a-z_]+)=([0-9]+)\.\.([0-9]+)$ ]] || continue
    name=${BASH_REMATCH[1]}
    before=${BASH_REMATCH[2]}
    after=${BASH_REMATCH[3]}
    got=$(docker compose -f "$COMPOSE_FILE" exec -T db \
      psql -X -q -A -t -U "$PG_USER" -d "$PG_DB" -c "select count(*) from $name" 2>/dev/null | tr -d '[:space:]')
    if [[ -z "$got" ]]; then
      fail "could not count rows in $name after restore"
    fi
    if (( got < before || got > after )); then
      fail "row-count mismatch for $name: restored $got, backup captured $before..$after"
    fi
    log "  $name=$got (expected $before..$after) OK"
  done < "$FROM/manifest.txt"
else
  log "WARN: no manifest.txt — skipping row-count verification"
fi

log "RESTORE OK — database, uploads and app are back from $FROM"
