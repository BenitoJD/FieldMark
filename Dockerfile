# syntax=docker/dockerfile:1.7
# ─────────────────────────────────────────────────────────────────────────────
# Grace Wood Industry HR — single-container production image
#
# One container serves both the built SPA (Vite) and the Express API, so the
# browser talks to one origin and no CORS/TLS split is needed:
#
#   browser ──https──> Caddy ──http──> this container (app:8080)
#
# Stages
#   web-build    React SPA            → /app/dist
#   server-build Express API (tsc)    → /server/dist (+ init.sql)
#   runtime      node:*-alpine, non-root user "node", tini as PID 1
#
# Build:   docker build -t ghcr.io/benitojd/fieldmark . 
# Run:     docker compose -f deploy/docker-compose.prod.yml up -d
#
# Reproducibility: every dependency install uses `npm ci` against the two
# committed lockfiles (package-lock.json for the SPA, server/package-lock.json
# for the API). The base image tag is the only floating reference — pin it by
# digest for a bit-for-bit reproducible build:
#   FROM node:22-alpine@sha256:<digest>
# ─────────────────────────────────────────────────────────────────────────────

# ── Stage 1: frontend (SPA) ─────────────────────────────────────────────────
FROM node:22-alpine AS web-build
WORKDIR /app

# Dependencies first so the layer caches until a lockfile changes.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
# The SPA is served by the same container as the API in production, so an empty
# VITE_API_URL (same-origin, relative /api/... calls) is correct. Override only
# for a split-origin deployment (e.g. CDN-hosted SPA).
ARG VITE_API_URL=""
ENV VITE_API_URL=${VITE_API_URL}
# Stamped into the bundle as the build id so a deployed client can be traced
# back to a commit (CI passes the SHA; the server reports the same value).
ARG GIT_SHA=unknown
ENV GIT_SHA=${GIT_SHA}
RUN npm run build

# ── Stage 2: server (TypeScript → CommonJS) ─────────────────────────────────
FROM node:22-alpine AS server-build
WORKDIR /server

COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY server/tsconfig.json ./
COPY server/src ./src
RUN npm run build

# ── Stage 3: runtime ────────────────────────────────────────────────────────
FROM node:22-alpine AS runtime

# tini as PID 1: forwards SIGTERM/SIGINT to node (graceful shutdown) and reaps
# orphaned children — needed because node is exec'd inside a container, not a
# shell. STOPSIGNAL below is what `docker stop` sends; tini passes it along.
RUN apk add --no-cache tini

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/dist \
    DATA_DIR=/app/data

# Runtime dependencies only (no TypeScript, tsx, @types, …).
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
 && npm cache clean --force

COPY --from=server-build /server/dist ./server-dist
COPY --from=web-build /app/dist ./dist
# Same version.json that stamped the SPA/APK: /api/app/release reports it.
COPY version.json ./version.json
# tsc does not copy non-TS assets: init.sql is read at runtime by initSchema().
COPY --from=server-build /server/src/db/init.sql ./server-dist/db/init.sql

# Uploaded selfies/avatars/logos live here. The volume is created from this
# directory, so its ownership must already be the unprivileged runtime user.
# chmod a+rX: Vite copies public/ files preserving their source mode, so a
# 0600 file in the repo (e.g. public/boot.js) would otherwise land unreadable
# for the non-root "node" user and 404/500 the SPA boot. Make every directory
# traversable and every file world-readable before dropping privileges.
RUN mkdir -p /app/data \
 && chown -R node:node /app/data /app/server-dist /app/dist \
 && chmod -R a+rX /app/dist /app/server-dist \
 && chmod 0755 /app/data
VOLUME ["/app/data"]

# Build provenance. APP_VERSION comes from version.json and is what the
# in-app updater compares against; GIT_SHA/BUILD_TIME are diagnostics. All are
# reported by /api/health and GET /api/app/release.
ARG APP_VERSION=""
ARG GIT_SHA=unknown
ARG BUILD_TIME=""
ENV APP_VERSION=${APP_VERSION} \
    GIT_SHA=${GIT_SHA} \
    BUILD_TIME=${BUILD_TIME}

# OCI metadata (CI passes the commit SHA).
LABEL org.opencontainers.image.title="Grace Wood Industry HR" \
      org.opencontainers.image.description="Internal HR system (Express API + React SPA, single container)" \
      org.opencontainers.image.source="https://github.com/benitojd/fieldmark" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      org.opencontainers.image.licenses="UNLICENSED"

# Non-root runtime. UID 1000 ("node") is what the named volume is chowned to.
USER node

EXPOSE 8080
STOPSIGNAL SIGTERM

# Liveness + DB readiness. /api/ready (DB ping) is the primary probe; the
# fallback keeps older builds working and avoids a false-unhealthy container
# if the DB is briefly unreachable during startup.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/ready >/dev/null 2>&1 \
   || wget -qO- http://127.0.0.1:8080/api/health >/dev/null 2>&1 \
   || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server-dist/index.js"]
