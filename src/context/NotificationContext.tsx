/**
 * NotificationProvider — owns the live notification state for a signed-in user.
 *
 * Mounted inside ToastProvider for authenticated users (App.tsx). Responsibilities:
 *  - recent list (bell) + unread count + per-type counts
 *  - user preferences + org context (quiet hours / enabled types)
 *  - the authenticated SSE stream and its polling fallback
 *  - optimistic mark read/unread, read-all, delete
 *  - live toast queue (with pause-on-hover, max 3, dedupe)
 *  - document title unread prefix
 *
 * Surfaces consume state through useNotificationContext(); the Notification
 * Center talks to the server through context.fetchPage() so cursor pagination
 * stays one concern.
 */

import React, {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, ReactNode,
} from 'react';
import { useAuth } from './AuthContext';
import { notificationService, mapNotification } from '../services/notification.service';
import { useNotificationStream, NotificationStreamStatus, SseEvent } from '../hooks/useNotificationStream';
import {
  AppNotification, NotificationCounts, NotificationPage, NotificationPreferencesResponse,
  OrgNotificationContext, UserNotificationPreferences,
} from '../types';
import { DEFAULT_NOTIFICATION_CONFIG, DEFAULT_USER_NOTIFICATION_PREFS } from '../constants';
import {
  normalizeOrgContext, normalizePreferences, shouldToast,
} from '../utils/notificationPreferences';
import { setDocumentTitleUnread } from '../utils/documentTitle';
import NotificationToasts from '../components/notifications/NotificationToasts';
import type { FetchNotificationsParams } from '../services/notification.service';

const RECENT_LIMIT = 20;
const RECENT_CAP = 60;
const TOAST_DURATION_MS = 6000;
const MAX_TOASTS = 3;
const POLL_INTERVAL_MS = 30_000;
const UNREAD_SETTLE_MS = 1500;

export interface NotificationToastItem {
  /** Notification id — toasts are deduped by it. */
  id: string;
  notification: AppNotification;
}

export interface MarkReadOptions {
  /** Hint for rows fetched outside the recent list (center paging). */
  wasUnread?: boolean;
}

/**
 * Monotonic live-event descriptor for list surfaces that page independently
 * (Notification Center). The provider owns the stream; pages subscribe to this
 * to prepend arrivals / drop removed rows without resetting their pagination.
 */
export interface NotificationLiveEvent {
  seq: number;
  kind: 'notification' | 'removed' | 'cleared';
  notificationId?: string;
  notification?: AppNotification;
}

export interface NotificationContextValue {
  notifications: AppNotification[];
  unreadCount: number;
  counts: NotificationCounts | null;
  preferences: UserNotificationPreferences;
  org: OrgNotificationContext;
  isLoading: boolean;
  error: string | null;
  streamStatus: NotificationStreamStatus;
  /** Last stream event, for paged surfaces to merge incrementally. */
  liveEvent: NotificationLiveEvent | null;
  toasts: NotificationToastItem[];
  refresh: () => Promise<void>;
  refreshCounts: () => Promise<void>;
  fetchPage: (params: FetchNotificationsParams) => Promise<NotificationPage>;
  syncUnreadCount: (count: number) => void;
  markRead: (id: string, isRead?: boolean, options?: MarkReadOptions) => Promise<boolean>;
  markAllRead: () => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  updatePreferences: (prefs: UserNotificationPreferences) => Promise<NotificationPreferencesResponse>;
  dismissToast: (id: string) => void;
  pauseToast: (id: string) => void;
  resumeToast: (id: string) => void;
}

const NotificationContext = createContext<NotificationContextValue | null>(null);

const defaultOrg = (): OrgNotificationContext => ({
  quietHours: DEFAULT_NOTIFICATION_CONFIG.quietHours,
  enabledTypes: [...DEFAULT_NOTIFICATION_CONFIG.enabledTypes],
});

const defaultPreferences = (): UserNotificationPreferences => ({ ...DEFAULT_USER_NOTIFICATION_PREFS });

interface NotificationProviderProps {
  children: ReactNode;
  /** App-level navigation (deep links from rows/toasts). */
  onNavigate: (path: string, params?: any) => void;
}

