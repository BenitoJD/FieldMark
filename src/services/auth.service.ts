import { apiFetch, api, setTokens, clearTokens, buildUserFromProfile, ApiError } from './api';
import { User } from '../types';
import { organizationService } from './organization.service';
import { sessionManager } from './session/sessionManager';
import { apiClient } from './api.client';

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
    organizationService.clearCache();
    apiClient.notify();
  },

  /**
   * Password reset flows: there is no email system, so there is no emailed
   * recovery link. An administrator sets the new password from the Team
   * Directory. The signature is kept so the ResetPassword page keeps
   * compiling until that page is simplified.
   */
  async finalizePasswordReset(_token: string, newPassword: string): Promise<boolean> {
    try {
      await api.post('/api/auth/change-password', { currentPassword: newPassword, newPassword });
      return true;
    } catch {
      return false;
    }
  },

  /** Kept for API compatibility; no-op without an email system. */
  async requestVerificationEmail(_email: string): Promise<{ success: boolean; message?: string }> {
    return { success: true, message: 'Account activation is handled by your administrator.' };
  },

  /** Kept for API compatibility; there is no emailed reset flow. */
  async requestPasswordReset(_email: string): Promise<{ ok: boolean; error?: string }> {
    return { ok: false, error: 'Password resets are handled by your administrator.' };
  },

  /**
   * Fetch the current user's profile (used on session restore paths).
   * Also warms the apiClient org cache for the page-refresh case.
   */
  async getCurrentUser(): Promise<User | null> {
    try {
      const data = await api.get<{ user: any }>('/api/auth/me');
      apiClient.setOrganizationId(data.user.organizationId ?? data.user.organization_id);
      apiClient.setAuthRole(data.user.role);
      return buildUserFromProfile(data.user);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearTokens();
      }
      return null;
    }
  },
};
