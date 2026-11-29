import { api } from './api';
import { apiClient } from './api.client';
import { employeeService } from './employee.service';

export const verificationService = {
  async checkVerified(_email: string): Promise<boolean> {
    try {
      // The session /api/auth/me returns the fresh profile, including verified.
      const data = await api.get<{ user: any }>('/api/auth/me');
      return !!data?.user?.verified;
    } catch {
      return false;
    }
  },

  async testEmailConfiguration(_testEmail: string): Promise<{ success: boolean; message: string }> {
    // There is no email system on the plain REST backend.
    return { success: false, message: 'Email delivery is not available. Accounts are activated by an administrator.' };
  },

  async getUnverifiedUsers(): Promise<{
    success: boolean;
    count: number;
    users: Array<{ id: string; email: string; name: string; role: string; created: string; updated: string }>;
    error?: string;
  }> {
    try {
      const res = await api.get<{ employees: any[] }>('/api/employees?includeInactive=1');
      const users = (res?.employees || [])
        .filter(r => !r.verified)
        .map(r => ({
          id: r.id,
          email: r.email || '',
          name: r.name || '',
          role: r.role || '',
          created: r.created || '',
          updated: r.updated || '',
        }));
      return { success: true, count: users.length, users };
    } catch (err: any) {
      return { success: false, count: 0, users: [], error: err?.message || 'Failed to fetch users' };
    }
  },

  async manuallyVerifyUser(userId: string): Promise<{ success: boolean; message: string }> {
    try {
      await api.post(`/api/employees/${userId}/verify`);
      apiClient.notify();
      return { success: true, message: 'User verified successfully' };
    } catch (err: any) {
      return { success: false, message: err?.message || 'Verification failed' };
    }
  },

  // Fully activate an account: the server marks the profile verified and ACTIVE
  // so the user can log in immediately (no emailed confirmation link exists).
  async adminActivateUser(userId: string): Promise<{ success: boolean; message: string }> {
    try {
      await api.post(`/api/employees/${userId}/verify`);
      employeeService.clearCache();
      apiClient.notify();
      return { success: true, message: 'Account activated' };
    } catch (err: any) {
      return { success: false, message: err?.message || 'Activation failed' };
    }
  },

  async waitForEmailVerification(
    email: string,
    maxWaitMinutes: number = 5,
  ): Promise<{ verified: boolean; timeoutMs: number }> {
    const pollIntervalMs = 10000;
    const maxChecks = (maxWaitMinutes * 60 * 1000) / pollIntervalMs;
    let checks = 0;

    return new Promise((resolve) => {
      const interval = setInterval(async () => {
        checks++;
        const verified = await verificationService.checkVerified(email);
        if (verified) {
          clearInterval(interval);
          resolve({ verified: true, timeoutMs: checks * pollIntervalMs });
          return;
        }
        if (checks >= maxChecks) {
          clearInterval(interval);
          resolve({ verified: false, timeoutMs: checks * pollIntervalMs });
        }
      }, pollIntervalMs);
    });
  },
};
