#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Fill a .env file with strong random secrets for Grace Wood Industry HR.
#
#   bash scripts/generate-secrets.sh            # fill placeholders / missing keys
#   bash scripts/generate-secrets.sh --force    # rotate ALL secrets (invalidates
#                                               # existing logins and DB creds!)
#   ENV_FILE=/opt/fieldmark/.env bash scripts/generate-secrets.sh
#
# Creates .env from .env.example when it does not exist. Values are written to
# the file only — they are deliberately NOT printed to the terminal/logs.
# ═════════════════════════════════════════════════════════════════════════────
set -euo pipefail

FORCE=0
[[ "${1:-}" == "--force" ]] && FORCE=1

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
ENV_FILE=${ENV_FILE:-$ROOT/.env}

command -v openssl >/dev/null 2>&1 || { echo "openssl is required" >&2; exit 1; }

if [[ ! -f "$ENV_FILE" ]]; then
  [[ -f "$ROOT/.env.example" ]] || { echo ".env.example not found in $ROOT" >&2; exit 1; }
  cp "$ROOT/.env.example" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "created $ENV_FILE from .env.example"
fi
chmod 600 "$ENV_FILE"

# set_kv <key> <value>: replace the key in place, or append when absent.
set_kv() {
  local key=$1 value=$2 tmp
  tmp=$(mktemp)
  if grep -q "^$key=" "$ENV_FILE"; then
    awk -v k="$key" -v v="$value" -F= 'BEGIN{OFS="="} $1==k {print k "=" v; next} {print}' "$ENV_FILE" > "$tmp"
  else
    cp "$ENV_FILE" "$tmp"
    printf '%s=%s\n' "$key" "$value" >> "$tmp"
  fi
  mv "$tmp" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}

# Needed only when the current value is missing or a documented placeholder.
needs_secret() {
  local key=$1 current
  current=$(grep -E "^$key=" "$ENV_FILE" | head -n1 | cut -d= -f2- || true)
  [[ "$FORCE" == "1" ]] && return 0
  [[ -z "$current" ]] && return 0
  [[ "$current" == *"replace-with"* || "$current" == *"change-me"* || "$current" == *"example"* ]] && return 0
  return 1
}

changed=0
if needs_secret JWT_SECRET; then
  set_kv JWT_SECRET "$(openssl rand -hex 32)"; changed=$((changed + 1)); echo "  generated JWT_SECRET"
fi
if needs_secret POSTGRES_PASSWORD; then
  set_kv POSTGRES_PASSWORD "$(openssl rand -hex 24)"; changed=$((changed + 1)); echo "  generated POSTGRES_PASSWORD"
fi
if needs_secret SEED_ADMIN_PASSWORD; then
  set_kv SEED_ADMIN_PASSWORD "$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)"
  changed=$((changed + 1))
  echo "  generated SEED_ADMIN_PASSWORD"
fi

echo
if [[ "$changed" -eq 0 ]]; then
  echo "No placeholder secrets found in $ENV_FILE — nothing changed."
  echo "Use --force to rotate anyway (invalidates sessions and database access)."
else
  echo "Wrote $changed secret(s) to $ENV_FILE (not printed)."
fi
echo "Read the bootstrap admin password with:"
echo "  sed -n 's/^SEED_ADMIN_PASSWORD=//p' $ENV_FILE"
echo "Never commit $ENV_FILE."
