# Grace Wood Industry HR — single-container build
# Stage 1: build the React SPA
# Stage 2: build the Express server
# Stage 3: runtime — the server serves the SPA + private file storage volume

# ── Stage 1: frontend ────────────────────────────────────────────────────────
FROM node:20-alpine AS web-build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# VITE_API_URL is baked in: the API is served by the same container in
# production, so a relative origin (empty string) is correct.
ARG VITE_API_URL=""
ENV VITE_API_URL=${VITE_API_URL}
RUN npm run build

# ── Stage 2: server ──────────────────────────────────────────────────────────
FROM node:20-alpine AS server-build
WORKDIR /server
COPY server/package.json server/package-lock.json* ./
RUN npm install
COPY server/ ./
RUN npm run build

# ── Stage 3: runtime ─────────────────────────────────────────────────────────
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY server/package.json server/package-lock.json* ./
RUN npm install --omit=dev

COPY --from=server-build /server/dist ./server-dist
COPY --from=web-build /app/dist ./dist
# init.sql travels with the server (db.initSchema reads it at runtime)
COPY server/src/db/init.sql ./server-dist/db/init.sql

ENV PORT=8080
ENV STATIC_DIR=/app/dist
ENV DATA_DIR=/app/data
VOLUME ["/app/data"]

EXPOSE 8080
CMD ["node", "server-dist/index.js"]
