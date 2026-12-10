import { NextFunction, Request, Response, Router } from 'express';
import bcrypt from 'bcryptjs';
import { query } from '../db';
import { signAccessToken, signRefreshToken, verifyToken, revokeToken, isTokenRevoked, requireAuth, JwtPayload, AuthUser } from '../auth';
import { asyncHandler, badRequest, unauthorized, textField, loginLockStatus, respondLoginLocked, noteLoginFailure, clearLoginFailures } from '../util';
import { recordAuditEvent, writeAuditEvent } from '../audit';

const router = Router();

// Everything the frontend `User`/profile screens show, with the team and
// line-manager names joined in (employees cannot list the directory, so the
// dashboard gets these from here). joining_date as text — a DATE value would
// otherwise serialize as a timezone-shifted timestamp.
const PROFILE_SELECT = `
  select p.id, p.email, p.name, p.role, p.status, p.verified, p.organization_id, p.team_id,
         p.shift_id, p.line_manager_id, p.employee_id, p.designation, p.department, p.avatar,
         p.employment_type, p.work_type, to_char(p.joining_date, 'YYYY-MM-DD') as joining_date,
         p.mobile, p.emergency_contact, p.location, t.name as team_name, m.name as line_manager_name,
         sh.name as shift_name
  from profiles p
  left join teams t on t.id = p.team_id
  left join profiles m on m.id = p.line_manager_id
  -- Effective shift: the assigned one, or the organization's default shift.
  left join shifts sh on sh.id = coalesce(
    p.shift_id,
    (select d.id from shifts d where d.organization_id = p.organization_id and d.is_default = true limit 1)
  )`;

async function profileRow(id: string): Promise<any | null> {
  const { rows } = await query(`${PROFILE_SELECT} where p.id = $1 limit 1`, [id]);
  return rows[0] ?? null;
}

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
    teamName: r.team_name ?? null,
    lineManagerName: r.line_manager_name ?? null,
    shiftName: r.shift_name ?? null,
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

/** Lower-cased email from the request body, if present (never the password). */
function attemptedEmail(req: Request): string | null {
  const value = (req.body ?? {}).email;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed.slice(0, 254) : null;
}

/**
 * Login-lockout gate: records LOGIN_LOCKED (the security event an admin must
 * see after a brute-force burst) and then answers 429 exactly like the shared
 * loginGuard() middleware did. Kept separate from loginGuard because the audit
 * writer is a database operation that middleware should not depend on.
 */
const loginLockoutGate = (req: Request, res: Response, next: NextFunction): void => {
  const status = loginLockStatus(req);
  if (!status.locked) return next();
  const email = attemptedEmail(req);
  recordAuditEvent({
    action: 'LOGIN_LOCKED',
    table: 'auth',
    recordId: email ?? 'unknown',
    actorEmail: email,
    details: {
      reason: 'too_many_failed_attempts',
      failureCount: status.failureCount,
      retryAfterSeconds: status.retryAfterSeconds,
    },
    req,
  });
  respondLoginLocked(res, status.retryAfterSeconds);
};

/**
 * POST /api/auth/login — email + password.
 * Rejects unverified, deactivated accounts and empty passwords.
 * Every attempt (success or failure) is recorded as a semantic audit event.
 */
