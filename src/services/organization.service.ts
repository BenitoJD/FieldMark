import { api, getFileUrl } from './api';
import { apiClient, dedupe } from './api.client';
import { AppConfig, Holiday, Team, LeavePolicy, LeaveWorkflow, OrgReviewConfig, CustomLeaveType, OrgNotificationConfig, SubscriptionInfo, User } from '../types';
import { DEFAULT_CONFIG, DEFAULT_REVIEW_CONFIG, DEFAULT_LEAVE_TYPES, DEFAULT_NOTIFICATION_CONFIG } from '../constants';
import { shiftService } from './shift.service';
import { normalizeReviewConfig } from '../components/review/reviewConfig';

const ORG_CACHE_TTL = 5 * 60 * 1000;
// One timestamp PER cached key. A single shared timestamp meant every miss on
// any key re-armed the TTL, so a key that was read often (app_config on each
// dashboard mount) kept every other setting cached indefinitely.
const cacheTimestamps = new Map<string, number>();

function isCacheValid(key: string): boolean {
  const ts = cacheTimestamps.get(key) ?? 0;
  return ts > 0 && Date.now() - ts < ORG_CACHE_TTL;
}
function touchCache(key: string): void {
  cacheTimestamps.set(key, Date.now());
}

let cachedConfig: AppConfig | null = null;
let cachedDepartments: string[] | null = null;
let cachedDesignations: string[] | null = null;
let cachedHolidays: Holiday[] | null = null;
let cachedLeavePolicy: LeavePolicy | null = null;
let cachedReviewConfig: OrgReviewConfig | null = null;
let cachedLeaveTypes: CustomLeaveType[] | null = null;
let cachedTeams: Team[] | null = null;
let cachedNotificationConfig: OrgNotificationConfig | null = null;



// Parallel readers of one key (prefetch + the page itself) share a single request.
function getSetting(key: string, defaultValue: any) {
  return dedupe(`setting:${key}`, () => fetchSetting(key, defaultValue));
}

async function fetchSetting(key: string, defaultValue: any) {
  try {
    // GET /api/settings/:key → { key, value, updated } where value is a JSON
    // string (or null when the key has never been set).
    const res = await api.get<{ key: string; value: string | null; updated: string | null }>(
      `/api/settings/${encodeURIComponent(key)}`,
    );
    if (res?.value != null) {
      try {
        return typeof res.value === 'string' ? JSON.parse(res.value) : res.value;
      } catch {
        return defaultValue;
      }
    }
    return defaultValue;
  } catch (e: any) {
    console.warn(`[OrgService] Failed to fetch setting '${key}':`, e?.message || e);
    return defaultValue;
  }
}

async function setSetting(key: string, value: any) {
  // PUT /api/settings/:key upserts. The server stores the value as a JSON
  // string, mirroring what the old PostgREST upserts persisted.
  await api.put(`/api/settings/${encodeURIComponent(key)}`, { value });
}

