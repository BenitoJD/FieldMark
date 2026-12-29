#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# ONE-TIME setup for a fresh Ubuntu 22.04/24.04 VPS running Grace Wood HR.
#
# Usage (from your Mac, from the deploy/ folder):
#   cat bootstrap.sh | ssh root@SERVER_IP 'bash -s --' \
#     "ssh-ed25519 AAAA...paste-your-public-key..." \
#     [github-username] [github-PAT-with-read:packages]
#
# The GitHub arguments are only needed if the repository is PRIVATE (so the
# server can pull the app image from GitHub Container Registry).
#
# Idempotent: safe to run again; it never overwrites /opt/fieldmark/.env.
# Secrets are generated with openssl and never printed to the console/logs —
# read them on the server with:
#   sed -n 's/^JWT_SECRET=//p; s/^SEED_ADMIN_PASSWORD=//p' /opt/fieldmark/.env
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

PUBKEY=${1:?usage: bootstrap.sh '<ssh public key line>' [ghcr-user] [ghcr-token]}
GHCR_USER=${2:-}
GHCR_TOKEN=${3:-}

[[ $EUID -eq 0 ]] || { echo "Run as root (ssh root@...)"; exit 1; }

echo "── 1/8  System update"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get -y upgrade

echo "── 2/8  Swap (2 GB) so 1 GB RAM is never the ceiling"
if ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "   swap created"
else
  echo "   swap already present"
fi

echo "── 3/8  Docker Engine + compose plugin"
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || { echo "compose plugin missing"; exit 1; }
systemctl enable --now docker >/dev/null 2>&1 || true

echo "── 4/8  Firewall (22 + 80 + 443 only)"
apt-get -y -qq install ufw
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp  >/dev/null
ufw allow 443/tcp >/dev/null
# The app must never be reachable directly on 8080: Caddy proxies to it on the
# loopback interface (APP_BIND=127.0.0.1:8080). Clean up the legacy rule if an
# older bootstrap opened it.
ufw --force delete allow 8080/tcp >/dev/null 2>&1 || true
ufw --force enable >/dev/null
ufw status | head -8

echo "── 5/8  Authorize the deploy key"
install -d -m 700 /root/.ssh
touch /root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
grep -qxF "$PUBKEY" /root/.ssh/authorized_keys || echo "$PUBKEY" >> /root/.ssh/authorized_keys
echo "   deploy key authorized"

echo "── 6/8  App directory + secrets"
install -d -m 755 /opt/fieldmark
install -d -m 700 /opt/fieldmark/backups
if [[ ! -f /opt/fieldmark/.env ]]; then
  JWT=$(openssl rand -hex 32)
  PGP=$(openssl rand -hex 24)
  ADMINPW=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)
  cat > /opt/fieldmark/.env <<ENV
# Grace Wood Industry HR — server environment (generated $(date -u +%FT%TZ))
# Never commit this file. docs/production/ENVIRONMENT.md documents every key.

# ── Required secrets ───────────────────────────────────────────────────────
JWT_SECRET=$JWT
POSTGRES_PASSWORD=$PGP

# ── Database ───────────────────────────────────────────────────────────────
POSTGRES_USER=gracewood
POSTGRES_DB=gracewood_hr

# ── Bootstrap admin (created by the auto-seed on first boot) ───────────────
SEED_ADMIN_EMAIL=admin@gracewood.example
SEED_ADMIN_PASSWORD=$ADMINPW
ORG_NAME=Grace Wood Industry

# ── Network ────────────────────────────────────────────────────────────────
# Loopback only: Caddy (https profile) is the only public entry point.
APP_BIND=127.0.0.1:8080
TRUST_PROXY=1
DATABASE_SSL=false
# The Capacitor Android app runs from WebView origin https://localhost, so
# production must allow it to call the API cross-origin.
CORS_ORIGINS=https://localhost

# ── HTTPS (uncomment once DNS points at this server) ───────────────────────
# DOMAIN=hr.example.com
# ACME_EMAIL=ops@example.com
ENV
  chmod 600 /opt/fieldmark/.env
  echo "   .env created (JWT_SECRET, POSTGRES_PASSWORD and admin password generated)"
  echo "   !! Read the generated admin password on this server with:"
  echo "      sed -n 's/^SEED_ADMIN_PASSWORD=//p' /opt/fieldmark/.env"
else
  echo "   .env already exists — left untouched"
fi

echo "── 7/8  Deploy files"
echo "   GitHub Actions copies docker-compose.prod.yml, Caddyfile, backup.sh,"
echo "   restore.sh and restore-drill.sh to /opt/fieldmark on every release."

echo "── 8/8  Container registry login (only for a PRIVATE repository)"
if [[ -n "$GHCR_TOKEN" ]]; then
  echo "$GHCR_TOKEN" | docker login ghcr.io -u "${GHCR_USER:?github username required with token}" --password-stdin
  echo "   logged in to ghcr.io as $GHCR_USER"
else
  echo "   skipped (public repository does not need it)"
fi

echo
echo "Bootstrap complete. Next steps:"
echo "  1. Add GitHub repo secrets: VPS_HOST=<this server's IP>, VPS_USER=root,"
echo "     VPS_SSH_KEY=<contents of the private deploy key>"
echo "     See docs/production/DEPLOYMENT.md section 3."
echo "  2. Point DNS for your DOMAIN at this server, then set DOMAIN (and"
echo "     optionally ACME_EMAIL) in /opt/fieldmark/.env and enable Caddy:"
echo "       docker compose -f /opt/fieldmark/docker-compose.prod.yml --profile https up -d"
echo "  3. Push to main — GitHub Actions builds, deploys and health-checks."
echo "  4. Verify from your Mac:  curl -fsS https://DOMAIN/api/health"
echo
echo "Firewall: only 22/tcp, 80/tcp and 443/tcp are open. The app listens on"
echo "127.0.0.1:8080 and is only reachable through Caddy (HTTPS)."
