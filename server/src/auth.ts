import { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import { env } from './env';
import { query, runWithAuditContext } from './db';
import { recordAuditEvent } from './audit';
import { forbidden, requestPath, unauthorized } from './util';

export interface AuthUser {
  id: string;
  email: string | null;
  name: string | null;
  role: string;
  status: string;
  verified: boolean;
  organizationId: string | null;
  teamId: string | null;
  shiftId: string | null;
  lineManagerId: string | null;
  employeeId: string | null;
  designation: string | null;
  department: string | null;
  avatar: string | null;
}

export interface JwtPayload {
  sub: string;
  role: string;
  org: string | null;
  type: 'access' | 'refresh';
  /** Token id — the revocation key (random UUID; one per issued token). */
  jti?: string;
  iat?: number;
  /** Expiry (seconds since epoch) — used to bound revocation rows. */
  exp?: number;
}

/**
 * The ONLY signing algorithm this service issues. Verification pins it too:
 * jsonwebtoken otherwise accepts any HMAC algorithm that matches the secret
 * (e.g. an HS512 token forged with the same secret), which needlessly widens
 * the token-forgery surface.
 */
export const JWT_ALGORITHM = 'HS256' as const;

export function signAccessToken(user: AuthUser): string {
  return jwt.sign(
    { sub: user.id, role: user.role, org: user.organizationId, type: 'access' },
    env.jwtSecret,
    { expiresIn: env.jwtAccessTtl, jwtid: randomUUID(), algorithm: JWT_ALGORITHM } as jwt.SignOptions,
  );
}

export function signRefreshToken(user: AuthUser): string {
  return jwt.sign(
    { sub: user.id, role: user.role, org: user.organizationId, type: 'refresh' },
    env.jwtSecret,
    { expiresIn: env.jwtRefreshTtl, jwtid: randomUUID(), algorithm: JWT_ALGORITHM } as jwt.SignOptions,
  );
}

/** Verify an access/refresh token, rejecting any algorithm other than HS256. */
export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, env.jwtSecret, { algorithms: [JWT_ALGORITHM] }) as JwtPayload;
}

/** Short-lived token scoped to one private file (selfie downloads). */
export function signFileToken(recordId: string, ttl: string = '1h'): string {
  return jwt.sign(
    { rec: recordId, type: 'file' },
    env.jwtSecret,
    { expiresIn: ttl, algorithm: JWT_ALGORITHM } as jwt.SignOptions,
  );
}

export function verifyFileToken(token: string, recordId: string): boolean {
  try {
    const payload = jwt.verify(token, env.jwtSecret, { algorithms: [JWT_ALGORITHM] }) as any;
    return payload?.type === 'file' && payload?.rec === recordId;
  } catch {
    return false;
  }
}

/**
 * Long-lived, session-scoped token for the native duty-location worker.
 *
 * The WebView's 15-minute access token is useless to a worker that keeps
 * running after the app is closed. This token can only POST location pings,
 * is bound to one attendance row, and the API additionally verifies that each
 * ping falls inside that session (including a final flush after check-out).
 */
export interface PingTokenPayload {
  sub: string;
  org: string | null;
  attendance: string;
  type: 'ping';
  jti?: string;
  iat?: number;
  exp?: number;
}

export function signPingToken(
  profileId: string,
  organizationId: string,
  attendanceId: string,
  ttlSeconds = 48 * 60 * 60,
): { token: string; expiresAt: string } {
  const token = jwt.sign(
    { sub: profileId, org: organizationId, attendance: attendanceId, type: 'ping' },
    env.jwtSecret,
    { expiresIn: ttlSeconds, jwtid: randomUUID(), algorithm: JWT_ALGORITHM } as jwt.SignOptions,
  );
  const decoded = jwt.decode(token) as { exp?: number } | null;
  return {
    token,
    expiresAt: decoded?.exp ? new Date(decoded.exp * 1000).toISOString() : new Date(Date.now() + ttlSeconds * 1000).toISOString(),
  };
}

