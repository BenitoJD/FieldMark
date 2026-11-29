import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { query } from '../db';
import { signAccessToken, signRefreshToken, verifyToken, requireAuth, JwtPayload, AuthUser } from '../auth';
import { asyncHandler, badRequest, unauthorized } from '../util';

const router = Router();

// Mirror of the frontend `User` model — keep field names identical.
function toClientUser(r: any) {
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
    employmentType: r.employment_type,
    workType: r.work_type,
    joiningDate: r.joining_date,
    mobile: r.mobile,
    emergencyContact: r.emergency_contact,
    location: r.location,
  };
}

async function loadUser(id: string): Promise<AuthUser | null> {
  const { rows } = await query(
    `select id, email, name, role, status, verified, organization_id, team_id,
            shift_id, line_manager_id, employee_id, designation, department, avatar
     from profiles where id = $1 limit 1`,
    [id],
  );
  const r: any = rows[0];
  return r ? {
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
  } : null;
}

/**
 * POST /api/auth/login — email + password.
 * Rejects unverified, deactivated accounts and empty passwords.
 */
router.post('/login', asyncHandler(async (req, res) => {
  const { email, password } = req.body ?? {};
  if (!email || !password) throw badRequest('Email and password are required');

  const { rows } = await query(
    `select id, email, password_hash, name, role, status, verified, organization_id
     from profiles where lower(email) = lower($1) limit 1`,
    [String(email).trim()],
  );
  const account = rows[0];
  if (!account || !account.password_hash) throw unauthorized('Invalid email or password');
  if (account.status === 'INACTIVE') throw unauthorized('Account is deactivated. Contact your administrator.');
  if (!account.verified) throw unauthorized('Account is not verified. Contact your administrator.');

  const ok = await bcrypt.compare(String(password), account.password_hash);
  if (!ok) throw unauthorized('Invalid email or password');

  const user = await loadUser(account.id);
  if (!user) throw unauthorized('Invalid email or password');

  res.json({
    accessToken: signAccessToken(user),
    refreshToken: signRefreshToken(user),
    user: toClientUser({ ...account, avatar: user.avatar }),
  });
}));

/**
 * POST /api/auth/refresh — exchange a refresh token for a new token pair.
 */
router.post('/refresh', asyncHandler(async (req, res) => {
  const { refreshToken } = req.body ?? {};
  if (!refreshToken) throw badRequest('refreshToken is required');

  let payload: JwtPayload;
  try {
    payload = verifyToken(String(refreshToken));
  } catch {
    throw unauthorized('Invalid refresh token');
  }
  if (payload.type !== 'refresh') throw unauthorized('Not a refresh token');

  const user = await loadUser(payload.sub);
  if (!user || user.status === 'INACTIVE' || !user.verified) {
    throw unauthorized('Session cannot be refreshed');
  }

  res.json({
    accessToken: signAccessToken(user),
    refreshToken: signRefreshToken(user),
    user: toClientUser(user as any),
  });
}));

/**
 * GET /api/auth/me — current profile (fresh from DB).
 */
router.get('/me', requireAuth, asyncHandler(async (req, res) => {
  const { rows } = await query(
    `select id, email, name, role, status, verified, organization_id, team_id,
            shift_id, line_manager_id, employee_id, designation, department, avatar,
            employment_type, work_type, joining_date, mobile, emergency_contact, location
     from profiles where id = $1 limit 1`,
    [req.user!.id],
  );
  if (rows.length === 0) return res.status(401).json({ error: 'Account no longer exists' });
  const org = rows[0].organization_id
    ? (await query('select id, name, address, logo, timezone from organizations where id = $1', [rows[0].organization_id])).rows[0]
    : null;
  res.json({ user: toClientUser(rows[0]), organization: org });
}));

/**
 * POST /api/auth/change-password — self-service password change.
 */
router.post('/change-password', requireAuth, asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  if (!currentPassword || !newPassword) throw badRequest('currentPassword and newPassword are required');
  if (String(newPassword).length < 6) throw badRequest('New password must be at least 6 characters');

  const { rows } = await query('select password_hash from profiles where id = $1', [req.user!.id]);
  const ok = rows[0]?.password_hash && await bcrypt.compare(String(currentPassword), rows[0].password_hash);
  if (!ok) throw unauthorized('Current password is incorrect');

  const hash = await bcrypt.hash(String(newPassword), 10);
  await query('update profiles set password_hash = $1 where id = $2', [hash, req.user!.id]);
  res.json({ success: true });
}));

/**
 * POST /api/auth/logout — stateless JWTs are simply discarded client-side;
 * the endpoint exists so the client has an explicit call and future
 * revocation can be added in one place.
 */
router.post('/logout', requireAuth, asyncHandler(async (_req, res) => {
  res.json({ success: true });
}));

export default router;
