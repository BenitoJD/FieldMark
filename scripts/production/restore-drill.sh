#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Restore drill — prove that a backup can actually be restored, without
# touching the live database.
#
# Restores the newest (or a given) backup folder into a disposable scratch
# database, verifies the schema and per-table row counts against the backup's
# manifest.txt, then drops the scratch database again.
#
# Run it:
#   • on the VPS (docker compose stack running):
#       bash /opt/fieldmark/restore-drill.sh --docker
#   • on a dev machine with a local Postgres (libpq PG* env / DATABASE_URL):
#       scripts/production/restore-drill.sh --dir /path/to/backup-folder
#
# Options:
#   --dir <folder>   backup folder to test (default: newest under
#                    $FIELDMARK_DIR/backups)
#   --docker         use \\"docker compose exec db psql\\" (VPS mode)
#   --keep           keep the scratch database for manual inspection
#   -h, --help       show this help
#
# Exit code 0 only when the restore and every verification passed. Run this
# monthly (see docs/production/OPERATIONS.md) — an untested backup is a hope,
# not a backup.
# ─────────────────────────────────────────────────────────────────────────────
set -Eeuo pipefail
umask 077

FIELDMARK_DIR=${FIELDMARK_DIR:-/opt/fieldmark}
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.prod.yml}
MODE=local
BACKUP=""
KEEP=0
START_TS=$(date +%s)

log() { echo "[$(date -u +%FT%TZ)] $*"; }
fail() {
  DRILL_ERROR="ERROR: $*"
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

# ── restore-drill status for the admin System Health page ──────────────────
# A small world-readable key=value file (no secrets) written on every drill so
# the UI can show the last restore test without shell access.
STATUS_DIR="$FIELDMARK_DIR/backups/status"
STATUS_DRILL="$STATUS_DIR/restore-drill"
DRILL_STARTED_AT=$(date -u +%FT%TZ)
DRILL_ACTIVE=0
DRILL_ERROR=""
DRILL_TABLES=""
DRILL_CHECKS=""

status_sanitize() { printf '%s' "${1:-}" | tr '\t\n\r' '   '; }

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

record_drill_status() {
  local rc=${1:-0}
  [[ "$DRILL_ACTIVE" == "1" ]] || return 0
  local finished_at duration_ms backup_id final_error=""
  finished_at=$(date -u +%FT%TZ)
  duration_ms=$(( ( $(date +%s) - START_TS ) * 1000 ))
  backup_id=$(basename "$BACKUP")
  if (( rc != 0 )); then
    final_error=${DRILL_ERROR:-"exit $rc — see the restore drill output"}
  fi
  mkdir -p "$STATUS_DIR" 2>/dev/null || true
  write_status_kv "$STATUS_DRILL" \
    at "$finished_at" ok "$(( rc == 0 ? 1 : 0 ))" backup "$backup_id" \
    started_at "$DRILL_STARTED_AT" finished_at "$finished_at" \
    duration_ms "$duration_ms" tables "${DRILL_TABLES:-}" \
    checks "${DRILL_CHECKS:-}" error "$final_error"
  chmod 755 "$FIELDMARK_DIR/backups" "$STATUS_DIR" 2>/dev/null || true
}

usage() {
  sed -n '2,32p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) BACKUP=${2:?--dir needs a value}; shift 2 ;;
    --docker) MODE=docker; shift ;;
    --keep) KEEP=1; shift ;;
    -h|--help) usage ;;
    *) fail "unknown argument: $1 (try --help)" ;;
  esac
done

# ── choose the backup folder ──────────────────────────────────────────────
if [[ -z "$BACKUP" ]]; then
  BACKUP=$(find "$FIELDMARK_DIR/backups" -mindepth 1 -maxdepth 1 -type d -name '20*' -print 2>/dev/null | sort | tail -n 1)
  [[ -n "$BACKUP" ]] || fail "no backup folders under $FIELDMARK_DIR/backups (pass --dir)"
fi
[[ -d "$BACKUP" ]] || fail "backup folder not found: $BACKUP"
[[ -f "$BACKUP/db.sql.gz" ]] || fail "missing $BACKUP/db.sql.gz"
[[ -f "$BACKUP/appdata.tar.gz" ]] || fail "missing $BACKUP/appdata.tar.gz"

# From here on, record the outcome for the admin health page.
DRILL_ACTIVE=1
mkdir -p "$STATUS_DIR" 2>/dev/null || true
chmod 755 "$FIELDMARK_DIR/backups" "$STATUS_DIR" 2>/dev/null || true

log "restore drill for: $BACKUP (mode: $MODE)"

# ── verify artefacts first (same checks restore.sh runs) ──────────────────
if [[ -f "$BACKUP/SHA256SUMS" ]]; then
  ( cd "$BACKUP"
    if command -v sha256sum >/dev/null 2>&1; then sha256sum -c SHA256SUMS
    else shasum -a 256 -c SHA256SUMS; fi
  ) || fail "checksum verification failed"
else
  log "WARN: no SHA256SUMS — skipping checksum verification"
fi
gzip -t "$BACKUP/db.sql.gz" || fail "db.sql.gz is not valid gzip"
tar -tzf "$BACKUP/appdata.tar.gz" >/dev/null || fail "appdata.tar.gz is corrupt"
log "artefacts verified (checksums + gzip + tar)"

