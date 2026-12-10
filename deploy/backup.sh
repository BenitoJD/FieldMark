#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Nightly backup for Grace Wood Industry HR.
#
# Writes one timestamped folder per run under $FIELDMARK_DIR/backups/<UTC-stamp>/:
#   db.sql.gz        full PostgreSQL dump (plain SQL + gzip, restore-ready)
#   appdata.tar.gz   uploaded selfies / avatars / logos (the appdata volume)
#   env              copy of the server .env (a restore needs the same secrets)
#   manifest.txt     what/when/where + row counts taken around the dump
#   SHA256SUMS       checksums of the payload files
#
# Retention: the newest $KEEP (default 14) timestamped folders are kept.
# Pruning happens only AFTER the new backup passed every integrity check, so
# a failed run never deletes the last good backups.
#
# Backends:
#   docker (default on the VPS) — docker compose exec db pg_dump + docker run
#                                 over the appdata volume
#   local  — plain pg_dump against DATABASE_URL / libpq PG* variables and a
#            tar of DATA_DIR; used by the restore drill and dev machines
#
# Usage:
#   bash /opt/fieldmark/backup.sh                          # nightly (root cron)
#   BACKUP_BACKEND=local DATABASE_URL=postgres://... bash deploy/backup.sh
#
# Restore:      bash /opt/fieldmark/restore.sh [backup-dir]
# Restore test: bash scripts/production/restore-drill.sh
# ─────────────────────────────────────────────────────────────────────────────
set -Eeuo pipefail
umask 077

DIR=${FIELDMARK_DIR:-/opt/fieldmark}
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.prod.yml}
KEEP=${KEEP:-14}
BACKEND=${BACKUP_BACKEND:-auto}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT="$DIR/backups/$STAMP"

log() { echo "[$(date -u +%FT%TZ)] $*"; }
fail() {
  ATTEMPT_ERROR="ERROR: $*"
  echo "[$(date -u +%FT%TZ)] ERROR: $*" >&2
  exit 1
}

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


# ── run status / admin health page ──────────────────────────────────────────
# These small, world-readable files feed the in-app System Health page through
# a read-only mount. They contain counters/status only — never secrets. The
# backup payload folders stay 0600/0700 as before.
STATUS_DIR="$DIR/backups/status"
STATUS_LAST="$STATUS_DIR/last-attempt"
STATUS_HISTORY="$STATUS_DIR/history.tsv"
STATUS_IN_PROGRESS="$STATUS_DIR/in-progress"
BACKUP_STARTED_AT=$(date -u +%FT%TZ)
BACKUP_START_EPOCH=$(date +%s)
ATTEMPT_ACTIVE=0
ATTEMPT_ERROR=""
CHECKSUMS_OK=0
ROW_COUNTS=""
DB_BYTES=0
APPDATA_BYTES=0
TOTAL_BYTES=0

status_sanitize() { printf '%s' "${1:-}" | tr '\t\n\r' '   '; }

