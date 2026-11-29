import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from './env';
import { query } from './db';
import { forbidden, unauthorized } from './util';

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
}

export function signAccessToken(user: AuthUser): string {
  return jwt.sign(
    { sub: user.id, role: user.role, org: user.organizationId, type: 'access' },
    env.jwtSecret,
    { expiresIn: env.jwtAccessTtl } as jwt.SignOptions,
  );
}

export function signRefreshToken(user: AuthUser): string {
  return jwt.sign(
    { sub: user.id, role: user.role, org: user.organizationId, type: 'refresh' },
    env.jwtSecret,
    { expiresIn: env.jwtRefreshTtl } as jwt.SignOptions,
  );
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, env.jwtSecret) as JwtPayload;
}

/** Short-lived token scoped to one private file (selfie downloads). */
export function signFileToken(recordId: string, ttl: string = '1h'): string {
  return jwt.sign({ rec: recordId, type: 'file' }, env.jwtSecret, { expiresIn: ttl } as jwt.SignOptions);
}

export function verifyFileToken(token: string, recordId: string): boolean {
  try {
    const payload = jwt.verify(token, env.jwtSecret) as any;
    return payload?.type === 'file' && payload?.rec === recordId;
  } catch {
    return false;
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
    }
  }
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized('Missing bearer token');
    const payload = verifyToken(header.slice(7));
    if (payload.type !== 'access') throw unauthorized('Not an access token');

    const user = await loadUser(payload.sub);
    if (!user) throw unauthorized('Account no longer exists');
    if (user.status === 'INACTIVE') throw forbidden('Account is deactivated');
    if (!user.verified) throw forbidden('Account is not verified');

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

export const requireRole = (...roles: string[]) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) {
      return next(forbidden(`Requires role: ${roles.join(' or ')}`));
    }
    next();
  };

export const ADMIN_OR_HR = ['ADMIN', 'HR'];
