import { NextFunction, Request, Response } from 'express';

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

/** Format a Date as a local YYYY-MM-DD string (attendance/leave keys). */
export function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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

export function loginGuard(req: Request, res: Response, next: NextFunction): void {
  const entry = failedLogins.get(loginKey(req));
  if (entry && entry.resetAt > Date.now() && entry.count >= LOGIN_MAX_FAILURES) {
    res.status(429).json({ error: 'Too many failed attempts — try again in 15 minutes' });
    return;
  }
  next();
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
