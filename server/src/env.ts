import path from 'path';

/** Production mode: insecure development defaults are refused outright. */
const isProduction = (process.env.NODE_ENV ?? '').trim().toLowerCase() === 'production';

/**
 * Publicly-known development secret (documented in the repo and its history).
 * It is only acceptable for local development runs — a token forged with it
 * must never be accepted by a deployed server.
 */
const DEV_JWT_SECRET = 'dev-only-secret-change-me';

/** Read an env var, treating empty/whitespace-only values as unset. */
function readEnv(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

function required(name: string, fallback?: string): string {
  const value = readEnv(name) ?? fallback;
  if (value === undefined) {
    throw new Error('Missing required environment variable: ' + name);
  }
  return value;
}

/** Parse an integer env var and fail fast on out-of-range / non-numeric values. */
function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = readEnv(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      'Invalid ' + name + ': expected an integer between ' + min + ' and ' + max + ', got "' + raw + '"',
    );
  }
  return value;
}

/** Parse a boolean env var (true/false/1/0/yes/no/on/off). */
function boolEnv(name: string, fallback: boolean): boolean {
  const raw = readEnv(name)?.toLowerCase();
  if (raw === undefined) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new Error('Invalid ' + name + ': expected a boolean (true/false), got "' + raw + '"');
}

/**
 * Resolve the JWT signing secret. Fail closed in production:
 *  - NODE_ENV=production requires an explicitly configured JWT_SECRET
 *  - the public development fallback value is rejected in production
 * In development a loud warning keeps the zero-config local workflow usable.
 */
function resolveJwtSecret(): string {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured) {
    if (isProduction && configured === DEV_JWT_SECRET) {
      throw new Error(
        'JWT_SECRET is set to the public development default — refusing to start in production. ' +
        'Generate a long random secret (e.g. openssl rand -hex 32).',
      );
    }
    return configured;
  }
  if (isProduction) {
    throw new Error(
      'Missing required environment variable: JWT_SECRET (required when NODE_ENV=production; ' +
      'refusing to sign tokens with an insecure default).',
    );
  }
  console.warn(
    '[env] WARNING: JWT_SECRET is not set — falling back to the PUBLIC development-only secret.',
  );
  console.warn(
    '[env] WARNING: anyone can forge tokens; set JWT_SECRET before exposing this server.',
  );
  return DEV_JWT_SECRET;
}

/**
 * DATABASE_URL must be a postgres:// / postgresql:// URL with a host. Parsed at
 * boot so a typo fails fast instead of surfacing as a confusing pool error.
 */
function resolveDatabaseUrl(): string {
  const url = required(
    'DATABASE_URL',
    'postgres://gracewood:gracewood@localhost:5432/gracewood',
  );
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid DATABASE_URL: not a valid URL');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('Invalid DATABASE_URL: expected a postgres:// or postgresql:// URL');
  }
  if (!parsed.hostname) {
    throw new Error('Invalid DATABASE_URL: missing host');
  }
  return url;
}

/** DATABASE_URL hostname (used only for startup warnings). */
function databaseHost(): string {
  try {
    return new URL(env.databaseUrl).hostname;
  } catch {
    return '';
  }
}

/**
 * CORS allow-list. In production the SPA is served by this same server, so the
 * default is "no cross-origin access" (empty list) rather than a wildcard — a
 * wildcard would let any website call the API with a victim's token. Dev keeps
 * the permissive wildcard for the Vite origin. CORS_ORIGINS (comma separated)
 * always wins.
 */
function resolveCorsOrigins(): string[] {
  const configured = readEnv('CORS_ORIGINS');
  if (configured) {
    const origins = configured.split(',').map(s => s.trim()).filter(Boolean);
    // A wildcard CORS policy in production is an obvious misconfiguration: the
    // API is same-origin there, and "*" lets any site read responses.
    if (isProduction && origins.includes('*')) {
      throw new Error(
        'Invalid CORS_ORIGINS: "*" is not allowed when NODE_ENV=production. ' +
        'List the exact SPA origin(s), or leave it unset (same-origin only).',
      );
    }
    return origins;
  }
  return isProduction ? [] : ['*'];
}

