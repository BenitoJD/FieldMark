import { apiFetch, api, setTokens, clearTokens, buildUserFromProfile, ApiError } from './api';
import { User } from '../types';
import { organizationService } from './organization.service';
import { sessionManager } from './session/sessionManager';
import { apiClient } from './api.client';
import { setOrgTimeZone } from '../utils/date';
import { employeeService } from './employee.service';
import { attendanceService } from './attendance.service';
import { leaveService } from './leave.service';

/**
 * There is no emailed recovery link on the plain REST backend: an administrator
 * sets a new password for an account from the Team Directory. Shared by the
 * ResetPassword screen and the service so the wording cannot drift.
 */
export const PASSWORD_RESET_ADMIN_MESSAGE =
  'Password resets are handled by your administrator — ask HR to reset it in the Team Directory.';

export const authService = {
  /**
   * POST /api/auth/login. Returns the app User on success; on failure a
   * human-readable error mirroring the old Supabase messages.
   */
  async login(email: string, pass: string): Promise<{ user: User | null; error?: string }> {
    try {
      const data = await apiFetch<{
        accessToken: string;
        refreshToken: string;
        user: any;
      }>('/api/auth/login', {
        method: 'POST',
        body: { email, password: pass },
        noAuthRetry: true,
      });

      setTokens({ accessToken: data.accessToken, refreshToken: data.refreshToken });

      const appUser = buildUserFromProfile(data.user);
      apiClient.setOrganizationId(data.user.organization_id ?? data.user.organizationId);
      apiClient.setAuthRole(data.user.role);
      setOrgTimeZone((data as any).organization?.timezone ?? data.user.timezone);
      return { user: appUser };
    } catch (err: any) {
      // The server already returns friendly messages for unverified/deactivated
      // accounts; surface them verbatim.
      return { user: null, error: err?.message || 'Login failed.' };
    }
  },

  async logout() {
    // sessionManager.forceLogout() is the single exit path that clears tokens.
    await sessionManager.forceLogout('USER_INITIATED');
    // Logout does not reload the page, so every module-level cache survives.
    // Without this, the next account on the same tab is served the previous
    // user's org-wide directory (including salary) and attendance for the TTL.
    employeeService.clearCache();
    attendanceService.clearCache();
    leaveService.clearCache();
    organizationService.clearCache();
    apiClient.notify();
  },

  /**
   * Password reset flows: there is no email system and no token-based reset
   * endpoint, so there is nothing to finalize client-side. Previously this
   * posted { currentPassword: newPassword } to /api/auth/change-password and
   * therefore ALWAYS failed (the server needs the real current password).
   * Return an explicit, user-facing failure instead of making a bogus request.
   * The ResetPassword screen shows this message and links back to login.
   */
  async finalizePasswordReset(
    _token: string,
    _newPassword: string,
  ): Promise<{ ok: false; message: string }> {
    return { ok: false, message: PASSWORD_RESET_ADMIN_MESSAGE };
  },

  /** Kept for API compatibility; no-op without an email system. */
  async requestVerificationEmail(_email: string): Promise<{ success: boolean; message?: string }> {
    return { success: true, message: 'Account activation is handled by your administrator.' };
  },

  /** Kept for API compatibility; there is no emailed reset flow. */
  async requestPasswordReset(_email: string): Promise<{ ok: boolean; error?: string }> {
    return { ok: false, error: PASSWORD_RESET_ADMIN_MESSAGE };
  },

  /**
   * Fetch the current user's profile (used on session restore paths).
   * Also warms the apiClient org cache for the page-refresh case.
   */
  async getCurrentUser(): Promise<User | null> {
    try {
      const data = await api.get<{ user: any; organization?: any }>('/api/auth/me');
      setOrgTimeZone(data.organization?.timezone);
      apiClient.setOrganizationId(data.user.organizationId ?? data.user.organization_id);
      apiClient.setAuthRole(data.user.role);
      return buildUserFromProfile(data.user);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearTokens();
        // Do not keep API responses for a session that has just ended.
        void sessionManager.clearPrivateCaches();
      }
      return null;
    }
  },
};
