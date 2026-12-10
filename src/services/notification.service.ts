/**
 * Notification API surface — the single client for docs/NOTIFICATIONS.md.
 *
 * Every method maps snake_case wire DTOs to the camelCase UI models. List /
 * preference reads throw so surfaces can render honest error + retry states;
 * the provider catches and degrades (badge keeps working).
 *
 * The server is rolled out independently of this client, so paginated reads
 * defensively accept the legacy {data: []} shape and preference reads fall
 * back to the legacy settings alias until the new routes are live.
 */

import { api, ApiError, getApiBaseUrl, getTokens } from './api';
import { apiClient } from './api.client';
import {
  AppNotification,
  NotificationCounts,
  NotificationPage,
  NotificationPreferencesResponse,
  NotificationPriority,
  NotificationStats,
  NotificationType,
  SendBulkNotificationPayload,
  SendNotificationPayload,
  UserNotificationPreferences,
} from '../types';
import { DEFAULT_NOTIFICATION_CONFIG } from '../constants';
import {
  normalizeMutedTypes,
  normalizeOrgContext,
  normalizePreferences,
  toPreferencePayload,
} from '../utils/notificationPreferences';

export const NOTIFICATION_STREAM_PATH = '/api/notifications/stream';
const PREFERENCES_PATH = '/api/notifications/preferences';
const LEGACY_PREFERENCES_PATH = '/api/settings/user-prefs/notification';

/** Absolute SSE URL for the current API origin. */
export const getNotificationStreamUrl = (): string =>
  getApiBaseUrl().replace(/\/+$/, '') + NOTIFICATION_STREAM_PATH;

/** Authorization header for the fetch-based stream (EventSource can't send it). */
export const getNotificationStreamHeaders = (): Record<string, string> => {
  const tokens = getTokens();
  return {
    Accept: 'text/event-stream',
    ...(tokens ? { Authorization: 'Bearer ' + tokens.accessToken } : {}),
  };
};

const VALID_TYPES: NotificationType[] = [
  'ANNOUNCEMENT', 'LEAVE', 'ATTENDANCE', 'REVIEW', 'SYSTEM', 'NEW_REGISTRATION', 'UPGRADE_REQUEST',
];
const VALID_PRIORITIES: NotificationPriority[] = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];

export const isNotificationType = (value: unknown): value is NotificationType =>
  typeof value === 'string' && (VALID_TYPES as string[]).includes(value);

export const isNotificationPriority = (value: unknown): value is NotificationPriority =>
  typeof value === 'string' && (VALID_PRIORITIES as string[]).includes(value);

export const mapNotification = (r: any): AppNotification => ({
  id: String(r?.id ?? ''),
  organizationId: r?.organization_id ?? '',
  userId: r?.user_id ?? '',
  type: isNotificationType(r?.type) ? r.type : 'SYSTEM',
  title: r?.title || '',
  message: r?.message ?? undefined,
  isRead: !!r?.is_read,
  readAt: r?.read_at ?? null,
  priority: isNotificationPriority(r?.priority) ? r.priority : 'NORMAL',
  referenceId: r?.reference_id ?? null,
  referenceType: r?.reference_type ?? null,
  actionUrl: r?.action_url ?? null,
  metadata: r?.metadata && typeof r.metadata === 'object' ? r.metadata : null,
  created: r?.created ?? new Date().toISOString(),
  updated: r?.updated ?? r?.created ?? new Date().toISOString(),
  ...(r?.recipient_name ? { recipientName: String(r.recipient_name) } : {}),
  ...(r?.recipient_email ? { recipientEmail: String(r.recipient_email) } : {}),
  ...(r?.recipient_role ? { recipientRole: String(r.recipient_role) } : {}),
});

/**
 * 403s from admin-only endpoints are an expected authorization outcome for
 * lower roles (the UI hides those actions), not a bug to log as an error.
 */
export const isForbidden = (e: any): boolean =>
  e?.status === 403 || /forbidden|requires role|permission/i.test(String(e?.message || ''));

const isMissingRoute = (e: any): boolean =>
  e instanceof ApiError ? e.status === 404 || e.status === 405 : e?.status === 404 || e?.status === 405;

export interface FetchNotificationsParams {
  limit?: number;
  cursor?: string | null;
  type?: NotificationType | 'ALL';
  unread?: boolean;
  q?: string;
  includeMuted?: boolean;
  /** Admin org-wide log (ADMIN/HR). */
  all?: boolean;
  recipientId?: string;
}