/**
 * Express "trust proxy" setting. Defaults to 1 (one reverse proxy such as
 * Caddy/nginx in front of the app) so req.ip / req.protocol / req.secure use
 * X-Forwarded-* correctly. TRUST_PROXY=false disables it (direct exposure),
 * a number trusts that many hops, and any other value is passed through
 * (e.g. "loopback" or a CIDR list).
 */
type TrustProxySetting = boolean | number | string;

function resolveTrustProxy(): TrustProxySetting {
  const raw = readEnv('TRUST_PROXY');
  if (raw === undefined) return 1;
  const lower = raw.toLowerCase();
  if (['false', '0', 'no', 'off', 'none'].includes(lower)) return false;
  if (['true', 'yes', 'on'].includes(lower)) return true;
  if (/^\d+$/.test(raw)) return parseInt(raw, 10);
  return raw;
}

/** Root for writable state. Docker mounts this as the `appdata` volume. */
const dataDir = path.resolve(readEnv('DATA_DIR') ?? path.join(__dirname, '..', 'data'));

export const env = {
  isProduction,
  nodeEnv: readEnv('NODE_ENV') ?? 'development',
  port: intEnv('PORT', 8080, 1, 65535),
  databaseUrl: resolveDatabaseUrl(),
  // Optional TLS to PostgreSQL (managed DBs). rejectUnauthorized=false allows
  // self-signed certificates (only do that on a trusted private network).
  databaseSsl: boolEnv('DATABASE_SSL', false),
  databaseSslRejectUnauthorized: boolEnv('DATABASE_SSL_REJECT_UNAUTHORIZED', true),
  jwtSecret: resolveJwtSecret(),
  jwtAccessTtl: readEnv('JWT_ACCESS_TTL') ?? '15m',
  jwtRefreshTtl: readEnv('JWT_REFRESH_TTL') ?? '30d',
  corsOrigins: resolveCorsOrigins(),
  trustProxy: resolveTrustProxy(),
  // Where uploaded files live (selfies/avatars/logos). Docker mounts this as a volume.
  dataDir,
  // Release artifacts for the auto-updater (android.json + the signed APK).
  // Lives inside DATA_DIR by default so one volume carries uploads and releases.
  releasesDir: path.resolve(readEnv('RELEASES_DIR') ?? path.join(dataDir, 'releases')),
  // Backup run-status files written on the host by deploy/backup.sh and mounted
  // read-only at DATA_DIR/backups for the admin System Health page. Optional
  // override for local development (point it at a fixture directory).
  backupStatusDir: path.resolve(
    readEnv('BACKUP_STATUS_DIR') ?? path.join(dataDir, 'backups', 'status'),
  ),
  // Bootstrap admin created by the seed script
  seedAdminEmail: readEnv('SEED_ADMIN_EMAIL') ?? 'admin@gracewood.example',
  seedAdminPassword: readEnv('SEED_ADMIN_PASSWORD') ?? 'gracewood123',
  orgName: readEnv('ORG_NAME') ?? 'Grace Wood Industry',
  // Serve the built SPA from dist/public when present (production mode)
  staticDir: path.resolve(readEnv('STATIC_DIR') ?? path.join(__dirname, '..', '..', 'dist')),

  // ── database pool ────────────────────────────────────────────────────────
  dbPoolMax: intEnv('DB_POOL_MAX', 10, 1, 100),
  dbIdleTimeoutMs: intEnv('DB_IDLE_TIMEOUT_MS', 30_000, 1_000, 600_000),
  dbConnectionTimeoutMs: intEnv('DB_CONNECTION_TIMEOUT_MS', 5_000, 250, 120_000),
  // Server-side cap per statement (pg startup parameter statement_timeout).
  dbStatementTimeoutMs: intEnv('DB_STATEMENT_TIMEOUT_MS', 30_000, 1_000, 600_000),
  // Readiness probe must answer fast, even when the database is unreachable.
  dbReadyTimeoutMs: intEnv('DB_READY_TIMEOUT_MS', 2_000, 100, 30_000),

  // ── process lifecycle ────────────────────────────────────────────────────
  shutdownTimeoutMs: intEnv('SHUTDOWN_TIMEOUT_MS', 10_000, 1_000, 120_000),

  // ── request handling / observability ─────────────────────────────────────
  logRequests: boolEnv('LOG_REQUESTS', true),
  // Mirror structured logs to a rotating file under DATA_DIR so they survive
  // container recreation on deploy. Disable with LOG_FILE=false.
  logToFile: boolEnv('LOG_FILE', true),
  rateLimitEnabled: !boolEnv('RATE_LIMIT_DISABLED', false),
  // Generous per-IP budget for the whole /api surface.
  rateLimitMax: intEnv('RATE_LIMIT_MAX', isProduction ? 600 : 1200, 1, 1_000_000),
  rateLimitWindowMs: intEnv('RATE_LIMIT_WINDOW_MS', 60_000, 1_000, 3_600_000),
  // Stricter per-IP budget for /api/auth (brute force / refresh spam).
  // Per-IP+email login failures are additionally throttled by loginGuard.
  authRateLimitMax: intEnv('AUTH_RATE_LIMIT_MAX', isProduction ? 60 : 120, 1, 10_000),
  // Stricter per-IP budget for multipart uploads (POST only).
  // Each dual-camera punch uploads up to four photos (check-in front + rear,
  // check-out front + rear). The limiter is per IP, so a shared office/factory
  // NAT needs headroom for shift-start bursts. Raise via env for large sites.
  uploadRateLimitMax: intEnv('UPLOAD_RATE_LIMIT_MAX', 120, 1, 10_000),
  // Extra connect-src origins for a cross-origin API deployment (comma separated).
  cspConnectSrc: (readEnv('CSP_CONNECT_SRC') ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean),
  // Optional version override for /api/ready + logs (defaults to package.json).
  appVersion: readEnv('APP_VERSION') ?? '',
  // Build provenance, injected by CI into the image (GIT_SHA is also an OCI label).
  gitSha: readEnv('GIT_SHA') ?? '',
  buildTime: readEnv('BUILD_TIME') ?? '',

  // ── data retention (daily cron; 0 disables that table's cleanup) ─────────
  // audit_logs: 730 days (2 years) is a common compliance window.
  auditRetentionDays: intEnv('AUDIT_RETENTION_DAYS', 730, 0, 100_000),
  // location_pings: 365 days of duty-period trail.
  pingRetentionDays: intEnv('PING_RETENTION_DAYS', 365, 0, 100_000),
  // in-app notifications: 365 days keeps a year of history while bounding a
  // table that every event writes to. 0 disables pruning.
  notificationRetentionDays: intEnv('NOTIFICATION_RETENTION_DAYS', 365, 0, 100_000),
};

export type Env = typeof env;

// ── startup configuration warnings (never fatal) ────────────────────────────
if (isProduction && env.jwtSecret.length < 32) {
  console.warn(
    '[env] WARNING: JWT_SECRET is shorter than 32 characters — use a long random value ' +
    '(openssl rand -hex 32) before exposing this server.',
  );
}
if (isProduction && !env.databaseSsl) {
  const host = databaseHost();
  const localHosts = ['localhost', '127.0.0.1', '::1', 'db', 'postgres', 'postgresql'];
  if (host && !localHosts.includes(host)) {
    console.warn(
      '[env] WARNING: DATABASE_SSL is not enabled but DATABASE_URL points at "' + host +
      '" — set DATABASE_SSL=true when the database is reached over an untrusted network.',
    );
  }
}
