import { NextFunction, Request, RequestHandler, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { query } from './db';

/** Wrap an async route handler so rejections reach the error middleware. */
export const asyncHandler = (
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res, next).catch(next);
};

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const badRequest = (msg: string) => new HttpError(400, msg);
export const unauthorized = (msg = 'Unauthorized') => new HttpError(401, msg);
export const forbidden = (msg = 'Forbidden') => new HttpError(403, msg);
export const notFound = (msg = 'Not found') => new HttpError(404, msg);
export const conflict = (msg = 'Conflict') => new HttpError(409, msg);

/**
 * Validate a client-supplied text field. Rejects non-string/number values,
 * blank values for required fields and values longer than `max` characters.
 * Returns the trimmed value, or null when the value is absent/blank and the
 * field is optional. Every write route uses this so length caps and required
 * checks stay consistent.
 */
export function textField(
  value: unknown,
  field: string,
  options: { required?: boolean; max?: number } = {},
): string | null {
  if (value === undefined || value === null) {
    if (options.required) throw badRequest(field + ' is required');
    return null;
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw badRequest(field + ' must be a string');
  }
  const str = String(value);
  const trimmed = str.trim();
  if (trimmed === '') {
    if (options.required) throw badRequest(field + ' must not be empty');
    return null;
  }
  const max = options.max ?? 2000;
  if (str.length > max) throw badRequest(field + ' must be at most ' + max + ' characters');
  return trimmed;
}

/**
 * Parse an integer query parameter. Missing values use `defaultValue`;
 * malformed/too-small values are a 400; values above `max` are clamped to a
 * sane upper bound (a huge limit must never reach PostgreSQL verbatim).
 */
export function parseIntegerQuery(
  raw: unknown,
  field: string,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw === null) return defaultValue;
  const str = String(raw).trim();
  if (!/^-?[0-9]+$/.test(str)) throw badRequest(field + ' must be an integer');
  const value = parseInt(str, 10);
  if (value < min) throw badRequest(field + ' must be at least ' + min);
  return Math.min(value, max);
}

/**
 * Serialise a value for a jsonb column. node-postgres sends a JS array as a
 * PostgreSQL array literal (22P02 invalid input syntax for type json), so
 * arrays/objects must be JSON-encoded explicitly. Strings are assumed to be
 * JSON text already (PostgreSQL casts them to jsonb).
 */
export function jsonbParam(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

/**
 * Validate + serialise a documented jsonb field (e.g. notification `items` is
 * an array, `metadata` an object). Accepts the native JS value or a JSON
 * string; anything else is a 400 instead of a PostgreSQL 22P02 500.
 */
export function jsonbField(
  value: unknown,
  field: string,
  kind: 'array' | 'object',
  maxBytes = 65536,
): string | null {
  if (value === undefined || value === null) return null;
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw badRequest(field + ' must be valid JSON');
    }
  }
  const ok = kind === 'array'
    ? Array.isArray(parsed)
    : !!parsed && typeof parsed === 'object' && !Array.isArray(parsed);
  if (!ok) throw badRequest(field + ' must be a JSON ' + kind);
  const serialized = JSON.stringify(parsed);
  if (serialized.length > maxBytes) throw badRequest(field + ' is too large');
  return serialized;
}

/** Format a Date as a local YYYY-MM-DD string (attendance/leave keys). */
export function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

const DEFAULT_ORG_TIMEZONE = 'UTC';

/**
 * Format an instant as YYYY-MM-DD in a named IANA timezone. Falls back to the
 * server-local date when the timezone is missing/invalid so a bad setting can
 * never crash a cron job or a request.
 */
export function toDateKeyInTimeZone(d: Date, timeZone?: string | null): string {
  const tz = timeZone?.trim();
  if (!tz) return toDateKey(d);
  try {
    // en-CA formats dates as YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(d);
  } catch {
    return toDateKey(d);
  }
}

/**
 * Wall-clock parts for an instant in a named IANA timezone:
 *  - weekday: long English name ('Monday') — matches app_config.workingDays
 *  - minutes: minutes since local midnight (for time-of-day comparisons)
 *  - hm: 'HH:mm' local time
 */
export function timePartsInTimeZone(
  d: Date,
  timeZone?: string | null,
): { weekday: string; minutes: number; hm: string } {
  const tz = timeZone?.trim();
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz, weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false,
      }).formatToParts(d);
      const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
      const hour = parseInt(get('hour'), 10) % 24;
      const minute = parseInt(get('minute'), 10);
      const minutes = (Number.isFinite(hour) ? hour : d.getHours()) * 60 + (Number.isFinite(minute) ? minute : d.getMinutes());
      return {
        weekday: get('weekday') || ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()],
        minutes,
        hm: String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0'),
      };
    } catch { /* invalid timezone — fall through to server-local */ }
  }
  const minutes = d.getHours() * 60 + d.getMinutes();
  return {
    weekday: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()],
    minutes,
    hm: String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'),
  };
}