const buildListQuery = (params: FetchNotificationsParams): string => {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.cursor) search.set('cursor', params.cursor);
  if (params.type && params.type !== 'ALL') search.set('type', params.type);
  if (params.unread) search.set('unread', '1');
  if (params.q && params.q.trim()) search.set('q', params.q.trim().slice(0, 100));
  if (params.includeMuted) search.set('include_muted', '1');
  if (params.all) search.set('all', '1');
  if (params.all && params.recipientId) search.set('recipientId', params.recipientId);
  const qs = search.toString();
  return '/api/notifications' + (qs ? '?' + qs : '');
};

const normalizePage = (raw: any, requestedLimit: number, requestedUnread: boolean): NotificationPage => {
  const data: AppNotification[] = Array.isArray(raw?.data) ? raw.data.map(mapNotification) : [];
  const pageRaw = raw?.page;
  const unreadCount =
    typeof raw?.unreadCount === 'number'
      ? raw.unreadCount
      : requestedUnread
        ? 0
        : data.filter(n => !n.isRead).length;
  const hasMore =
    typeof pageRaw?.hasMore === 'boolean'
      ? pageRaw.hasMore
      : typeof raw?.hasMore === 'boolean'
        ? raw.hasMore
        : false;
  const nextCursor = pageRaw?.nextCursor ?? raw?.nextCursor ?? null;
  return {
    data,
    page: {
      nextCursor: hasMore ? nextCursor : null,
      hasMore,
      limit: typeof pageRaw?.limit === 'number' ? pageRaw.limit : requestedLimit,
    },
    unreadCount,
    total: typeof raw?.total === 'number' ? raw.total : data.length,
  };
};

const normalizePreferencesResponse = (raw: any): NotificationPreferencesResponse => ({
  prefs: normalizePreferences(raw?.prefs ?? raw?.value ?? raw),
  org: raw?.org ? normalizeOrgContext(raw.org) : {
    quietHours: DEFAULT_NOTIFICATION_CONFIG.quietHours,
    enabledTypes: [...DEFAULT_NOTIFICATION_CONFIG.enabledTypes],
  },
});

const legacyPreferencesGet = async (): Promise<NotificationPreferencesResponse> => {
  const raw = await api.get<any>(LEGACY_PREFERENCES_PATH);
  return normalizePreferencesResponse(raw);
};

const emptyCounts = (): NotificationCounts => ({ total: 0, unread: 0, byType: {}, unreadByType: {} });

const countByType = (items: AppNotification[]): Partial<Record<NotificationType, number>> => {
  const counts: Partial<Record<NotificationType, number>> = {};
  for (const item of items) counts[item.type] = (counts[item.type] ?? 0) + 1;
  return counts;
};

const chunk = <T,>(items: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
};

export interface SendResult {
  notifications: AppNotification[];
  delivered: number;
}

