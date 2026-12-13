import express from 'express';
import multer from 'multer';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import type { Server } from 'http';
import bcrypt from 'bcryptjs';
import { env } from './env';
import { initSchema, query, checkDbReady, closePool } from './db';
import { startCron, stopCron } from './cron';
import authRoutes from './routes/auth.routes';
import employeesRoutes from './routes/employees.routes';
import uploadsRoutes from './routes/uploads.routes';
import pingsRoutes from './routes/pings.routes';
import attendanceRoutes from './routes/attendance.routes';
import leavesRoutes from './routes/leaves.routes';
import notificationsRoutes from './routes/notifications.routes';
import settingsRoutes from './routes/settings.routes';
import organizationsRoutes from './routes/organizations.routes';
import { shiftsRouter, teamsRouter, announcementsRouter, reviewCyclesRouter, reviewsRouter } from './routes/resources.routes';
import auditRoutes from './routes/audit.routes';
import { GUIDES, renderGuideHtml } from './guides';
import {
  HttpError,
  asyncHandler,
  configureLogFile,
  createRateLimiter,
  isHealthPath,
  isLoopbackOrPrivateAddress,
  logJson,
  logJsonError,
  requestPath,
} from './util';
import { cleanupRevokedTokens } from './auth';
import { closeAllNotificationStreams } from './notifications';
import appRoutes, { androidDownloadRouter } from './routes/app.routes';
import opsRoutes from './routes/ops.routes';
import { APP_BUILD_ID, APP_NAME, APP_VERSION } from './version';

// ── log file sink ─────────────────────────────────────────────────────────
// Enable the rotating file sink before anything can log, so boot and crash
// lines land in DATA_DIR/logs/app.log as well as on stdout.
configureLogFile(env.logToFile ? path.join(env.dataDir, 'logs') : null);