/** The organization's IANA timezone (UTC when unset/unknown/unreachable). */
export async function getOrgTimeZone(orgId?: string): Promise<string> {
  try {
    const { rows } = orgId
      ? await query<{ timezone: string | null }>('select timezone from organizations where id = $1 limit 1', [orgId])
      : await query<{ timezone: string | null }>('select timezone from organizations order by created limit 1');
    return rows[0]?.timezone?.trim() || DEFAULT_ORG_TIMEZONE;
  } catch {
    return DEFAULT_ORG_TIMEZONE;
  }
}

/**
 * Today's date key (YYYY-MM-DD) in the organization's timezone. Server-side
 * defaults must use this instead of new Date().toISOString() (which is UTC and
 * is a day behind for early-morning shifts in +05:30 organizations).
 */
export async function orgTodayKey(orgId?: string, d: Date = new Date()): Promise<string> {
  const tz = await getOrgTimeZone(orgId);
  return toDateKeyInTimeZone(d, tz);
}

/** Current wall-clock parts in the organization's timezone. */
export async function orgTimeParts(
  orgId?: string,
  d: Date = new Date(),
): Promise<{ weekday: string; minutes: number; hm: string }> {
  const tz = await getOrgTimeZone(orgId);
  return timePartsInTimeZone(d, tz);
}

/**
 * Login brute-force guard: counts FAILED login attempts per IP+email and
 * rejects further attempts once the threshold is hit inside the window.
 * Successful logins never count and clear the counter. In-memory on purpose
 * — single container, no new dependencies; resets on restart.
 */
const LOGIN_MAX_FAILURES = 8;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const failedLogins = new Map<string, { count: number; resetAt: number }>();

function loginKey(req: Request): string {
  return `${req.ip}|${String(req.body?.email ?? '').trim().toLowerCase()}`;
}

/** Whether this IP+email pair is currently locked out (and for how long). */
export interface LoginLockStatus {
  locked: boolean;
  retryAfterSeconds: number;
  /** Failures recorded inside the current window (0 when unknown). */
  failureCount: number;
}

export function loginLockStatus(req: Request): LoginLockStatus {
  const entry = failedLogins.get(loginKey(req));
  const now = Date.now();
  if (entry && entry.resetAt > now && entry.count >= LOGIN_MAX_FAILURES) {
    return {
      locked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      failureCount: entry.count,
    };
  }
  return { locked: false, retryAfterSeconds: 0, failureCount: entry?.count ?? 0 };
}

/** Standard 429 response for a locked-out login attempt. */
export function respondLoginLocked(res: Response, retryAfterSeconds: number): void {
  res.setHeader('Retry-After', String(retryAfterSeconds));
  res.setHeader('Cache-Control', 'no-store');
  res.status(429).json({ error: 'Too many failed attempts — try again in 15 minutes' });
}

export function loginGuard(req: Request, res: Response, next: NextFunction): void {
  const status = loginLockStatus(req);
  if (!status.locked) return next();
  respondLoginLocked(res, status.retryAfterSeconds);
}

export function noteLoginFailure(req: Request): void {
  const key = loginKey(req);
  const now = Date.now();
  const entry = failedLogins.get(key);
  if (!entry || entry.resetAt <= now) {
    failedLogins.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
  // keep the map bounded: drop expired entries when it grows large
  if (failedLogins.size > 1000) {
    for (const [k, v] of failedLogins) {
      if (v.resetAt <= now) failedLogins.delete(k);
    }
  }
}

export function clearLoginFailures(req: Request): void {
  failedLogins.delete(loginKey(req));
}

// ── structured logging ──────────────────────────────────────────────────────
/**
 * Minimal JSON-lines logger: one object per line so log shippers can parse it.
 * Callers must only pass non-sensitive fields — never tokens, passwords,
 * emails, request bodies or selfie data.
 *
 * Every line goes to stdout (captured by Docker) and, when a sink is
 * configured, to a rotating file inside the persistent data volume.
 */

// ── log sinks ──────────────────────────────────────────────────────────────
/**
 * Docker's json-file driver is per-container: when a deploy recreates the app
 * container the old logs go with it. Mirroring to a rotating file inside the
 * persistent DATA_DIR volume keeps the server's own trail across deploys.
 */
const LOG_FILE_MAX_BYTES = 10 * 1024 * 1024;
const LOG_FILE_KEEP = 5;

let logDir: string | null = null;
let logStream: fs.WriteStream | null = null;
let logBytes = 0;

function openLogStream(dir: string): fs.WriteStream | null {
  try {
    const stream = fs.createWriteStream(path.join(dir, 'app.log'), { flags: 'a' });
    stream.on('error', () => { if (logStream === stream) logStream = null; });
    return stream;
  } catch {
    return null;
  }
}

/** Enable the rotating file sink. Pass null to disable it (tests, CLI). */
export function configureLogFile(dir: string | null): void {
  try { logStream?.end(); } catch { /* shutting down */ }
  logStream = null;
  logBytes = 0;
  logDir = null;
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    try { logBytes = fs.statSync(path.join(dir, 'app.log')).size; } catch { logBytes = 0; }
    logStream = openLogStream(dir);
    if (logStream) logDir = dir;
  } catch {
    logStream = null;
  }
}

