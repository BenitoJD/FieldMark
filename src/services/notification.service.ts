
import { api } from './api';
import { apiClient } from './api.client';
import { AppNotification, NotificationType, NotificationPriority, UserNotificationPreferences } from '../types';
import { DEFAULT_USER_NOTIFICATION_PREFS } from '../constants';

const mapNotification = (r: any): AppNotification => ({
  id: r.id,
  userId: r.user_id || '',
  type: (r.type || 'SYSTEM') as NotificationType,
  title: r.title || '',
  message: r.message || undefined,
  isRead: !!r.is_read,
  priority: (r.priority || 'NORMAL') as NotificationPriority,
  referenceId: r.reference_id || undefined,
  referenceType: r.reference_type || undefined,
  actionUrl: r.action_url || undefined,
  metadata: r.metadata || undefined,
  organizationId: r.organization_id,
  created: r.created,
  updated: r.updated,
});

/**
 * 403s from admin-only endpoints are an expected authorization outcome for
 * lower roles (the UI hides those actions), not a bug to log as an error.
 */
const isForbidden = (e: any): boolean =>
  e?.status === 403 || /forbidden|requires role|permission/i.test(String(e?.message || ''));

export const notificationService = {
  async getNotifications(): Promise<AppNotification[]> {
    try {
      // Server scopes to the caller's user id (RLS equivalent).
      const { data } = await api.get<{ data: any[] }>('/api/notifications');
      return (data ?? []).map(mapNotification);
    } catch (e: any) {
      if (!isForbidden(e)) console.error('[NotificationService] Failed to fetch notifications:', e?.message || e);
      return [];
    }
  },

  async getUnreadCount(): Promise<number> {
    try {
      const { count } = await api.get<{ count: number }>('/api/notifications/unread-count');
      return count ?? 0;
    } catch (e: any) {
      if (!isForbidden(e)) console.error('[NotificationService] Failed to get unread count:', e?.message || e);
      return 0;
    }
  },

  async markAsRead(id: string): Promise<void> {
    await api.patch(`/api/notifications/${id.trim()}`, { is_read: true });
    apiClient.notify();
  },

  async markAllAsRead(): Promise<void> {
    try {
      await api.post('/api/notifications/read-all');
      apiClient.notify();
    } catch (err: any) {
      if (!isForbidden(err)) console.error('[NotificationService] Failed to mark all as read:', err?.message || err);
    }
  },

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
      // POST /api/notifications/bulk takes one payload addressed to many
      // userIds — group recipients that share identical content.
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
              reference_id: n.referenceId || null,
              reference_type: n.referenceType || null,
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

  async getAllNotifications(): Promise<AppNotification[]> {
    try {
      // Org-wide list (ADMIN/HR).
      const { data } = await api.get<{ data: any[] }>('/api/notifications?all=1&limit=200');
      return (data ?? []).map(mapNotification);
    } catch (e: any) {
      if (!isForbidden(e)) console.error('[NotificationService] Failed to fetch all notifications:', e?.message || e);
      return [];
    }
  },

  async deleteNotification(id: string): Promise<void> {
    await api.del(`/api/notifications/${id.trim()}`);
    apiClient.notify();
  },

  /**
   * Delete every notification in the organization.
   *
   * The admin console's confirmation dialog promises an org-wide deletion, and
   * the server implements exactly that behind DELETE /api/notifications?all=1
   * (ADMIN/HR). Without the query flag the same endpoint deletes only the
   * caller's own rows, which silently left every other user's notifications
   * intact.
   */
  async deleteAllNotifications(): Promise<number> {
    try {
      const res = await api.del<{ success: boolean; deleted: number }>('/api/notifications?all=1');
      const deleted = res?.deleted ?? 0;
      console.log(`[NotificationService] Deleted ${deleted} notifications`);
      apiClient.notify();
      return deleted;
    } catch (e: any) {
      if (!isForbidden(e)) console.error('[NotificationService] Failed to delete all notifications:', e?.message || e);
      throw new Error(isForbidden(e) ? 'You do not have permission to delete notifications.' : 'Failed to delete all notifications');
    }
  },

  async getUserPreferences(): Promise<UserNotificationPreferences> {
    try {
      const res = await api.get<{ value: UserNotificationPreferences | null }>(
        '/api/settings/user-prefs/notification',
      );
      return { ...DEFAULT_USER_NOTIFICATION_PREFS, ...(res?.value ?? {}) };
    } catch (e: any) {
      console.warn('[NotificationService] Failed to fetch preferences:', e?.message || e);
      return DEFAULT_USER_NOTIFICATION_PREFS;
    }
  },

  async setUserPreferences(prefs: UserNotificationPreferences): Promise<void> {
    await api.put('/api/settings/user-prefs/notification', prefs);
    apiClient.notify();
  },
};