export function verifyPingToken(token: string): PingTokenPayload | null {
  try {
    const payload = jwt.verify(token, env.jwtSecret, { algorithms: [JWT_ALGORITHM] }) as any;
    if (payload?.type !== 'ping' || typeof payload.sub !== 'string' || typeof payload.attendance !== 'string') {
      return null;
    }
    return payload as PingTokenPayload;
  } catch {
    return null;
  }
}

// ── Token revocation (jti deny-list) ───────────────────────────────────────
// Every access/refresh token carries a random `jti`. Revoking a token stores
// its id in `revoked_tokens` (durable and shared between API instances) and in
// a bounded in-memory cache so a repeated use of a revoked token is rejected
// without a second database round-trip. Only REVOKED ids are cached; a cache
// miss falls through to the database, so revocation from another instance is
// honoured too. Rows expire with the token (cleanupRevokedTokens prunes them).
const revokedCache = new Map<string, number>(); // jti -> expiry (epoch ms)
const REVOKED_CACHE_MAX = 10000;

function cacheRevoked(jti: string, expiresAtMs: number): void {
  revokedCache.set(jti, expiresAtMs);
  if (revokedCache.size <= REVOKED_CACHE_MAX) return;
  const now = Date.now();
  for (const [key, exp] of revokedCache) {
    if (exp <= now) revokedCache.delete(key);
  }
  // Refresh-token revocations live ~30 days, so the expiry sweep can free
  // nothing. Evict oldest-inserted entries (Map keeps insertion order) so a
  // login/logout loop cannot grow this map without bound.
  while (revokedCache.size > REVOKED_CACHE_MAX) {
    const oldest = revokedCache.keys().next().value;
    if (oldest === undefined) break;
    revokedCache.delete(oldest);
  }
}

/** Revoke the token described by a verified payload (logout / refresh rotation). */
export async function revokeToken(payload: Pick<JwtPayload, 'jti' | 'type' | 'sub' | 'exp'>): Promise<void> {
  if (!payload?.jti) return; // legacy token without jti cannot be revoked
  const expiresAtMs = payload.exp ? payload.exp * 1000 : Date.now() + 24 * 60 * 60 * 1000;
  await query(
    `insert into revoked_tokens (jti, token_type, user_id, expires_at)
     values ($1, $2, $3, to_timestamp($4 / 1000.0))
     on conflict (jti) do nothing`,
    [payload.jti, payload.type ?? 'access', payload.sub ?? null, expiresAtMs],
  );
  cacheRevoked(payload.jti, expiresAtMs);
}

/** True when the token id has been revoked. Missing jti (legacy token) = not revoked. */
export async function isTokenRevoked(jti: string | undefined): Promise<boolean> {
  if (!jti) return false;
  const cached = revokedCache.get(jti);
  if (cached !== undefined) {
    if (cached > Date.now()) return true;
    revokedCache.delete(jti);
    return false;
  }
  const { rows } = await query<{ expires_at: Date }>(
    'select expires_at from revoked_tokens where jti = $1 limit 1',
    [jti],
  );
  const row = rows[0];
  if (!row) return false;
  const expiresAtMs = new Date(row.expires_at).getTime();
  if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) return false;
  cacheRevoked(jti, Number.isFinite(expiresAtMs) ? expiresAtMs : Date.now() + 60_000);
  return true;
}

/** Drop expired revocation rows/cache entries (called at boot and hourly). */
export async function cleanupRevokedTokens(): Promise<void> {
  try {
    await query('delete from revoked_tokens where expires_at < now()');
    const now = Date.now();
    for (const [key, exp] of revokedCache) {
      if (exp <= now) revokedCache.delete(key);
    }
  } catch (err) {
    console.warn('[auth] revoked-token cleanup failed:', err);
  }
}