router.post('/login', loginLockoutGate, asyncHandler(async (req, res) => {
  const { email, password } = req.body ?? {};
  if (!email || !password) throw badRequest('Email and password are required');

  const { rows } = await query(
    `select id, email, password_hash, name, role, status, verified, organization_id, employee_id
     from profiles where lower(email) = lower($1) limit 1`,
    [String(email).trim()],
  );
  const account = rows[0];
  const attempted = attemptedEmail(req);
  if (!account || !account.password_hash) {
    noteLoginFailure(req);
    await writeAuditEvent({
      action: 'LOGIN_FAILED',
      table: 'auth',
      recordId: attempted ?? 'unknown',
      actorEmail: attempted,
      details: { reason: 'unknown_email', email: attempted },
      req,
    });
    throw unauthorized('Invalid email or password');
  }
  if (account.status === 'INACTIVE') {
    noteLoginFailure(req);
    await writeAuditEvent({
      action: 'LOGIN_FAILED',
      table: 'auth',
      recordId: account.id,
      actorId: account.id,
      actorEmail: account.email,
      actorRole: account.role,
      organizationId: account.organization_id ?? null,
      details: { reason: 'account_inactive', email: account.email },
      req,
    });
    throw unauthorized('Account is deactivated. Contact your administrator.');
  }
  if (!account.verified) {
    noteLoginFailure(req);
    await writeAuditEvent({
      action: 'LOGIN_FAILED',
      table: 'auth',
      recordId: account.id,
      actorId: account.id,
      actorEmail: account.email,
      actorRole: account.role,
      organizationId: account.organization_id ?? null,
      details: { reason: 'account_unverified', email: account.email },
      req,
    });
    throw unauthorized('Account is not verified. Contact your administrator.');
  }

  const ok = await bcrypt.compare(String(password), account.password_hash);
  if (!ok) {
    noteLoginFailure(req);
    await writeAuditEvent({
      action: 'LOGIN_FAILED',
      table: 'auth',
      recordId: account.id,
      actorId: account.id,
      actorEmail: account.email,
      actorRole: account.role,
      organizationId: account.organization_id ?? null,
      details: { reason: 'bad_password', email: account.email },
      req,
    });
    throw unauthorized('Invalid email or password');
  }
  clearLoginFailures(req);

  const user = await loadUser(account.id);
  if (!user) throw unauthorized('Invalid email or password');

  await writeAuditEvent({
    action: 'LOGIN_SUCCESS',
    table: 'auth',
    recordId: account.id,
    actorId: account.id,
    actorEmail: account.email,
    actorRole: account.role,
    organizationId: account.organization_id ?? null,
    details: { email: account.email, role: account.role },
    req,
  });

  // Full profile, so the first screen after login already shows the right
  // designation, department, team and manager.
  res.json({
    accessToken: signAccessToken(user),
    refreshToken: signRefreshToken(user),
    user: toClientUser(await profileRow(account.id)),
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
    recordAuditEvent({
      action: 'LOGIN_FAILED', table: 'auth', recordId: 'refresh',
      details: { reason: 'refresh_token_invalid' }, req,
    });
    throw unauthorized('Invalid refresh token');
  }
  if (payload.type !== 'refresh') {
    recordAuditEvent({
      action: 'LOGIN_FAILED', table: 'auth', recordId: payload.sub ?? 'refresh',
      actorId: payload.sub ?? null,
      details: { reason: 'refresh_token_wrong_type' }, req,
    });
    throw unauthorized('Not a refresh token');
  }
  // A revoked refresh token must never mint a new pair (logout / rotation).
  if (await isTokenRevoked(payload.jti)) {
    recordAuditEvent({
      action: 'LOGIN_FAILED', table: 'auth', recordId: payload.sub ?? 'refresh',
      actorId: payload.sub ?? null,
      details: { reason: 'refresh_token_revoked' }, req,
    });
    throw unauthorized('Refresh token has been revoked');
  }

  const profile = await profileRow(payload.sub);
  if (!profile || profile.status === 'INACTIVE' || !profile.verified) {
    recordAuditEvent({
      action: 'LOGIN_FAILED', table: 'auth', recordId: payload.sub ?? 'refresh',
      actorId: payload.sub ?? null,
      actorEmail: profile?.email ?? null,
      actorRole: profile?.role ?? null,
      organizationId: profile?.organization_id ?? null,
      details: { reason: 'refresh_account_unusable' }, req,
    });
    throw unauthorized('Session cannot be refreshed');
  }
  const authUser = await loadUser(payload.sub);
  if (!authUser) throw unauthorized('Session cannot be refreshed');

  // Refresh tokens are NOT rotated on use: the client refreshes from several
  // paths (session manager timer + 401 retry + multiple tabs), and single-use
  // rotation made concurrent refreshes revoke each other, randomly logging
  // users out mid-session. The token stays valid until logout or its own
  // expiry; POST /auth/logout still revokes both access and refresh tokens.
  res.json({
    accessToken: signAccessToken(authUser),
    refreshToken: String(refreshToken),
    user: toClientUser(profile),
  });
}));

/**
 * GET /api/auth/me — current profile (fresh from DB).
 */
router.get('/me', requireAuth, asyncHandler(async (req, res) => {
  const profile = await profileRow(req.user!.id);
  if (!profile) return res.status(401).json({ error: 'Account no longer exists' });
  const org = profile.organization_id
    ? (await query('select id, name, address, logo, timezone from organizations where id = $1', [profile.organization_id])).rows[0]
    : null;
  // Resolve the effective shift (assigned or org default) — the client's
  // workday session manager uses this for auto-close timing.
  let shift = null;
  if (profile.organization_id) {
    shift = profile.shift_id
      ? (await query('select * from shifts where id = $1', [profile.shift_id])).rows[0] ?? null
      : (await query('select * from shifts where organization_id = $1 and is_default = true limit 1', [profile.organization_id])).rows[0] ?? null;
  }
  res.json({ user: toClientUser(profile), organization: org, shift });
}));

/**
 * POST /api/auth/update-me — self-service profile edits for employees who are
 * not ADMIN/HR (those go through PATCH /api/employees/:id, which is role-gated).
 * Only personal contact fields are accepted; anything else in the body is
 * ignored, so a plain employee cannot escalate role/department/salary changes.
 */
router.post('/update-me', requireAuth, asyncHandler(async (req, res) => {
  const b = req.body ?? {};
  const fields: Record<string, unknown> = {};
  // Validate types and lengths exactly like the admin PATCH: a self-service
  // body is internet-facing too. Previously an object/very long name or a
  // 5000-character value was stored verbatim (data corruption / UI breakage).
  if (b.name !== undefined) fields.name = textField(b.name, 'name', { required: true, max: 120 });
  if (b.mobile !== undefined) fields.mobile = textField(b.mobile, 'mobile', { max: 30 });
  if (b.emergency_contact !== undefined) fields.emergency_contact = textField(b.emergency_contact, 'emergency_contact', { max: 200 });
  if (b.location !== undefined) fields.location = textField(b.location, 'location', { max: 120 });
  if (b.avatar !== undefined) fields.avatar = textField(b.avatar, 'avatar', { max: 500 });
  const keys = Object.keys(fields);
  if (keys.length === 0) throw badRequest('No updatable fields provided');

  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  await query(`update profiles set ${sets} where id = $1`, [req.user!.id, ...keys.map(k => fields[k])]);

  // Return the same full client shape as login/me (team, manager and shift
  // names included) so the profile screen keeps its derived labels.
  const profile = await profileRow(req.user!.id);
  res.json({ user: profile ? toClientUser(profile) : null });
}));

/**
 * POST /api/auth/change-password — self-service password change.
 */
router.post('/change-password', requireAuth, asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  if (!currentPassword || !newPassword) throw badRequest('currentPassword and newPassword are required');
  if (String(newPassword).length < 8) throw badRequest('New password must be at least 8 characters');

  const { rows } = await query('select password_hash from profiles where id = $1', [req.user!.id]);
  const ok = rows[0]?.password_hash && await bcrypt.compare(String(currentPassword), rows[0].password_hash);
  if (!ok) throw unauthorized('Current password is incorrect');

  const hash = await bcrypt.hash(String(newPassword), 10);
  await query('update profiles set password_hash = $1 where id = $2', [hash, req.user!.id]);
  // Semantic event for the security timeline; the row trigger already recorded
  // the profiles UPDATE (with password_hash redacted).
  await writeAuditEvent({
    action: 'PASSWORD_CHANGE',
    table: 'profiles',
    recordId: req.user!.id,
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    organizationId: req.user!.organizationId,
    details: { email: req.user!.email, self_service: true },
    req,
  });
  res.json({ success: true });
}));