export const NotificationProvider: React.FC<NotificationProviderProps> = ({ children, onNavigate }) => {
  const { user } = useAuth();

  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCountState] = useState(0);
  const [counts, setCounts] = useState<NotificationCounts | null>(null);
  const [preferences, setPreferencesState] = useState<UserNotificationPreferences>(defaultPreferences);
  const [org, setOrg] = useState<OrgNotificationContext>(defaultOrg);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<NotificationStreamStatus>('idle');
  const [liveEvent, setLiveEvent] = useState<NotificationLiveEvent | null>(null);
  const [toasts, setToasts] = useState<NotificationToastItem[]>([]);

  // Refs mirror state so the stable stream callback and debounced timers can
  // read the latest values without re-subscribing.
  const notificationsRef = useRef(notifications);
  const unreadRef = useRef(unreadCount);
  const prefsRef = useRef(preferences);
  const orgRef = useRef(org);
  const toastsRef = useRef(toasts);
  notificationsRef.current = notifications;
  unreadRef.current = unreadCount;
  prefsRef.current = preferences;
  orgRef.current = org;
  toastsRef.current = toasts;

  const toastTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const pausedToastsRef = useRef(new Set<string>());
  const unreadSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshPromiseRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(true);
  const countsUnavailableRef = useRef(false);
  const liveSeqRef = useRef(0);
  const recentSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setUnreadCount = useCallback((next: number) => {
    setUnreadCountState(prev => {
      const value = Number.isFinite(next) ? Math.max(0, Math.floor(next)) : prev;
      unreadRef.current = value;
      return value;
    });
  }, []);

  const setPreferences = useCallback((next: UserNotificationPreferences) => {
    prefsRef.current = next;
    setPreferencesState(next);
  }, []);

  // ---- data loading -----------------------------------------------------------
  const setPreferencesPreferences = useCallback((response: NotificationPreferencesResponse) => {
    setPreferences(normalizePreferences(response.prefs));
    setOrg(normalizeOrgContext(response.org));
  }, [setPreferences]);

  const refreshCounts = useCallback(async () => {
    if (countsUnavailableRef.current) return;
    try {
      const next = await notificationService.getCounts();
      if (mountedRef.current) setCounts(next);
    } catch {
      // Counts are a progressive enhancement (chips); ignore failures.
    }
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    if (!user) return;
    if (refreshPromiseRef.current) return refreshPromiseRef.current;
    const run = (async () => {
      try {
        const [page, prefsResponse] = await Promise.all([
          notificationService.fetchNotifications({ limit: RECENT_LIMIT }),
          notificationService.getPreferences(),
        ]);
        if (!mountedRef.current) return;
        setNotifications(page.data);
        setUnreadCount(page.unreadCount);
        setPreferencesPreferences(prefsResponse);
        setError(null);
      } catch (e: any) {
        if (!mountedRef.current) return;
        if (e?.status !== 403) {
          setError(e?.message || 'Could not load notifications.');
        }
      } finally {
        if (mountedRef.current) setIsLoading(false);
        refreshPromiseRef.current = null;
      }
    })();
    refreshPromiseRef.current = run;
    void refreshCounts();
    return run;
  }, [user, refreshCounts, setUnreadCount, setPreferences, setPreferencesPreferences]);

  const refreshUnread = useCallback(async () => {
    try {
      const result = await notificationService.getUnreadCount();
      if (mountedRef.current) setUnreadCount(result.count);
    } catch {
      /* transient — the stream will correct the badge */
    }
  }, [setUnreadCount]);

  const emitLiveEvent = useCallback((event: Omit<NotificationLiveEvent, 'seq'>) => {
    liveSeqRef.current += 1;
    setLiveEvent({ ...event, seq: liveSeqRef.current });
  }, []);

  /** Refresh just the recent page so cross-tab read/removed changes reach paged surfaces. */
  const syncRecent = useCallback(async () => {
    try {
      const page = await notificationService.fetchNotifications({ limit: RECENT_LIMIT });
      if (!mountedRef.current) return;
      setNotifications(prev => {
        // Keep any live rows that are newer than the fetched page.
        const fetched = page.data;
        const ids = new Set(fetched.map(item => item.id));
        const extra = prev.filter(item => !ids.has(item.id)).slice(0, 5);
        return [...extra, ...fetched].slice(0, RECENT_CAP);
      });
    } catch {
      /* transient */
    }
  }, []);

  const scheduleRecentSync = useCallback(() => {
    if (recentSyncTimerRef.current) clearTimeout(recentSyncTimerRef.current);
    recentSyncTimerRef.current = setTimeout(() => {
      recentSyncTimerRef.current = null;
      void syncRecent();
    }, 800);
  }, [syncRecent]);

  /** Coalesce "something changed" unread corrections into one request. */
  const scheduleUnreadSettle = useCallback(() => {
    if (unreadSettleTimerRef.current) clearTimeout(unreadSettleTimerRef.current);
    unreadSettleTimerRef.current = setTimeout(() => {
      unreadSettleTimerRef.current = null;
      void refreshUnread();
      void refreshCounts();
    }, UNREAD_SETTLE_MS);
  }, [refreshUnread, refreshCounts]);

  useEffect(() => {
    if (!user) return;
    setIsLoading(true);
    void refresh();
  }, [user?.id, refresh]);

  // ---- toasts --------------------------------------------------------------------
  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    pausedToastsRef.current.delete(id);
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const scheduleToastTimer = useCallback((id: string) => {
    const existing = toastTimersRef.current.get(id);
    if (existing) clearTimeout(existing);
    toastTimersRef.current.set(id, setTimeout(() => {
      toastTimersRef.current.delete(id);
      pausedToastsRef.current.delete(id);
      setToasts(prev => prev.filter(t => t.id !== id));
    }, TOAST_DURATION_MS));
  }, []);

  const pushToast = useCallback((notification: AppNotification) => {
    if (!mountedRef.current) return;
    if (toastsRef.current.some(t => t.id === notification.id)) return;
    setToasts(prev => {
      if (prev.some(t => t.id === notification.id)) return prev;
      return [...prev, { id: notification.id, notification }].slice(-MAX_TOASTS);
    });
    scheduleToastTimer(notification.id);
  }, [scheduleToastTimer]);

  // Self-healing timers: any toast that appears without a timer gets one, and
  // timers for vanished toasts are cleared (dismiss/unmount paths).
  useEffect(() => {
    const ids = new Set(toasts.map(t => t.id));
    for (const [id, timer] of toastTimersRef.current) {
      if (!ids.has(id)) {
        clearTimeout(timer);
        toastTimersRef.current.delete(id);
      }
    }
    for (const toast of toasts) {
      if (!toastTimersRef.current.has(toast.id) && !pausedToastsRef.current.has(toast.id)) {
        scheduleToastTimer(toast.id);
      }
    }
  }, [toasts, scheduleToastTimer]);

  const pauseToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    pausedToastsRef.current.add(id);
  }, []);

  const resumeToast = useCallback((id: string) => {
    if (!pausedToastsRef.current.has(id)) return;
    pausedToastsRef.current.delete(id);
    if (toastsRef.current.some(t => t.id === id)) scheduleToastTimer(id);
  }, [scheduleToastTimer]);

  useEffect(() => () => {
    toastTimersRef.current.forEach(timer => clearTimeout(timer));
    toastTimersRef.current.clear();
    if (unreadSettleTimerRef.current) clearTimeout(unreadSettleTimerRef.current);
    if (recentSyncTimerRef.current) clearTimeout(recentSyncTimerRef.current);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // ---- stream ---------------------------------------------------------------------
  const handleStreamEvent = useCallback((event: SseEvent) => {
    let payload: any;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!payload || typeof payload !== 'object') return;

    switch (event.event) {
      case 'ready': {
        if (typeof payload.unreadCount === 'number') setUnreadCount(payload.unreadCount);
        break;
      }
      case 'notification': {
        if (payload.muted === true) return;
        const raw = payload.notification ?? payload;
        const notification = mapNotification(raw);
        if (!notification.id) return;
        // Dedupe: the same event can arrive after a reconnect refresh.
        const known = notificationsRef.current.some(n => n.id === notification.id);
        if (!known) {
          setNotifications(prev => {
            if (prev.some(n => n.id === notification.id)) return prev;
            return [notification, ...prev].slice(0, RECENT_CAP);
          });
          if (!notification.isRead) {
            setUnreadCount(unreadRef.current + 1);
            scheduleUnreadSettle();
          }
          const hidden = typeof document !== 'undefined' && document.hidden;
          if (shouldToast(notification, prefsRef.current, orgRef.current, {
            hidden,
            silent: typeof payload.silent === 'boolean' ? payload.silent : undefined,
          })) {
            pushToast(notification);
          }
          emitLiveEvent({ kind: 'notification', notification, notificationId: notification.id });
        }
        break;
      }
      case 'unread': {
        if (typeof payload.unreadCount === 'number') setUnreadCount(payload.unreadCount);
        // Another tab/session may have changed read state; re-sync the recent
        // page so paged lists can merge the new isRead values.
        scheduleRecentSync();
        break;
      }
      case 'removed': {
        const id = payload.id;
        if (typeof id === 'string') {
          setNotifications(prev => prev.filter(n => n.id !== id));
          dismissToast(id);
          scheduleUnreadSettle();
          emitLiveEvent({ kind: 'removed', notificationId: id });
        }
        break;
      }
      case 'cleared': {
        // Bulk delete on the server (scope=mine or scope=organization).
        setNotifications([]);
        setToasts([]);
        setUnreadCount(0);
        setCounts(prev => (prev ? { ...prev, total: 0, unread: 0, byType: {}, unreadByType: {} } : prev));
        emitLiveEvent({ kind: 'cleared' });
        break;
      }
      case 'prefs': {
        if (payload.prefs) {
          setPreferences(normalizePreferences(payload.prefs));
          // Another tab/device changed muting: the visible list and counts are
          // server-filtered by muted types, so re-sync them here.
          void refresh();
        }
        break;
      }
      default:
        break;
    }
  }, [
    dismissToast, emitLiveEvent, pushToast, refresh, scheduleRecentSync,
    scheduleUnreadSettle, setPreferences, setUnreadCount,
  ]);

  useNotificationStream({
    enabled: !!user,
    onEvent: handleStreamEvent,
    onOpen: () => { setStreamStatus('open'); },
    onReconnect: () => {
      setStreamStatus('open');
      void refresh();
    },
    onStatusChange: setStreamStatus,
  });

  // Polling fallback while the server-side stream is unavailable/undeployed.
  useEffect(() => {
    if (streamStatus !== 'unsupported') return;
    const timer = setInterval(() => { void refresh(); }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [streamStatus, refresh]);

  // Refresh when the tab becomes visible again (badge/list may be stale).
  useEffect(() => {
    if (!user) return;
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [user, refresh]);

  // ---- document title --------------------------------------------------------------
  useEffect(() => {
    setDocumentTitleUnread(unreadCount);
  }, [unreadCount]);

  useEffect(() => () => {
    setDocumentTitleUnread(0);
  }, []);

  // ---- mutations ------------------------------------------------------------------
  const markRead = useCallback(async (
    id: string,
    isRead = true,
    options: MarkReadOptions = {},
  ): Promise<boolean> => {
    const snapshot = notificationsRef.current;
    const prevUnread = unreadRef.current;
    const target = snapshot.find(n => n.id === id);
    const wasUnread = options.wasUnread ?? (target ? !target.isRead : undefined);
    if (target && target.isRead === isRead) return true;

    setNotifications(prev => prev.map(n => (
      n.id === id
        ? { ...n, isRead, readAt: isRead ? new Date().toISOString() : null }
        : n
    )));
    if (wasUnread === true && isRead) setUnreadCount(Math.max(0, prevUnread - 1));
    if (wasUnread === false && !isRead) setUnreadCount(prevUnread + 1);

    try {
      const result = await notificationService.markRead(id, isRead);
      if (!mountedRef.current) return true;
      if (typeof result.unreadCount === 'number') setUnreadCount(result.unreadCount);
      else scheduleUnreadSettle();
      if (result.notification) {
        setNotifications(prev => prev.map(n => n.id === id ? result.notification! : n));
      }
      void refreshCounts();
      return true;
    } catch {
      if (mountedRef.current) {
        // Restore only this notification: replacing the whole array discarded
        // any live arrivals that landed while the PATCH was in flight.
        if (target) {
          setNotifications(prev => prev.map(n => (n.id === id ? target : n)));
        }
        setUnreadCount(prevUnread);
      }
      return false;
    }
  }, [refreshCounts, scheduleUnreadSettle, setUnreadCount]);

  const markAllRead = useCallback(async (): Promise<boolean> => {
    if (unreadRef.current === 0) return true;
    const snapshot = notificationsRef.current;
    const prevUnread = unreadRef.current;
    const nowIso = new Date().toISOString();
    setNotifications(prev => prev.map(n => n.isRead ? n : { ...n, isRead: true, readAt: nowIso }));
    setUnreadCount(0);
    try {
      const result = await notificationService.markAllRead();
      if (mountedRef.current) {
        setUnreadCount(typeof result.unreadCount === 'number' ? result.unreadCount : 0);
        void refreshCounts();
      }
      return true;
    } catch {
      if (mountedRef.current) {
        setNotifications(snapshot);
        setUnreadCount(prevUnread);
      }
      return false;
    }
  }, [refreshCounts, setUnreadCount]);

  const remove = useCallback(async (id: string): Promise<boolean> => {
    const snapshot = notificationsRef.current;
    const prevUnread = unreadRef.current;
    const target = snapshot.find(n => n.id === id);
    setNotifications(prev => prev.filter(n => n.id !== id));
    dismissToast(id);
    if (target && !target.isRead) setUnreadCount(Math.max(0, prevUnread - 1));
    try {
      await notificationService.deleteNotification(id);
      scheduleUnreadSettle();
      void refreshCounts();
      return true;
    } catch {
      if (mountedRef.current) {
        // Re-insert only the notification that failed to delete so concurrent
        // live arrivals are preserved.
        if (target) {
          setNotifications(prev => (prev.some(n => n.id === id) ? prev : [target, ...prev]));
        }
        setUnreadCount(prevUnread);
      }
      return false;
    }
  }, [dismissToast, refreshCounts, scheduleUnreadSettle, setUnreadCount]);

  const updatePreferences = useCallback(async (
    next: UserNotificationPreferences,
  ): Promise<NotificationPreferencesResponse> => {
    const previous = prefsRef.current;
    const optimistic = normalizePreferences(next);
    setPreferences(optimistic);
    try {
      const response = await notificationService.savePreferences(optimistic);
      if (!mountedRef.current) return response;
      setPreferencesPreferences(response);
      // Muting changes what the server returns in list/counts: refresh quietly.
      void refresh();
      return response;
    } catch (e) {
      if (mountedRef.current) setPreferences(previous);
      throw e;
    }
  }, [refresh, setPreferences]);

  const fetchPage = useCallback(
    (params: FetchNotificationsParams) => notificationService.fetchNotifications(params),
    [],
  );

  const syncUnreadCount = useCallback((count: number) => {
    if (Number.isFinite(count)) setUnreadCount(count);
  }, [setUnreadCount]);

  const handleToastView = useCallback((toast: NotificationToastItem) => {
    dismissToast(toast.id);
    const notification = toast.notification;
    void markRead(notification.id, true, { wasUnread: !notification.isRead });
    if (notification.actionUrl) {
      onNavigate(notification.actionUrl);
    } else {
      onNavigate('notifications');
    }
  }, [dismissToast, markRead, onNavigate]);

  const value = useMemo<NotificationContextValue>(() => ({
    notifications,
    unreadCount,
    counts,
    preferences,
    org,
    isLoading,
    error,
    streamStatus,
    liveEvent,
    toasts,
    refresh,
    refreshCounts,
    fetchPage,
    syncUnreadCount,
    markRead,
    markAllRead,
    remove,
    updatePreferences,
    dismissToast,
    pauseToast,
    resumeToast,
  }), [
    notifications, unreadCount, counts, preferences, org, isLoading, error, streamStatus,
    liveEvent, toasts, refresh, refreshCounts, fetchPage, syncUnreadCount, markRead, markAllRead, remove,
    updatePreferences, dismissToast, pauseToast, resumeToast,
  ]);

  return (
    <NotificationContext.Provider value={value}>
      {children}
      <NotificationToasts
        toasts={toasts}
        onView={handleToastView}
        onDismiss={dismissToast}
        onPause={pauseToast}
        onResume={resumeToast}
      />
    </NotificationContext.Provider>
  );
};

export const useNotificationContext = (): NotificationContextValue => {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error('useNotificationContext must be used within NotificationProvider');
  }
  return context;
};

/** For surfaces that can render outside the provider (tests, public shells). */
export const useNotificationContextOptional = (): NotificationContextValue | null =>
  useContext(NotificationContext);

export default NotificationContext;