export const organizationService = {
  clearCache() {
    cachedConfig = null;
    cachedDepartments = null;
    cachedDesignations = null;
    cachedHolidays = null;
    cachedLeavePolicy = null;
    cachedReviewConfig = null;
    cachedTeams = null;
    cachedLeaveTypes = null;
    cachedNotificationConfig = null;
    cacheTimestamps.clear();
    shiftService.clearCache();
  },

  async prefetchMetadata() {
    // Two tiers to keep iOS LTE login responsive. Tier 1 is what the dashboard
    // shell needs to render correctly (company name + role lists). Tier 2 is
    // module-specific (Leave, Attendance, Team Directory) and is fired in the
    // background so it doesn't block the first paint of the authenticated UI.
    try {
      await Promise.all([
        organizationService.getConfig(),
        organizationService.getDepartments(),
        organizationService.getDesignations(),
      ]);
    } catch (e) {
      console.warn('Metadata prefetch (tier 1) partial failure', e);
    }
    // Fire-and-forget — never blocks the caller, errors are logged only.
    Promise.allSettled([
      organizationService.getHolidays(),
      organizationService.getTeams(),
      organizationService.getLeavePolicy(),
      shiftService.getShifts(),
    ]).then(results => {
      const failed = results.filter(r => r.status === 'rejected');
      if (failed.length) console.warn('Metadata prefetch (tier 2) partial failure', failed);
    });
  },

  getSetting,
  setSetting,

  // Platform-level settings collapse into the org-scoped store on the plain
  // REST backend (it resolves the caller's organization itself).

  async setPlatformSetting(key: string, value: any) {
    await setSetting(key, value);
  },

  async getPlatformSetting(key: string, defaultValue: any) {
    return fetchSetting(key, defaultValue);
  },

  /** Single-org backend — propagating to "all organizations" is one write. */
  async setSettingForAllOrganizations(key: string, value: any) {
    await setSetting(key, value);
  },

  async getConfig(): Promise<AppConfig> {
    if (cachedConfig && isCacheValid('config')) return cachedConfig;
    const val = await getSetting('app_config', DEFAULT_CONFIG);
    cachedConfig = val;
    touchCache('config');
    return val;
  },

  async setConfig(config: AppConfig) {
    await setSetting('app_config', config);
    cachedConfig = config;
    apiClient.notify();
  },

  async getDepartments(): Promise<string[]> {
    if (cachedDepartments && isCacheValid('departments')) return cachedDepartments;
    const val = await getSetting('departments', []);
    const arr = Array.isArray(val) ? val : [];
    cachedDepartments = arr;
    touchCache('departments');
    return arr;
  },

  async setDepartments(depts: string[]) {
    await setSetting('departments', depts);
    cachedDepartments = depts;
    apiClient.notify();
  },

  async getDesignations(): Promise<string[]> {
    if (cachedDesignations && isCacheValid('designations')) return cachedDesignations;
    const val = await getSetting('designations', []);
    const arr = Array.isArray(val) ? val : [];
    cachedDesignations = arr;
    touchCache('designations');
    return arr;
  },

  async setDesignations(desigs: string[]) {
    await setSetting('designations', desigs);
    cachedDesignations = desigs;
    apiClient.notify();
  },

  async getHolidays(): Promise<Holiday[]> {
    if (cachedHolidays && isCacheValid('holidays')) return cachedHolidays;
    const val = await getSetting('holidays', []);
    const arr = Array.isArray(val) ? val : [];
    cachedHolidays = arr;
    touchCache('holidays');
    return arr;
  },

  async setHolidays(hols: Holiday[]) {
    await setSetting('holidays', hols);
    cachedHolidays = hols;
    apiClient.notify();
  },

  async getTeams(): Promise<Team[]> {
    if (cachedTeams && isCacheValid('teams')) return cachedTeams;
    try {
      const { data } = await api.get<{ data: any[] }>('/api/teams');
      console.log(`[OrgService] Fetched ${data?.length ?? 0} teams`);
      cachedTeams = (data ?? []).map(r => ({
        id: r.id,
        name: r.name,
        leaderId: r.leader_id,
        department: r.department,
        organizationId: r.organization_id,
      }));
      return cachedTeams;
    } catch (e: any) {
      console.error('[OrgService] Failed to fetch teams:', e?.message || e);
      return [];
    }
  },

  async createTeam(data: Partial<Team>) {
    const { data: record } = await api.post<{ data: any }>('/api/teams', {
      name: data.name,
      leader_id: data.leaderId,
      department: data.department,
    });
    cachedTeams = null;
    apiClient.notify();
    return record;
  },

  async updateTeam(id: string, data: Partial<Team>) {
    await api.patch(`/api/teams/${id}`, {
      name: data.name,
      leader_id: data.leaderId,
      department: data.department,
    });
    cachedTeams = null;
    apiClient.notify();
  },

  async deleteTeam(id: string) {
    await api.del(`/api/teams/${id}`);
    cachedTeams = null;
    apiClient.notify();
  },

  async getWorkflows(): Promise<LeaveWorkflow[]> {
    const val = await getSetting('workflows', []);
    return Array.isArray(val) ? val : [];
  },

  async setWorkflows(wfs: LeaveWorkflow[]) {
    await setSetting('workflows', wfs);
    apiClient.notify();
  },

  async getLeavePolicy(): Promise<LeavePolicy> {
    if (cachedLeavePolicy && isCacheValid('leave_policy')) return cachedLeavePolicy;
    const defaultPolicy: LeavePolicy = { defaults: { ANNUAL: 15, CASUAL: 10, SICK: 14 }, overrides: {} };
    const val = await getSetting('leave_policy', defaultPolicy);
    // Two stored shapes exist: {defaults, overrides} (new) and a flat
    // {ANNUAL: 15, CASUAL: 10, ...} map (seed). Accept both so admin-edited
    // quotas are never silently ignored.
    const val2: any = val ?? {};
    const normalized: LeavePolicy = val2.defaults
      ? { defaults: val2.defaults ?? defaultPolicy.defaults, overrides: val2.overrides ?? {} }
      : { defaults: { ...defaultPolicy.defaults, ...val2 }, overrides: {} };
    cachedLeavePolicy = normalized;
    return normalized;
  },

  async setLeavePolicy(policy: LeavePolicy) {
    await setSetting('leave_policy', policy);
    cachedLeavePolicy = policy;
    apiClient.notify();
  },

  async getReviewConfig(): Promise<OrgReviewConfig> {
    if (cachedReviewConfig && isCacheValid('review_config')) return cachedReviewConfig;
    const val = await getSetting('review_config', DEFAULT_REVIEW_CONFIG);
    // Legacy rows may lack overallRatings / competency descriptions / use the
    // old rating-scale shape — normalise once here so every consumer is safe.
    const normalized = normalizeReviewConfig(val);
    cachedReviewConfig = normalized;
    return normalized;
  },

  async setReviewConfig(config: OrgReviewConfig) {
    await setSetting('review_config', config);
    cachedReviewConfig = config;
    apiClient.notify();
  },

  async getLeaveTypes(): Promise<CustomLeaveType[]> {
    if (cachedLeaveTypes && isCacheValid('leave_types')) return cachedLeaveTypes;
    const val = await getSetting('leave_types', DEFAULT_LEAVE_TYPES);
    const arr = Array.isArray(val) ? val : DEFAULT_LEAVE_TYPES;
    cachedLeaveTypes = arr;
    return arr;
  },

  async setLeaveTypes(types: CustomLeaveType[]) {
    await setSetting('leave_types', types);
    cachedLeaveTypes = types;
    apiClient.notify();
  },

  async getNotificationConfig(): Promise<OrgNotificationConfig> {
    if (cachedNotificationConfig && isCacheValid('notification_config')) return cachedNotificationConfig;
    const val = await getSetting('notification_config', DEFAULT_NOTIFICATION_CONFIG);
    cachedNotificationConfig = val;
    return val;
  },

  async setNotificationConfig(config: OrgNotificationConfig) {
    await setSetting('notification_config', config);
    cachedNotificationConfig = config;
    apiClient.notify();
  },

  async getAdminUnverifiedUsers() {
    try {
      const { employees } = await api.get<{ employees: any[] }>('/api/employees?includeInactive=1');
      return (employees ?? [])
        .filter(e => !e.verified)
        .map(e => ({
          id: e.id,
          name: e.name,
          email: e.email,
          employee_id: e.employeeId,
          department: e.department,
          designation: e.designation,
          created: e.created,
        }));
    } catch { return []; }
  },

  async adminVerifyUser(userId: string) {
    try {
      await api.post(`/api/employees/${userId}/verify`);
      return { success: true };
    } catch (err: any) {
      return { success: false, message: err?.message || 'Verification failed' };
    }
  },

  async getOnboardingStatus(): Promise<{ dismissed: boolean } | null> {
    return getSetting('onboarding_status', null);
  },

  async setOnboardingStatus(status: { dismissed: boolean }): Promise<void> {
    await setSetting('onboarding_status', status);
  },

  // Every HelpButton on a page calls this on mount, so they share one request.
  // A missing key (404 / null value) simply means no custom links yet.
  getGuideHelpLinks(): Promise<Record<string, string>> {
    return dedupe('guide_help_links', async () => {
      try {
        const res = await api.get<{ value: string | null }>(`/api/settings/guide_help_links`);
        if (res?.value) {
          try {
            return typeof res.value === 'string' ? JSON.parse(res.value) : res.value;
          } catch { /* malformed value — fall through */ }
        }
      } catch { /* endpoint unavailable — no custom links */ }
      return {};
    });
  },

  /**
   * Subscriptions are not part of the plain REST backend; every organization is
   * treated as active and unblocked. Super Admins (no org) get the same.
   */
  async getSubscriptionStatus(user: User | null): Promise<SubscriptionInfo | null> {
    if (!user) return null;
    return {
      status: 'ACTIVE',
      isSuperAdmin: false,
      isReadOnly: false,
      isBlocked: false,
      showAds: false,
      isDemo: false,
    };
  },

  async getOrgBranding(): Promise<{ name: string; address: string; logoDataUrl: string | null }> {
    try {
      const data = await api.get<{ organization: any }>('/api/auth/me');
      const org = data?.organization;
      return {
        name: org?.name || '',
        address: org?.address || '',
        logoDataUrl: getFileUrl(org?.logo) ?? null,
      };
    } catch { return { name: '', address: '', logoDataUrl: null }; }
  },

  async testSupabaseConnection(): Promise<{ success: boolean; message: string }> {
    try {
      await api.get('/api/health');
      return { success: true, message: 'Connection successful!' };
    } catch (err: any) {
      return { success: false, message: err?.message || 'Connection failed' };
    }
  },
};