# Write one key=value status file atomically. Values are stripped of tabs and
# newlines so the parser can never be confused by an error message.
write_status_kv() {
  local file=$1
  shift
  local tmp="${file}.tmp.$$"
  if (
    : > "$tmp"
    while [[ $# -gt 1 ]]; do
      printf '%s=%s\n' "$1" "$(status_sanitize "$2")" >> "$tmp"
      shift 2
    done
    chmod 644 "$tmp" 2>/dev/null || true
    mv -f "$tmp" "$file" 2>/dev/null || true
  ); then
    :
  else
    rm -f "$tmp" 2>/dev/null || true
  fi
}

append_history() {
  local stamp=${1:-} ok=${2:-} started=${3:-} finished=${4:-}
  local ms=${5:-} bytes=${6:-} err=${7:-}
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$(status_sanitize "$stamp")" "$(status_sanitize "$ok")" \
    "$(status_sanitize "$started")" "$(status_sanitize "$finished")" \
    "$(status_sanitize "$ms")" "$(status_sanitize "$bytes")" \
    "$(status_sanitize "$err")" >> "$STATUS_HISTORY" 2>/dev/null || true
  if [[ -f "$STATUS_HISTORY" ]]; then
    tail -n 120 "$STATUS_HISTORY" > "${STATUS_HISTORY}.tmp" 2>/dev/null \
      && mv -f "${STATUS_HISTORY}.tmp" "$STATUS_HISTORY" 2>/dev/null || true
    chmod 644 "$STATUS_HISTORY" 2>/dev/null || true
  fi
}

# First run on an existing install: seed the history from the backup folders so
# the page shows past successes immediately (failures before this feature are
# not recoverable from disk).
bootstrap_history() {
  [[ -s "$STATUS_HISTORY" ]] && return 0
  local dir stamp taken size_kb
  while IFS= read -r dir; do
    [[ -n "$dir" ]] || continue
    stamp=$(basename "$dir")
    # Do not pipe into "head -n 1": sed gets SIGPIPE on larger manifests and
    # pipefail would abort the whole backup during the first history bootstrap.
    taken=$(grep -m1 '^taken_at_utc=' "$dir/manifest.txt" 2>/dev/null | cut -d= -f2-)
    [[ -n "$taken" ]] || taken="$stamp"
    size_kb=$(du -sk "$dir" 2>/dev/null | cut -f1)
    append_history "$stamp" 1 "$taken" "$taken" 0 "$(( ${size_kb:-0} * 1024 ))" ""
  done < <(find "$DIR/backups" -mindepth 1 -maxdepth 1 -type d -name '20*' -print 2>/dev/null | sort)
}

# A half-written folder must never look like a usable backup, and every run
# (success or failure) must leave a status the admin page can show.
finalize() {
  local rc=$?
  local finished_at duration_ms disk webhook=""
  finished_at=$(date -u +%FT%TZ)
  duration_ms=$(( ( $(date +%s) - BACKUP_START_EPOCH ) * 1000 ))
  local final_error=""
  if (( rc != 0 )); then
    final_error=${ATTEMPT_ERROR:-"exit $rc — see /var/log/fieldmark-backup.log"}
    log "FAILED (exit $rc) — removing incomplete backup $OUT"
    rm -rf -- "$OUT" 2>/dev/null || true
  fi
  # Record a status for every real attempt (including failures that happen
  # before the folder is created); a skipped overlapping run writes nothing.
  if (( ATTEMPT_ACTIVE == 1 || rc != 0 )); then
    if [[ -f "$OUT/db.sql.gz" ]]; then
      DB_BYTES=$(wc -c < "$OUT/db.sql.gz" 2>/dev/null | tr -d '[:space:]' || true)
    fi
    if [[ -f "$OUT/appdata.tar.gz" ]]; then
      APPDATA_BYTES=$(wc -c < "$OUT/appdata.tar.gz" 2>/dev/null | tr -d '[:space:]' || true)
    fi
    DB_BYTES=${DB_BYTES:-0}
    APPDATA_BYTES=${APPDATA_BYTES:-0}
    TOTAL_BYTES=$(( DB_BYTES + APPDATA_BYTES ))
    disk=$(df -Pk "$DIR" 2>/dev/null | awk 'NR==2 {print $4 * 1024}' || true)
    mkdir -p "$STATUS_DIR" 2>/dev/null || true
    write_status_kv "$STATUS_LAST" \
      stamp "$STAMP" ok "$(( rc == 0 ? 1 : 0 ))" \
      started_at "$BACKUP_STARTED_AT" finished_at "$finished_at" \
      duration_ms "$duration_ms" db_bytes "$DB_BYTES" \
      appdata_bytes "$APPDATA_BYTES" total_bytes "$TOTAL_BYTES" \
      backend "$BACKEND" checksums_ok "$CHECKSUMS_OK" row_counts "$ROW_COUNTS" \
      disk_free_bytes "${disk:-}" error "$final_error"
    append_history "$STAMP" "$(( rc == 0 ? 1 : 0 ))" "$BACKUP_STARTED_AT" \
      "$finished_at" "$duration_ms" "$TOTAL_BYTES" "$final_error"
    rm -f "$STATUS_IN_PROGRESS" 2>/dev/null || true
    chmod 755 "$DIR/backups" "$STATUS_DIR" 2>/dev/null || true
  fi
  # Optional failure webhook: set BACKUP_ALERT_WEBHOOK in /opt/fieldmark/.env
  # (Slack/Discord/ntfy-compatible URL) to get an alert even without the app.
  webhook=${BACKUP_ALERT_WEBHOOK:-}
  if (( rc != 0 )) && [[ -n "$webhook" ]]; then
    curl -fsS --max-time 10 -X POST -H 'Content-Type: text/plain' \
      --data "FieldMark backup FAILED on $(hostname) at $finished_at (exit $rc): ${ATTEMPT_ERROR:-see log}" \
      "$webhook" >/dev/null 2>&1 || true
  fi
}
trap finalize EXIT
trap 'ATTEMPT_ERROR="failed: ${BASH_COMMAND:-unknown command}"' ERR

mkdir -p "$DIR/backups" "$STATUS_DIR"
chmod 755 "$DIR/backups" "$STATUS_DIR" 2>/dev/null || true
cd "$DIR"
bootstrap_history

# Serialize runs: a long dump must not overlap the next cron tick.
if command -v flock >/dev/null 2>&1; then
  exec 9>"$DIR/backups/.backup.lock"
  flock -n 9 || { log "another backup is already running — skipping"; exit 0; }
fi

# .env supplies POSTGRES_USER / POSTGRES_DB for the docker backend.
load_env_file "$DIR/.env"

PG_USER=${POSTGRES_USER:-gracewood}
PG_DB=${POSTGRES_DB:-gracewood_hr}
SRC_DB=${DATABASE_URL:-${PGDATABASE:-$PG_DB}}

if [[ "$BACKEND" == auto ]]; then
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 && [[ -f "$DIR/$COMPOSE_FILE" ]]; then
    BACKEND=docker
  else
    BACKEND=local
  fi
fi
[[ "$BACKEND" == docker || "$BACKEND" == local ]] || fail "BACKUP_BACKEND must be docker|local|auto"

# From here on a run is in progress; the EXIT trap records its outcome.
ATTEMPT_ACTIVE=1
write_status_kv "$STATUS_IN_PROGRESS" stamp "$STAMP" started_at "$BACKUP_STARTED_AT" pid "$$"
log "backup -> $OUT (backend: $BACKEND)"
mkdir -p "$OUT"

# Row counts are used by scripts/production/restore-drill.sh to prove a restore
# is complete. Counted once before and once after the dump; a restore must land
# in the [before, after] window even if cron wrote rows while we dumped.
COUNT_SQL="select 'profiles=' || count(*) from profiles
union all select 'attendance=' || count(*) from attendance
union all select 'organizations=' || count(*) from organizations
union all select 'leaves=' || count(*) from leaves
union all select 'notifications=' || count(*) from notifications
union all select 'location_pings=' || count(*) from location_pings
order by 1;"

db_counts() {
  if [[ "$BACKEND" == docker ]]; then
    docker compose -f "$COMPOSE_FILE" exec -T db \
      psql -X -q -A -t -U "$PG_USER" -d "$PG_DB" -c "$COUNT_SQL" 2>/dev/null
  else
    psql -X -q -A -t -d "$SRC_DB" -c "$COUNT_SQL" 2>/dev/null
  fi
}

counts_before=$(db_counts || true)
[[ -n "$counts_before" ]] || log "WARN: could not read row counts before the dump (manifest will be partial)"

# ── 1. database ────────────────────────────────────────────────────────────
if [[ "$BACKEND" == docker ]]; then
  docker compose -f "$COMPOSE_FILE" exec -T db \
    pg_dump -U "$PG_USER" --clean --if-exists --no-owner --no-privileges "$PG_DB" \
    | gzip -9 > "$OUT/db.sql.gz" || fail "pg_dump failed"
else
  command -v pg_dump >/dev/null 2>&1 || fail "pg_dump not found (local backend)"
  pg_dump --clean --if-exists --no-owner --no-privileges -d "$SRC_DB" \
    | gzip -9 > "$OUT/db.sql.gz" || fail "pg_dump failed"
fi
chmod 600 "$OUT/db.sql.gz"
counts_after=$(db_counts || true)

# A truncated dump is worse than none: check the gzip stream and the pg_dump
# completion trailer before the backup counts as good.
gzip -t "$OUT/db.sql.gz" || fail "db.sql.gz is not a valid gzip stream"
dump_tail=$(gzip -dc "$OUT/db.sql.gz" | tail -n 8)
grep -q -F -e "PostgreSQL database dump complete" -e "unrestrict " <<<"$dump_tail" \
  || fail "db.sql.gz is truncated (no pg_dump completion marker)"
log "database dump OK ($(du -h "$OUT/db.sql.gz" | cut -f1))"

# ── 2. uploaded files (appdata volume / DATA_DIR) ──────────────────────────
if [[ "$BACKEND" == docker ]]; then
  VOL=$(docker volume ls --format "{{.Name}}" | grep -E "(^|_)appdata$" | head -n 1 || true)
  [[ -n "$VOL" ]] || fail "appdata volume not found — is the stack up?"
  docker run --rm -v "$VOL":/src:ro -v "$OUT":/out alpine \
    tar -czf /out/appdata.tar.gz -C /src .
  chmod 600 "$OUT/appdata.tar.gz"
  tar -tzf "$OUT/appdata.tar.gz" >/dev/null || fail "appdata.tar.gz is corrupt"
else
  SRCDATA=${DATA_DIR:-$DIR/data}
  if [[ -d "$SRCDATA" ]]; then
    tar -czf "$OUT/appdata.tar.gz" -C "$SRCDATA" .
    chmod 600 "$OUT/appdata.tar.gz"
    tar -tzf "$OUT/appdata.tar.gz" >/dev/null || fail "appdata.tar.gz is corrupt"
  else
    log "WARN: DATA_DIR $SRCDATA does not exist — recording an empty uploads archive"
    empty_dir=$(mktemp -d)
    tar -czf "$OUT/appdata.tar.gz" -C "$empty_dir" .
    rm -rf -- "$empty_dir"
  fi
fi
log "uploads archive OK ($(du -h "$OUT/appdata.tar.gz" | cut -f1))"

# ── 3. server environment ──────────────────────────────────────────────────
if [[ -f "$DIR/.env" ]]; then
  cp "$DIR/.env" "$OUT/env"
  chmod 600 "$OUT/env"
fi

# ── 4. manifest ────────────────────────────────────────────────────────────
{
  echo "backup_stamp=$STAMP"
  echo "taken_at_utc=$(date -u +%FT%TZ)"
  echo "backend=$BACKEND"
  echo "database=$PG_DB"
  if [[ "$BACKEND" == docker ]]; then
    echo "pg_dump=docker compose exec db pg_dump (postgres:16-alpine)"
  else
    echo "pg_dump=$(pg_dump --version)"
  fi
  ROW_COUNTS=""
  for pair in $counts_before; do
    name=${pair%%=*}
    before=${pair#*=}
    after=$(grep -E "^$name=" <<<"$counts_after" | cut -d= -f2 || true)
    [[ -n "$after" ]] || after="$before"
    echo "$name=$before..$after"
    ROW_COUNTS="${ROW_COUNTS}${name}=${before}..${after};"
  done
  ROW_COUNTS=${ROW_COUNTS%;}
} > "$OUT/manifest.txt"
chmod 600 "$OUT/manifest.txt"

# ── 5. checksums (re-read from disk: catches silent write corruption) ──────
(
  cd "$OUT"
  files=(db.sql.gz appdata.tar.gz manifest.txt)
  if [[ -f env ]]; then files+=(env); fi
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "${files[@]}" > SHA256SUMS
    sha256sum -c SHA256SUMS >/dev/null
  else
    shasum -a 256 "${files[@]}" > SHA256SUMS
    shasum -a 256 -c SHA256SUMS >/dev/null
  fi
  chmod 600 SHA256SUMS
)
CHECKSUMS_OK=1

# ── 6. retention: prune only now that the new backup is verified ───────────
removed=0
while IFS= read -r old; do
  [[ -n "$old" ]] || continue
  rm -rf -- "$old"
  removed=$((removed + 1))
done < <(find "$DIR/backups" -mindepth 1 -maxdepth 1 -type d -name '20*' -print | sort -r | tail -n +$((KEEP + 1)))

# NOTE: do not use "-exec basename {} +": with more than one path basename
# treats the second path as a suffix and silently drops it. sed is portable and
# handles every match.
kept=$(find "$DIR/backups" -mindepth 1 -maxdepth 1 -type d -name '20*' -print 2>/dev/null \
  | sed 's#^.*/##' | sort | tr '\n' ' ')

log "backup OK -> $OUT ($(du -sh "$OUT" | cut -f1))"
if [[ "$removed" -gt 0 ]]; then
  log "pruned $removed old backup(s) beyond KEEP=$KEEP"
fi
log "kept: $kept"