export const notificationService = {
  // ---- reads -----------------------------------------------------------------
  async fetchNotifications(params: FetchNotificationsParams = {}): Promise<NotificationPage> {
    const limit = params.limit ?? 20;
    const raw = await api.get<any>(buildListQuery(params));
    return normalizePage(raw, limit, !!params.unread);
  },

  /** Backwards-compatible simple list (recent notifications for the bell). */
  async getNotifications(limit = 20): Promise<AppNotification[]> {
    try {
      const page = await this.fetchNotifications({ limit });
      return page.data;
    } catch (e: any) {
      if (!isForbidden(e)) console.error('[NotificationService] Failed to fetch notifications:', e?.message || e);
      return [];
    }
  },

  async getUnreadCount(): Promise<{ count: number; byType: Partial<Record<NotificationType, number>> }> {
    try {
      const raw = await api.get<any>('/api/notifications/unread-count');
      return {
        count: typeof raw?.count === 'number' ? raw.count : 0,
        byType: raw?.byType && typeof raw.byType === 'object' ? raw.byType : {},
      };
    } catch (e: any) {
      if (!isForbidden(e)) console.error('[NotificationService] Failed to get unread count:', e?.message || e);
      return { count: 0, byType: {} };
    }
  },

  async getCounts(): Promise<NotificationCounts> {
    try {
      const raw = await api.get<any>('/api/notifications/counts');
      return {
        total: typeof raw?.total === 'number' ? raw.total : 0,
        unread: typeof raw?.unread === 'number' ? raw.unread : 0,
        byType: raw?.byType && typeof raw.byType === 'object' ? raw.byType : {},
        unreadByType: raw?.unreadByType && typeof raw.unreadByType === 'object' ? raw.unreadByType : {},
      };
    } catch (e: any) {
      if (!isMissingRoute(e)) throw e;
      // Transitional fallback while the counts route is being deployed.
      try {
        const [unread, page] = await Promise.all([
          this.getUnreadCount(),
          this.fetchNotifications({ limit: 100 }),
        ]);
        return {
          total: page.total,
          unread: unread.count,
          byType: countByType(page.data),
          unreadByType: countByType(page.data.filter(n => !n.isRead)),
        };
      } catch {
        return emptyCounts();
      }
    }
  },

  async getStats(): Promise<NotificationStats | null> {
    try {
      const raw = await api.get<any>('/api/notifications/stats');
      return {
        total: typeof raw?.total === 'number' ? raw.total : 0,
        unread: typeof raw?.unread === 'number' ? raw.unread : 0,
        today: typeof raw?.today === 'number' ? raw.today : 0,
        last7d: Array.isArray(raw?.last7d)
          ? raw.last7d.map((d: any) => ({ date: String(d?.date ?? ''), count: Number(d?.count ?? 0) }))
          : [],
        byType: raw?.byType && typeof raw.byType === 'object' ? raw.byType : {},
        recipients: typeof raw?.recipients === 'number' ? raw.recipients : 0,
      };
    } catch (e: any) {
      if (isMissingRoute(e) || isForbidden(e)) return null;
      throw e;
    }
  },

  // ---- mutations ---------------------------------------------------------------
  async markRead(id: string, isRead = true): Promise<{ notification: AppNotification | null; unreadCount?: number }> {
    const raw = await api.patch<any>('/api/notifications/' + encodeURIComponent(id.trim()), { is_read: isRead });
    apiClient.notify();
    return {
      notification: raw?.data ? mapNotification(raw.data) : null,
      unreadCount: typeof raw?.unreadCount === 'number' ? raw.unreadCount : undefined,
    };
  },

  /** Kept for callers that predate the read/unread toggle. */
  async markAsRead(id: string): Promise<void> {
    await this.markRead(id, true);
  },

  async markAllRead(): Promise<{ updated: number; unreadCount: number }> {
    const raw = await api.post<any>('/api/notifications/read-all');
    apiClient.notify();
    return {
      updated: typeof raw?.updated === 'number' ? raw.updated : 0,
      unreadCount: typeof raw?.unreadCount === 'number' ? raw.unreadCount : 0,
    };
  },

  /** Backwards-compatible alias. */
  async markAllAsRead(): Promise<void> {
    await this.markAllRead();
  },

  async deleteNotification(id: string): Promise<void> {
    await api.del('/api/notifications/' + encodeURIComponent(id.trim()));
    apiClient.notify();
  },

  /** Delete the caller's own notifications. */
  async deleteMine(): Promise<number> {
    const raw = await api.del<any>('/api/notifications?scope=mine');
    apiClient.notify();
    return typeof raw?.deleted === 'number' ? raw.deleted : 0;
  },

  /**
   * Admin console "clear all": whole organization. The server requires an
   * explicit scope so an accidental no-param call can never wipe the org.
   */
  async deleteAllNotifications(): Promise<number> {
    try {
      const raw = await api.del<any>('/api/notifications?scope=all');
      apiClient.notify();
      return typeof raw?.deleted === 'number' ? raw.deleted : 0;
    } catch (e: any) {
      if (isForbidden(e)) throw new Error('You do not have permission to delete notifications.');
      throw new Error('Failed to delete all notifications');
    }
  },

  // ---- admin sends -------------------------------------------------------------
  async sendNotification(payload: SendNotificationPayload): Promise<SendResult> {
    const raw = await api.post<any>('/api/notifications', {
      user_id: payload.userId.trim(),
      type: payload.type,
      title: payload.title,
      message: payload.message || null,
      priority: payload.priority || 'NORMAL',
      action_url: payload.actionUrl || null,
      metadata: payload.metadata ?? null,
    });
    apiClient.notify();
    return {
      notifications: raw?.data ? [mapNotification(raw.data)] : [],
      delivered: typeof raw?.delivered === 'number' ? raw.delivered : 1,
    };
  },

  /** Create one notification per recipient (batched at the 500-recipient cap). */
  async sendBulkNotification(payload: SendBulkNotificationPayload): Promise<SendResult> {
    const userIds = Array.from(new Set(payload.userIds.map(id => id.trim()).filter(Boolean)));
    if (userIds.length === 0) return { notifications: [], delivered: 0 };
    const notifications: AppNotification[] = [];
    let delivered = 0;
    for (const batch of chunk(userIds, 500)) {
      const raw = await api.post<any>('/api/notifications/bulk', {
        userIds: batch,
        type: payload.type,
        title: payload.title,
        message: payload.message || null,
        priority: payload.priority || 'NORMAL',
        action_url: payload.actionUrl || null,
        metadata: payload.metadata ?? null,
      });
      if (Array.isArray(raw?.data)) notifications.push(...raw.data.map(mapNotification));
      delivered += typeof raw?.delivered === 'number' ? raw.delivered : batch.length;
    }
    apiClient.notify();
    return { notifications, delivered };
  },

  // ---- legacy compatibility (used before the bulk API existed) ------------------
  async createNotification(data: {
    userId: string;
    type: NotificationType;
    title: string;
    message?: string;
    priority?: NotificationPriority;
    referenceId?: string;
    referenceType?: string;
    actionUrl?: string;
    metadata?: Record<string, any>;
  }): Promise<void> {
    try {
      await api.post('/api/notifications', {
        user_id: data.userId.trim(),
        type: data.type,
        title: data.title,
        message: data.message || null,
        priority: data.priority || 'NORMAL',
        reference_id: data.referenceId || null,
        reference_type: data.referenceType || null,
        action_url: data.actionUrl || null,
        metadata: data.metadata || null,
      });
      apiClient.notify();
    } catch (e: any) {
      if (!isForbidden(e)) console.error('[NotificationService] Failed to create notification:', e?.message || e);
    }
  },

  async createBulkNotifications(notifications: Array<{
    userId: string;
    type: NotificationType;
    title: string;
    message?: string;
    priority?: NotificationPriority;
    referenceId?: string;
    referenceType?: string;
    actionUrl?: string;
    metadata?: Record<string, any>;
  }>): Promise<void> {
    if (notifications.length === 0) return;
    try {
      const keyOf = (n: any) => JSON.stringify([
        n.type, n.title, n.message ?? null, n.priority ?? 'NORMAL',
        n.referenceId ?? null, n.referenceType ?? null, n.actionUrl ?? null,
        n.metadata ?? null,
      ]);
      const groups = new Map<string, { payload: any; userIds: string[] }>();
      for (const n of notifications) {
        const key = keyOf(n);
        if (!groups.has(key)) {
          groups.set(key, {
            payload: {
              type: n.type,
              title: n.title,
              message: n.message || null,
              priority: n.priority || 'NORMAL',
              action_url: n.actionUrl || null,
              metadata: n.metadata || null,
            },
            userIds: [],
          });
        }
        groups.get(key)!.userIds.push(n.userId.trim());
      }
      for (const { payload, userIds } of groups.values()) {
        await api.post('/api/notifications/bulk', { ...payload, userIds });
      }
      apiClient.notify();
    } catch (e: any) {
      if (!isForbidden(e)) console.error('[NotificationService] Failed to create bulk notifications:', e?.message || e);
    }
  },

  /** Legacy flat list (admin console before pagination landed). */
  async getAllNotifications(): Promise<AppNotification[]> {
    try {
      const page = await this.fetchNotifications({ all: true, limit: 200 });
      return page.data;
    } catch (e: any) {
      if (!isForbidden(e)) console.error('[NotificationService] Failed to fetch all notifications:', e?.message || e);
      return [];
    }
  },

  // ---- preferences ---------------------------------------------------------------
  async getPreferences(): Promise<NotificationPreferencesResponse> {
    try {
      const raw = await api.get<any>(PREFERENCES_PATH);
      return normalizePreferencesResponse(raw);
    } catch (e: any) {
      if (!isMissingRoute(e)) throw e;
      return legacyPreferencesGet();
    }
  },

  async savePreferences(prefs: UserNotificationPreferences): Promise<NotificationPreferencesResponse> {
    const payload = toPreferencePayload(prefs);
    try {
      const raw = await api.put<any>(PREFERENCES_PATH, payload);
      apiClient.notify();
      return normalizePreferencesResponse(raw);
    } catch (e: any) {
      if (!isMissingRoute(e)) throw e;
      const raw = await api.put<any>(LEGACY_PREFERENCES_PATH, payload);
      apiClient.notify();
      return normalizePreferencesResponse(raw);
    }
  },

  // ---- legacy names used through hrService ---------------------------------------
  async getUserPreferences(): Promise<UserNotificationPreferences> {
    try {
      return (await this.getPreferences()).prefs;
    } catch (e: any) {
      console.warn('[NotificationService] Failed to fetch preferences:', e?.message || e);
      return normalizePreferences(null);
    }
  },

  async setUserPreferences(prefs: UserNotificationPreferences): Promise<void> {
    await this.savePreferences({
      mutedTypes: normalizeMutedTypes(prefs.mutedTypes),
      quietHours: prefs.quietHours,
      toasts: prefs.toasts,
    });
  },
};

export default notificationService;