// ── process-level safety nets ──────────────────────────────────────────────
// Register before doing any work so a crash during startup is still logged.
process.on('unhandledRejection', (reason) => {
  logJsonError({
    event: 'unhandled_rejection',
    error: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});

process.on('uncaughtException', (err) => {
  logJsonError({
    event: 'uncaught_exception',
    error: err.message,
    stack: err.stack,
  });
  // The process state is unknown after an uncaught exception: exit non-zero so
  // the supervisor restarts a clean instance.
  process.exit(1);
});

// ── known API routes → allowed HTTP methods ────────────────────────────────
// Express answers 404 when a path exists but was called with the wrong method.
// This small exact-shape map turns that into a proper 405 + Allow header
// without having to introspect the router stack (order: specific first).
const API_ROUTE_METHODS: Array<[RegExp, string[]]> = [
  [/^\/api\/health$/, ['GET']],
  [/^\/api\/ready$/, ['GET']],
  [/^\/api\/app\/release$/, ['GET']],
  [/^\/api\/auth\/me$/, ['GET']],
  [/^\/api\/auth\/(login|refresh|update-me|change-password|logout)$/, ['POST']],
  [/^\/api\/employees$/, ['GET', 'POST']],
  [/^\/api\/employees\/[^/]+\/(verify|offboard|reactivate|reset-password)$/, ['POST']],
  [/^\/api\/employees\/[^/]+$/, ['PATCH', 'DELETE']],
  [/^\/api\/uploads\/(avatar|logo)$/, ['POST']],
  [/^\/api\/uploads\/selfie-url\/[^/]+$/, ['GET']],
  [/^\/api\/uploads\/photo\/[^/]+\/(checkin|checkout)\/(selfie|context)$/, ['GET', 'POST']],
  [/^\/api\/uploads\/selfie\/[^/]+$/, ['GET', 'POST']],
  [/^\/api\/pings\/token$/, ['POST']],
  [/^\/api\/attendance\/(open|active)$/, ['GET']],
  [/^\/api\/attendance$/, ['GET', 'POST']],
  [/^\/api\/attendance\/[^/]+$/, ['PATCH', 'DELETE']],
  [/^\/api\/pings$/, ['GET', 'POST']],
  [/^\/api\/leaves\/balance$/, ['GET']],
  [/^\/api\/leaves$/, ['GET', 'POST']],
  [/^\/api\/leaves\/[^/]+$/, ['PATCH', 'DELETE']],
  [/^\/api\/ops\/system-health$/, ['GET']],
  [/^\/api\/ops\/geocode-health$/, ['GET']],
  [/^\/api\/notifications\/preferences$/, ['GET', 'PUT']],
  [/^\/api\/notifications\/(unread-count|counts|stats|stream)$/, ['GET']],
  [/^\/api\/notifications\/(bulk|read-all)$/, ['POST']],
  [/^\/api\/notifications$/, ['GET', 'POST', 'DELETE']],
  [/^\/api\/notifications\/[^/]+$/, ['PATCH', 'DELETE']],
  [/^\/api\/settings\/user-prefs\/notification$/, ['GET', 'PUT']],
  [/^\/api\/settings$/, ['GET']],
  [/^\/api\/settings\/[^/]+$/, ['GET', 'PUT', 'DELETE']],
  [/^\/api\/organizations\/current$/, ['GET', 'PATCH']],
  [/^\/api\/(shifts|teams|announcements|review-cycles|reviews)$/, ['GET', 'POST']],
  [/^\/api\/(shifts|teams|announcements|review-cycles|reviews)\/[^/]+$/, ['PATCH', 'DELETE']],
  // Audit Trail is read-only: GET everywhere, and any other method on these
  // paths is answered with 405 + Allow (never a silent SPA fallback).
  [/^\/api\/audit$/, ['GET']],
  [/^\/api\/audit\/tables$/, ['GET']],
  [/^\/api\/audit\/export\.csv$/, ['GET']],
  [/^\/api\/audit\/record\/[^/]+\/[^/]+$/, ['GET']],
  [/^\/api\/audit\/[^/]+$/, ['GET']],
];

function allowedMethodsForApiPath(pathname: string): string[] | null {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  for (const [pattern, methods] of API_ROUTE_METHODS) {
    if (pattern.test(normalized)) return methods;
  }
  return null;
}

/** Generic, non-leaking message per 4xx status (parser/library text never used). */
function genericClientErrorMessage(status: number): string {
  switch (status) {
    case 400: return 'Bad request';
    case 401: return 'Unauthorized';
    case 403: return 'Forbidden';
    case 404: return 'Not found';
    case 405: return 'Method not allowed';
    case 408: return 'Request timeout';
    case 409: return 'Conflict';
    case 413: return 'Payload too large';
    case 415: return 'Unsupported media type';
    case 422: return 'Unprocessable entity';
    case 429: return 'Too many requests';
    default: return 'Request failed';
  }
}

// ── boot helpers ───────────────────────────────────────────────────────────
/**
 * Create the upload storage tree with sane permissions. Selfies are private
 * captures (0700); avatars/logos are public-ish (0750). Existing directories
 * are tightened too (a git checkout ships them world-readable).
 */
function ensureDataDirs(): void {
  const targets: Array<[string, number]> = [
    [env.dataDir, 0o750],
    [path.join(env.dataDir, 'avatars'), 0o750],
    [path.join(env.dataDir, 'logos'), 0o750],
    [path.join(env.dataDir, 'selfies'), 0o700],
  ];
  for (const [dir, mode] of targets) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode });
      const current = fs.statSync(dir).mode & 0o777;
      if (current !== mode) fs.chmodSync(dir, mode);
    } catch (err) {
      console.warn(
        '[server] could not prepare data dir ' + dir + ': ' +
        (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}

/**
 * Production-only startup audit (warnings, never fatal):
 *  - active ADMIN accounts still using the bootstrap/default password
 *  - leftover demo accounts (@gw.demo) that should be cleaned up before go-live
 */
async function auditProductionSafety(): Promise<void> {
  if (!env.isProduction) return;
  try {
    const { rows: admins } = await query<{ email: string; password_hash: string }>(
      "select email, password_hash from profiles where role = 'ADMIN' and status = 'ACTIVE' and password_hash is not null",
    );
    const defaultPasswords = Array.from(
      new Set([env.seedAdminPassword, 'gracewood123'].filter((p): p is string => Boolean(p))),
    );
    const weakAdmins: string[] = [];
    for (const admin of admins) {
      for (const candidate of defaultPasswords) {
        if (await bcrypt.compare(candidate, admin.password_hash)) {
          weakAdmins.push(admin.email);
          break;
        }
      }
    }
    if (weakAdmins.length > 0) {
      console.warn(
        '[security] WARNING: ' + weakAdmins.length + ' active ADMIN account(s) still use a default/bootstrap ' +
        'password (' + weakAdmins.join(', ') + '). Change them before going live.',
      );
    }
    const { rows: demoRows } = await query<{ count: number }>(
      "select count(*)::int as count from profiles where lower(email) like '%@gw.demo'",
    );
    const demoCount = demoRows[0]?.count ?? 0;
    if (demoCount > 0) {
      console.warn(
        '[security] WARNING: ' + demoCount + ' demo account(s) with @gw.demo addresses exist. ' +
        'Disable or delete them before going live.',
      );
    }
  } catch (err) {
    console.warn(
      '[security] startup account audit skipped: ' +
      (err instanceof Error ? err.message : String(err)),
    );
  }
}

// ── middleware factories ───────────────────────────────────────────────────
/** Strict CSP that works for the SPA (external /boot.js + /registerSW.js, no inline JS). */
function buildContentSecurityPolicy(): string {
  const directives = [
    "default-src 'self'",
    // Strict: no 'unsafe-inline', no 'unsafe-eval'. Inline boot scripts are
    // external files and every asset is same-origin (fonts self-hosted).
    "script-src 'self'",
    // React style attributes and the server-rendered guide pages need inline styles.
    "style-src 'self' 'unsafe-inline'",
    // "style-src-attr 'unsafe-inline'", // covered by style-src above
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    "connect-src 'self'" + (env.cspConnectSrc.length > 0 ? ' ' + env.cspConnectSrc.join(' ') : ''),
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  return directives.join('; ');
}
const CONTENT_SECURITY_POLICY = buildContentSecurityPolicy();

/** Baseline security headers for every response, static files included. */
function securityHeaders(): express.RequestHandler {
  return (req, res, next) => {
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Permissions-Policy',
      'geolocation=(self), camera=(self), microphone=(), payment=(), usb=()',
    );
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Internal HR tool: keep it out of search-engine indexes entirely.
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    // HSTS only over TLS: sending it on plain-HTTP responses is ignored anyway,
    // but it would be wrong behind a broken proxy chain and is easy to get right.
    if (req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

/** Cache policy: API responses are never cached; SPA shell revalidates. */
function cachePolicyHeaders(): express.RequestHandler {
  return (req, res, next) => {
    const pathname = requestPath(req);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
    } else if (pathname === '/' || pathname === '/index.html' || pathname.startsWith('/how-to-use/')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
    next();
  };
}

/** Cache-Control for files served by express.static (overrides the default max-age=0). */
function staticCacheControl(res: express.Response, filePath: string): void {
  const normalized = filePath.split(path.sep).join('/');
  if (/\/assets\//.test(normalized)) {
    // Content-hashed bundles: safe to cache forever.
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (/\/fonts\//.test(normalized)) {
    res.setHeader('Cache-Control', 'public, max-age=2592000');
  } else if (/\.(png|jpe?g|webp|gif|svg|ico|woff2?)$/i.test(normalized)) {
    res.setHeader('Cache-Control', 'public, max-age=604800');
  } else {
    // boot.js / registerSW.js / sw.js / manifest.json: must revalidate so a
    // deploy is picked up immediately.
    res.setHeader('Cache-Control', 'no-cache');
  }
}

/** Paths that should not produce a request log line (LB probes + static assets). */
const QUIET_PATH_PATTERNS = [
  /^\/api\/health$/,
  /^\/api\/ready$/,
  /^\/assets\//,
  /^\/fonts\//,
  /^\/img\//,
  /^\/files\//,
  /^\/sw\.js$/,
  /^\/registerSW\.js$/,
  /^\/boot\.js$/,
  /^\/manifest\.json$/,
  /^\/favicon\.ico$/,
];

/**
 * Minimal structured request logging (one JSON line per request) with an
 * X-Request-Id echoed back. Only method/path/status/duration/IP are logged —
 * never query strings, bodies, tokens or selfie data. Health probes and static
 * assets stay quiet so production logs only contain meaningful traffic.
 */
function requestLogging(): express.RequestHandler {
  const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,128}$/;
  return (req, res, next) => {
    const startedAt = process.hrtime.bigint();
    const incoming = req.get('x-request-id');
    const requestId = incoming && REQUEST_ID_RE.test(incoming) ? incoming : randomUUID();
    (req as any).requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    if (!env.logRequests) return next();
    res.on('finish', () => {
      try {
        const pathname = requestPath(req);
        if (QUIET_PATH_PATTERNS.some(pattern => pattern.test(pathname))) return;
        const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        logJson({
          level: res.statusCode >= 500 ? 'error' : 'info',
          event: 'request',
          request_id: requestId,
          method: req.method,
          path: pathname,
          status: res.statusCode,
          duration_ms: Math.round(durationMs * 10) / 10,
          ip: req.ip,
        });
      } catch {
        /* logging must never break a request */
      }
    });
    next();
  };
}

// ── graceful shutdown ──────────────────────────────────────────────────────
let httpServer: Server | null = null;
let shuttingDown = false;
let shutdownForceTimer: NodeJS.Timeout | null = null;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logJson({ level: 'info', event: 'shutdown_started', signal, uptime_s: Math.round(process.uptime()) });

  // Last-resort watchdog: never hang forever on a stuck request/socket.
  shutdownForceTimer = setTimeout(() => {
    logJsonError({ event: 'shutdown_forced', signal, timeout_ms: env.shutdownTimeoutMs });
    process.exit(1);
  }, env.shutdownTimeoutMs);
  shutdownForceTimer.unref();

  try {
    await stopCron();
  } catch (err) {
    logJsonError({ event: 'shutdown_cron_error', error: errorText(err) });
  }

  // SSE responses are long-lived; httpServer.close() waits for open sockets, so
  // end every notification stream explicitly before closing the server.
  try {
    closeAllNotificationStreams();
  } catch (err) {
    logJsonError({ event: 'shutdown_stream_error', error: errorText(err) });
  }

  try {
    await new Promise<void>((resolve) => {
      if (!httpServer) return resolve();
      httpServer.close(() => resolve());
      // Keep-alive sockets would otherwise hold the callback for ages; idle
      // connections are closed now, in-flight requests are allowed to finish.
      httpServer.closeIdleConnections();
    });
  } catch (err) {
    logJsonError({ event: 'shutdown_http_error', error: errorText(err) });
  }

  try {
    await closePool();
  } catch (err) {
    logJsonError({ event: 'shutdown_pool_error', error: errorText(err) });
  }

  if (shutdownForceTimer) clearTimeout(shutdownForceTimer);
  logJson({ level: 'info', event: 'shutdown_complete', signal });
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

// ── application ────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  ensureDataDirs();

  if (env.isProduction && !fs.existsSync(path.join(env.staticDir, 'index.html'))) {
    console.warn(
      '[server] WARNING: STATIC_DIR contains no index.html (' + env.staticDir + ') — ' +
      'the SPA will not be served. Check STATIC_DIR.',
    );
  }

  await initSchema();

  // Auto-seed an empty database (org + admin + defaults) so a fresh
  // `docker compose up` is usable without a manual seed step.
  const { seedAll, backfillSettings } = await import('./db/seed');
  const { rows: orgRows } = await query('select count(*)::int as count from organizations');
  if (orgRows[0].count === 0) {
    await seedAll();
    console.log('[server] database was empty — seeded automatically');
  }
  // Idempotent data backfills for EXISTING databases: competency descriptions
  // in review_config (the Review Settings page crashed without them) and the
  // canonical notification_config shape. Safe to run on every boot.
  await backfillSettings();
  // Drop revocation rows that are already past the token's own expiry.
  await cleanupRevokedTokens();

  // Production hygiene warnings (default admin password, leftover demo users).
  await auditProductionSafety();

  startCron();

  const app = express();
  app.disable('x-powered-by');
  // Behind Caddy (TLS termination): honor X-Forwarded-Proto/For so minted
  // selfie URLs use https, req.secure/HSTS and req.ip work correctly.
  app.set('trust proxy', env.trustProxy);

  // Order matters: request id + logging first, then headers, then body parsing.
  app.use(requestLogging());
  app.use(securityHeaders());
  app.use(cachePolicyHeaders());
  app.use(express.json({ limit: '2mb' }));

  // CORS: the SPA may live on a different origin in dev; in production the
  // same server usually serves it, making CORS moot.
  app.use(cors({
    origin: env.corsOrigins.includes('*') ? true : env.corsOrigins,
    credentials: false,
  }));

  // ── rate limiting (in-memory, no external dependency) ───────────────────
  // Global per-IP budget for the whole API; stricter budgets for auth and
  // uploads; local health probes are exempt so a container runtime polling
  // /api/ready never burns a client's budget.
  const globalApiLimiter = createRateLimiter({
    name: 'api-global',
    windowMs: env.rateLimitWindowMs,
    max: env.rateLimitMax,
    skip: (req) =>
      !env.rateLimitEnabled ||
      req.method === 'OPTIONS' ||
      (isHealthPath(req) && isLoopbackOrPrivateAddress(req.ip)),
  });
  const authLimiter = createRateLimiter({
    name: 'api-auth',
    windowMs: env.rateLimitWindowMs,
    max: env.authRateLimitMax,
    skip: (req) => !env.rateLimitEnabled || req.method === 'OPTIONS',
  });
  const uploadLimiter = createRateLimiter({
    name: 'api-uploads',
    windowMs: env.rateLimitWindowMs,
    max: env.uploadRateLimitMax,
    skip: (req) => !env.rateLimitEnabled || req.method !== 'POST',
  });
  app.use('/api', globalApiLimiter);
  app.use('/api/auth', authLimiter);
  app.use('/api/uploads', uploadLimiter);

  // Public files (avatars, org logos) — non-sensitive, mirror upstream's
  // public buckets. Selfies are NOT exposed here (data/selfies is private,
  // served only via /api/uploads/selfie with auth or a scoped token).
  app.use('/files/avatars', express.static(path.join(env.dataDir, 'avatars'), {
    setHeaders: staticCacheControl,
  }));
  app.use('/files/logos', express.static(path.join(env.dataDir, 'logos'), {
    setHeaders: staticCacheControl,
  }));

  // Signed Android APK for the in-app updater. Public by design (it is the
  // client everyone already has); the limiter keeps it from being abused as a
  // bandwidth amplifier. The manifest that points here is /api/app/release.
  app.use(
    '/downloads/android',
    createRateLimiter({
      name: 'apk-download',
      windowMs: 60_000,
      max: 30,
      skip: req => !env.rateLimitEnabled || req.method !== 'GET',
    }),
  );
  app.use('/downloads/android', androidDownloadRouter);

  app.use('/api/auth', authRoutes);
  app.use('/api/employees', employeesRoutes);
  app.use('/api/uploads', uploadsRoutes);
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/pings', pingsRoutes);
  app.use('/api/leaves', leavesRoutes);
  app.use('/api/notifications', notificationsRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/organizations', organizationsRoutes);
  app.use('/api/shifts', shiftsRouter);
  app.use('/api/teams', teamsRouter);
  app.use('/api/announcements', announcementsRouter);
  app.use('/api/review-cycles', reviewCyclesRouter);
  app.use('/api/reviews', reviewsRouter);
  app.use('/api/audit', auditRoutes);
  app.use('/api/ops', opsRoutes);
  app.use('/api/app', appRoutes);

  // Liveness: process is up; deliberately does NOT touch the database.
  // Version/uptime make a deployed instance identifiable from any monitor.
  app.get('/api/health', (_req, res) => res.json({
    ok: true,
    app: APP_NAME,
    version: APP_VERSION,
    build: APP_BUILD_ID,
    uptime_s: Math.round(process.uptime()),
  }));

  // Readiness: the instance can serve traffic (database round-trip works).
  // 503 while the database is unreachable so load balancers stop routing here.
  app.get('/api/ready', asyncHandler(async (_req, res) => {
    const db = await checkDbReady();
    if (!db.ok && db.error) {
      logJsonError({ event: 'readiness_failed', error: db.error, latency_ms: db.latencyMs });
    }
    res.status(db.ok ? 200 : 503).json({
      ok: db.ok,
      status: db.ok ? 'ready' : 'not_ready',
      app: APP_NAME,
      version: APP_VERSION,
      uptime_s: Math.round(process.uptime()),
      db: {
        ok: db.ok,
        latency_ms: db.latencyMs,
        ...(db.ok ? {} : { error: 'database_unavailable' }),
      },
      timestamp: new Date().toISOString(),
    });
  }));

  // In-app user guides for the "View Guide" buttons (registered BEFORE the
  // SPA catch-all so /how-to-use/<slug> serves a real guide page).
  app.get('/how-to-use/:slug', (req, res) => {
    // GUIDES is a plain object literal: '__proto__', 'constructor', 'toString'
    // … are inherited truthy members and renderGuideHtml would throw on them
    // (public 500 + log amplification). Only own keys are guides.
    const guide = Object.prototype.hasOwnProperty.call(GUIDES, req.params.slug)
      ? GUIDES[req.params.slug]
      : undefined;
    if (!guide) return res.redirect('/');
    res.send(renderGuideHtml(guide, req.params.slug));
  });

  // Production: serve the built SPA. Client-side routing is hash-based,
  // so any unknown non-API GET falls through to index.html.
  const spaIndex = path.join(env.staticDir, 'index.html');
  if (fs.existsSync(spaIndex)) {
    app.use(express.static(env.staticDir, { index: false, setHeaders: staticCacheControl }));
    app.get('*', (req, res, next) => {
      // A deleted/renamed bundle must be a 404 so deploys and lazyWithReload
      // failures are diagnosable; returning the SPA shell produced a bogus 200
      // and a MIME/SyntaxError in the browser.
      if (/^\/assets\//.test(req.path) || /\.[a-z0-9]{2,6}$/i.test(req.path)) return next();
      // API paths must fall through to the JSON 404 handler below. Check the
      // bare '/api' too: startsWith('/api/') left GET /api returning the SPA
      // shell with a 200, which broke every API client expecting JSON.
      if (req.path === '/api' || req.path.startsWith('/api/')) return next();
      // The SPA shell must always revalidate: it references hashed bundles.
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(spaIndex);
    });
  }

  // 404 for unknown API routes; 405 + Allow when the path exists with another
  // method (e.g. GET on POST /api/auth/login).
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path !== '/api' && !req.path.startsWith('/api/')) return next();
    const allowed = allowedMethodsForApiPath(req.path);
    if (allowed && !allowed.includes(req.method)) {
      const allowHeader = allowed.includes('GET') ? [...allowed, 'HEAD'] : allowed;
      res.setHeader('Allow', allowHeader.join(', '));
      return res.status(405).json({ error: 'Method ' + req.method + ' not allowed for ' + req.path });
    }
    return res.status(404).json({ error: 'Not found' });
  });

  // Error handler
  app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (res.headersSent) return;
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    const name = err?.name ?? '';
    const code = err?.code ?? '';
    const type = typeof err?.type === 'string' ? err.type : '';
    const reportedStatus =
      typeof err?.status === 'number' ? err.status :
      typeof err?.statusCode === 'number' ? err.statusCode : undefined;
    // Malformed JWTs → 401; invalid uuid / bad enum casts → 400
    if (err instanceof multer.MulterError) {
      // Multer's own text is safe (no internals); an oversized file is a 413.
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({ error: err.message });
    }
    if (/Only .*images are allowed/.test(String(err?.message ?? ''))) {
      return res.status(400).json({ error: err.message });
    }
    if (name === 'JsonWebTokenError' || name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    // body-parser: malformed JSON → 400, over-limit body → 413. The parser's
    // own message contains request/parser internals, so return a generic one.
    if (type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Malformed JSON in request body' });
    }
    if (type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload too large' });
    }
    if (type === 'encoding.unsupported' || type === 'charset.unsupported') {
      return res.status(415).json({ error: 'Unsupported content encoding' });
    }
    if (code === '22P02' || code === '22007' || code === '22008') {
      return res.status(400).json({ error: 'Invalid identifier or date format' });
    }
    // PostgreSQL integrity errors: map to proper 4xx statuses with a stable,
    // non-leaking message (raw "violates not-null constraint …" text must never
    // surface as a 500).
    if (code === '23502') {
      return res.status(400).json({ error: 'A required field is missing' });
    }
    if (code === '23503') {
      return res.status(400).json({ error: 'A referenced record does not exist' });
    }
    if (code === '23514') {
      return res.status(400).json({ error: 'Invalid value (database constraint)' });
    }
    if (code === '23505') {
      return res.status(409).json({ error: 'A record with this unique value already exists' });
    }
    // Honour an explicit err.status/err.statusCode (http-errors, body-parser,
    // upstream middleware). 4xx gets a generic message so library text never
    // leaks; 5xx is treated as an internal error below.
    if (reportedStatus !== undefined && reportedStatus >= 400 && reportedStatus < 500) {
      return res.status(reportedStatus).json({ error: genericClientErrorMessage(reportedStatus) });
    }
    // 5xx: log the full detail (with stack) server-side only; the client gets a
    // generic message in production so internals never leak.
    const message = err instanceof Error ? err.message : 'Internal server error';
    logJsonError({
      event: 'request_failed',
      request_id: (req as any).requestId,
      method: req.method,
      path: requestPath(req),
      status: 500,
      error: message,
      error_code: typeof code === 'string' && code ? code : undefined,
      stack: err instanceof Error ? err.stack : undefined,
    });
    return res.status(500).json({ error: env.isProduction ? 'Internal server error' : message });
  });

  httpServer = app.listen(env.port, () => {
    logJson({
      level: 'info',
      event: 'listening',
      port: env.port,
      app: APP_NAME,
      version: APP_VERSION,
      build: APP_BUILD_ID,
      env: env.nodeEnv,
      static_dir: env.staticDir,
      data_dir: env.dataDir,
      trust_proxy: env.trustProxy,
      rate_limit_per_minute: env.rateLimitEnabled ? env.rateLimitMax : 'disabled',
    });
  });
  httpServer.on('error', (err) => {
    logJsonError({ event: 'listen_error', port: env.port, error: errorText(err) });
    process.exit(1);
  });
}

main().catch(err => {
  logJsonError({ event: 'fatal', error: errorText(err), stack: err instanceof Error ? err.stack : undefined });
  process.exit(1);
});
