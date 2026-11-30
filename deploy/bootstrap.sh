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
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

PUBKEY="${1:?usage: bootstrap.sh '<ssh public key line>' [ghcr-user] [ghcr-token]}"
GHCR_USER="${2:-}"
GHCR_TOKEN="${3:-}"

[[ $EUID -eq 0 ]] || { echo "Run as root (ssh root@...)"; exit 1; }

echo "── 1/7  System update"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get -y upgrade

echo "── 2/7  Swap (2 GB) so 1 GB RAM is never the ceiling"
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

echo "── 3/7  Docker Engine + compose plugin"
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || { echo "compose plugin missing"; exit 1; }
systemctl enable --now docker >/dev/null 2>&1 || true

echo "── 4/7  Firewall (SSH, HTTP, HTTPS, app port while DNS is pending)"
apt-get -y -qq install ufw
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp  >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 8080/tcp >/dev/null
ufw --force enable >/dev/null
ufw status | head -8

echo "── 5/7  Authorize the deploy key"
install -d -m 700 /root/.ssh
touch /root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
grep -qxF "$PUBKEY" /root/.ssh/authorized_keys || echo "$PUBKEY" >> /root/.ssh/authorized_keys
echo "   deploy key authorized"

echo "── 6/7  App directory + secrets"
install -d -m 755 /opt/fieldmark
if [[ ! -f /opt/fieldmark/.env ]]; then
  JWT=$(openssl rand -hex 32)
  PGP=$(openssl rand -hex 16)
  cat > /opt/fieldmark/.env <<ENV
# Grace Wood Industry HR — server secrets (generated $(date -u +%FT%TZ))
JWT_SECRET=$JWT
POSTGRES_PASSWORD=$PGP
POSTGRES_USER=gracewood
POSTGRES_DB=gracewood_hr
SEED_ADMIN_EMAIL=admin@gracewood.example
SEED_ADMIN_PASSWORD=gracewood123
ORG_NAME=Grace Wood Industry
# DOMAIN=hr.yourdomain.com        # set this when enabling the https profile
ENV
  chmod 600 /opt/fieldmark/.env
  echo "   .env created (JWT_SECRET + database password generated)"
  echo "   !! Default admin login will be admin@gracewood.example / gracewood123"
  echo "   !! Change that password after first sign-in."
else
  echo "   .env already exists — left untouched"
fi

echo "── 7/7  Container registry login (only for a PRIVATE repository)"
if [[ -n "$GHCR_TOKEN" ]]; then
  echo "$GHCR_TOKEN" | docker login ghcr.io -u "${GHCR_USER:?github username required with token}" --password-stdin
  echo "   logged in to ghcr.io as $GHCR_USER"
else
  echo "   skipped (public repository does not need it)"
fi

echo
echo "Bootstrap complete. Next steps:"
echo "  1. Add GitHub repo secrets: VPS_HOST=$SSH_CONNECTION IP, VPS_USER=root,"
echo "     VPS_SSH_KEY=<contents of the private deploy key>"
echo "  2. Push to main — GitHub Actions builds and deploys automatically."
echo "  3. App will be at http://$(curl -s ifconfig.me || echo SERVER_IP):8080"