/**
 * POST /api/auth/logout — revoke the presented token(s) server-side.
 * The access token's jti is always revoked; when the client sends
 * { refreshToken } that refresh token's jti is revoked too, so a stolen copy
 * of the 30-day refresh token cannot be replayed after sign-out.
 */
router.post('/logout', requireAuth, asyncHandler(async (req, res) => {
  const revokedRefreshToken = (() => {
    const refreshToken = req.body?.refreshToken;
    if (!refreshToken) return false;
    try {
      const payload = verifyToken(String(refreshToken));
      return payload.type === 'refresh' && payload.sub === req.user!.id;
    } catch {
      return false;
    }
  })();
  if (req.tokenPayload) await revokeToken(req.tokenPayload);
  const refreshToken = req.body?.refreshToken;
  if (refreshToken) {
    try {
      const payload = verifyToken(String(refreshToken));
      // Only the caller's own refresh token may be revoked with their session.
      if (payload.type === 'refresh' && payload.sub === req.user!.id) {
        await revokeToken(payload);
      }
    } catch { /* malformed/expired refresh token: nothing to revoke */ }
  }
  await writeAuditEvent({
    action: 'LOGOUT',
    table: 'auth',
    recordId: req.user!.id,
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    organizationId: req.user!.organizationId,
    details: {
      access_token_revoked: Boolean(req.tokenPayload?.jti),
      refresh_token_revoked: revokedRefreshToken,
    },
    req,
  });
  res.json({ success: true });
}));

export default router;