function rotateLogFile(): void {
  if (!logDir) return;
  const dir = logDir;
  try {
    try { logStream?.end(); } catch { /* already closed */ }
    logStream = null;
    for (let i = LOG_FILE_KEEP - 1; i >= 1; i -= 1) {
      const from = path.join(dir, `app.log.${i}`);
      const to = path.join(dir, `app.log.${i + 1}`);
      try { if (fs.existsSync(from)) fs.renameSync(from, to); } catch { /* skip */ }
    }
    try { fs.renameSync(path.join(dir, 'app.log'), path.join(dir, 'app.log.1')); } catch { /* nothing to rotate */ }
    logStream = openLogStream(dir);
    logBytes = 0;
  } catch {
    logStream = null;
  }
}

function writeLogLine(line: string): void {
  if (!logStream) return;
  const size = Buffer.byteLength(line) + 1;
  if (logBytes + size > LOG_FILE_MAX_BYTES) rotateLogFile();
  if (!logStream) return;
  try {
    logStream.write(`${line}\n`);
    logBytes += size;
  } catch {
    logStream = null;
  }
}

/** One structured JSON line to stdout and (when configured) the log file. */
export function logJson(fields: Record<string, unknown>): void {
  try {
    const line = JSON.stringify({ time: new Date().toISOString(), app: 'gracewood-hr', ...fields });
    console.log(line);
    writeLogLine(line);
  } catch {
    /* logging must never throw */
  }
}

/** Same as logJson but on stderr, for server-side error details (incl. stacks). */
export function logJsonError(fields: Record<string, unknown>): void {
  try {
    const line = JSON.stringify({ time: new Date().toISOString(), app: 'gracewood-hr', level: 'error', ...fields });
    console.error(line);
    writeLogLine(line);
  } catch {
    /* logging must never throw */
  }
}

/** Path part of the ORIGINAL url (query string stripped — no tokens/PII). */
export function requestPath(req: Request): string {
  const url = req.originalUrl || req.url || '';
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
}

/** Liveness/readiness probes are polled by load balancers: keep them quiet. */
export function isHealthPath(req: Request): boolean {
  const p = requestPath(req);
  return p === '/api/health' || p === '/api/ready';
}

/**
 * Loopback / RFC1918 / link-local / IPv6 ULA address check. Used to exempt
 * local health probes from rate limiting (a load balancer or container
 * runtime polling /api/ready should never burn the client budget).
 */
export function isLoopbackOrPrivateAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  const addr = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = addr.startsWith('::ffff:') ? addr.slice(7) : addr;
  if (v4 === '::1' || v4 === 'localhost' || v4 === '0.0.0.0') return true;
  if (v4.startsWith('127.')) return true;
  if (v4.startsWith('10.') || v4.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(v4)) return true;
  if (/^169\.254\./.test(v4)) return true;
  if (/^(fc|fd)[0-9a-f]{2}:/.test(addr) || addr.startsWith('fe80:')) return true;
  return false;
}

// ── in-memory rate limiting ─────────────────────────────────────────────────
/**
 * Fixed-window per-key limiter. In-memory on purpose (single-instance app, no
 * new dependency); counters reset on restart. Every limiter owns its own map so
 * budgets never interfere. Expired buckets are pruned opportunistically.
 *
 * NOTE (production): this is a per-process limiter. Behind a reverse proxy make
 * sure TRUST_PROXY is configured so req.ip is the real client; with multiple
 * app instances each instance enforces its own budget.
 */
export interface RateLimitOptions {
  /** Limiter name, only used for diagnostics/comments. */
  name: string;
  windowMs: number;
  max: number;
  /** Bucket key; defaults to the client IP. */
  key?: (req: Request) => string;
  /** Return true to bypass the limiter entirely for this request. */
  skip?: (req: Request) => boolean;
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const RATE_LIMIT_MAX_BUCKETS = 5000;

function pruneBuckets(buckets: Map<string, RateLimitBucket>, now: number): void {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  // Still huge (e.g. a distributed flood): drop the oldest half rather than
  // grow unbounded — memory safety beats perfect accounting.
  if (buckets.size > RATE_LIMIT_MAX_BUCKETS * 2) {
    let drop = Math.floor(buckets.size / 2);
    for (const key of buckets.keys()) {
      if (drop <= 0) break;
      buckets.delete(key);
      drop -= 1;
    }
  }
}

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const { windowMs, max } = options;
  const buckets = new Map<string, RateLimitBucket>();
  const limiter: RequestHandler = (req, res, next) => {
    if (options.skip?.(req)) return next();
    const now = Date.now();
    const key = (options.key ? options.key(req) : req.ip) || 'unknown';
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.setHeader('Cache-Control', 'no-store');
      res.status(429).json({
        error: 'Too many requests — please retry later',
        retry_after_seconds: retryAfter,
      });
      return;
    }
    if (buckets.size > RATE_LIMIT_MAX_BUCKETS) pruneBuckets(buckets, now);
    next();
  };
  // Expose the map for tests/diagnostics without leaking it onto the middleware.
  (limiter as any).__buckets = buckets;
  (limiter as any).__name = options.name;
  return limiter;
}