# ── connection plumbing (docker compose on the VPS, libpq locally) ────────
if [[ "$MODE" == docker ]]; then
  command -v docker >/dev/null 2>&1 || fail "--docker needs the docker CLI"
  [[ -f "$FIELDMARK_DIR/$COMPOSE_FILE" ]] || fail "compose file not found: $FIELDMARK_DIR/$COMPOSE_FILE"
  load_env_file "$FIELDMARK_DIR/.env"
  dc() { docker compose -f "$FIELDMARK_DIR/$COMPOSE_FILE" "$@"; }
  run_psql() {
    local db="$1"; shift
    dc exec -T db psql -U "${POSTGRES_USER:-gracewood}" -d "$db" -X -q -v ON_ERROR_STOP=1 "$@"
  }
  MAIN_CONN=postgres
else
  command -v psql >/dev/null 2>&1 || fail "psql not found (or use --docker)"
  PG_DB=${POSTGRES_DB:-gracewood_hr}
  if [[ -n "${DATABASE_URL:-}" ]]; then
    base=${DATABASE_URL%%[?]*}
    suffix=${DATABASE_URL#"${base}"}
    MAIN_CONN="${DATABASE_URL}"
  else
    MAIN_CONN=${PGDATABASE:-$PG_DB}
    base=""
    suffix=""
  fi
  run_psql() {
    local db="$1"; shift
    psql -X -q -v ON_ERROR_STOP=1 -d "$db" "$@"
  }
fi

STAMP=$(date -u +%Y%m%d%H%M%S)
SCRATCH="fieldmark_restore_drill_$STAMP"
if [[ "$MODE" == docker ]]; then
  SCRATCH_CONN="$SCRATCH"
elif [[ -n "${base:-}" ]]; then
  SCRATCH_CONN="${base%/*}/$SCRATCH${suffix}"
else
  SCRATCH_CONN="$SCRATCH"
fi

CREATED=0
cleanup() {
  local rc=$?
  trap - EXIT
  record_drill_status "$rc" || true
  if [[ "$CREATED" == "1" && "$KEEP" != "1" ]]; then
    log "dropping scratch database $SCRATCH"
    run_psql "$MAIN_CONN" -c "drop database if exists \"$SCRATCH\" with (force)" >/dev/null 2>&1 || true
  elif [[ "$KEEP" == "1" && "$CREATED" == "1" ]]; then
    log "keeping scratch database $SCRATCH (--keep)"
  fi
  exit $rc
}
trap cleanup EXIT

# ── create the scratch database ───────────────────────────────────────────
log "creating scratch database $SCRATCH"
run_psql "$MAIN_CONN" -c "create database \"$SCRATCH\"" >/dev/null
CREATED=1

# ── restore ───────────────────────────────────────────────────────────────
log "restoring $BACKUP/db.sql.gz into $SCRATCH"
gunzip -c "$BACKUP/db.sql.gz" | run_psql "$SCRATCH_CONN" >/dev/null || fail "restore into $SCRATCH failed"
log "dump replayed without SQL errors"

# ── structural checks ─────────────────────────────────────────────────────
scalar() { run_psql "$SCRATCH_CONN" -A -t -c "$1" | tr -d '[:space:]'; }

tables=$(scalar "select count(*) from information_schema.tables where table_schema='public'")
[[ -n "$tables" && "$tables" -ge 10 ]] || fail "restored schema looks incomplete: $tables public tables"
# Every table init.sql creates must have survived the round-trip.
missing=""
for t in organizations profiles teams shifts attendance leaves announcements notifications \
         settings review_cycles performance_reviews audit_logs location_pings revoked_tokens; do
  exists=$(scalar "select count(*) from information_schema.tables where table_schema='public' and table_name='$t'")
  [[ "$exists" == "1" ]] || missing="$missing $t"
done
[[ -z "$missing" ]] || fail "restored schema is missing tables:$missing"
log "schema: $tables public tables (all expected tables present)"

orgs=$(scalar "select count(*) from organizations")
[[ "$orgs" -ge 1 ]] || fail "restored database has no organization row"
admins=$(scalar "select count(*) from profiles where role='ADMIN'")
[[ "$admins" -ge 1 ]] || fail "restored database has no ADMIN account"
log "data: $orgs organization row(s), $admins admin account(s)"

ext=$(scalar "select count(*) from pg_extension where extname='pgcrypto'")
[[ "$ext" -ge 1 ]] || log "WARN: pgcrypto extension missing in restored DB"

# ── row counts vs the backup manifest (the real completeness proof) ───────
checked=0
if [[ -f "$BACKUP/manifest.txt" ]]; then
  # Read the manifest on fd 3: "docker compose exec -T psql" would otherwise
  # consume the loop's stdin in docker mode and verify only the first table.
  while IFS= read -r line <&3; do
    if [[ ! "$line" =~ ^([a-z_]+)=([0-9]+)\.\.([0-9]+)$ ]]; then continue; fi
    table=${BASH_REMATCH[1]}
    before=${BASH_REMATCH[2]}
    after=${BASH_REMATCH[3]}
    got=$(scalar "select count(*) from $table")
    if [[ -z "$got" ]]; then fail "could not count $table after restore"; fi
    if (( got < before || got > after )); then
      fail "row-count mismatch for $table: restored $got, backup captured $before..$after"
    fi
    log "  $table=$got (in $before..$after) OK"
    checked=$((checked + 1))
  done 3< "$BACKUP/manifest.txt"
  [[ "$checked" -gt 0 ]] || fail "manifest.txt contained no row counts — cannot verify completeness"
  log "row counts match the backup manifest ($checked tables)"
else
  log "WARN: no manifest.txt — structural checks only"
fi

# ── summary ───────────────────────────────────────────────────────────────
DRILL_TABLES=${tables:-}
DRILL_CHECKS=${checked:-0}
ELAPSED=$(( $(date +%s) - START_TS ))
log "RESTORE DRILL PASSED in ${ELAPSED}s — backup is restorable ($BACKUP)"