/** Load the profile row fresh on every request so role/offboard changes apply immediately. */
async function loadUser(profileId: string): Promise<AuthUser | null> {
  const { rows } = await query(
    `select id, email, name, role, status, verified, organization_id, team_id,
            shift_id, line_manager_id, employee_id, designation, department, avatar
     from profiles where id = $1 limit 1`,
    [profileId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    role: r.role,
    status: r.status,
    verified: r.verified,
    organizationId: r.organization_id,
    teamId: r.team_id,
    shiftId: r.shift_id,
    lineManagerId: r.line_manager_id,
    employeeId: r.employee_id,
    designation: r.designation,
    department: r.department,
    avatar: r.avatar,
  };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      /** Verified payload of the presented access token (for logout revocation). */
      tokenPayload?: JwtPayload;
    }
  }
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized('Missing bearer token');
    const payload = verifyToken(header.slice(7));
    if (payload.type !== 'access') throw unauthorized('Not an access token');
    // Revoked (logged-out / rotated) tokens are refused even if still unexpired.
    if (await isTokenRevoked(payload.jti)) throw unauthorized('Token has been revoked');

    const user = await loadUser(payload.sub);
    if (!user) throw unauthorized('Account no longer exists');
    if (user.status === 'INACTIVE') {
      recordAuditEvent({
        action: 'ACCESS_DENIED', table: 'authz', recordId: user.id,
        actorId: user.id, actorEmail: user.email, actorRole: user.role,
        organizationId: user.organizationId,
        details: { reason: 'account_inactive', method: req.method, path: requestPath(req) },
        req,
      });
      throw forbidden('Account is deactivated');
    }
    if (!user.verified) {
      recordAuditEvent({
        action: 'ACCESS_DENIED', table: 'authz', recordId: user.id,
        actorId: user.id, actorEmail: user.email, actorRole: user.role,
        organizationId: user.organizationId,
        details: { reason: 'account_unverified', method: req.method, path: requestPath(req) },
        req,
      });
      throw forbidden('Account is not verified');
    }

    req.user = user;
    req.tokenPayload = payload;
    // Remember the audit context: AsyncLocalStorage does not survive the body
    // parser, so multipart (multer) routes see no actor and would write audit
    // rows attributed to "System". They re-enter it with restoreAuditContext.
    (req as Request & { auditContext?: unknown }).auditContext = {
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      organizationId: user.organizationId,
      requestId:
        (req as Request & { requestId?: string; id?: string }).requestId ??
        (req as Request & { id?: string }).id ??
        null,
      ip: req.ip ?? null,
      userAgent: typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].slice(0, 500)
        : null,
    };
    // Run the rest of the request inside the audit context: every db.query() /
    // withTransaction() downstream applies these values to its own Postgres
    // session, so the row triggers can attribute writes to this actor.
    runWithAuditContext(
      {
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        organizationId: user.organizationId,
        requestId:
          (req as Request & { requestId?: string; id?: string }).requestId ??
          (req as Request & { id?: string }).id ??
          null,
        ip: req.ip ?? null,
        userAgent: typeof req.headers['user-agent'] === 'string'
          ? req.headers['user-agent'].slice(0, 500)
          : null,
      },
      () => next(),
    );
  } catch (err) {
    next(err);
  }
}

export const requireRole = (...roles: string[]) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) {
      // Authenticated-but-unauthorized is a security signal worth keeping.
      // 401s are NOT logged here: they are noise (expired/absent tokens).
      recordAuditEvent({
        action: 'ACCESS_DENIED', table: 'authz', recordId: req.user.id,
        actorId: req.user.id, actorEmail: req.user.email, actorRole: req.user.role,
        organizationId: req.user.organizationId,
        details: {
          reason: 'role_required',
          requiredRoles: roles,
          role: req.user.role,
          method: req.method,
          path: requestPath(req),
        },
        req,
      });
      return next(forbidden(`Requires role: ${roles.join(' or ')}`));
    }
    next();
  };

export const ADMIN_OR_HR = ['ADMIN', 'HR'];
