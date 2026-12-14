/**
 * Admin notification console (#/admin-notifications, ADMIN/HR only).
 *
 * Organisation-wide log with recipient identity and read state, stats cards,
 * server-side search/type/unread filters with cursor pagination, single delete,
 * clear-all (scope=all) and the send dialog (all / role / specific).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell, Send, Trash2, Search, Loader2, RefreshCw, AlertCircle, Users, Inbox,
  ChevronDown, CheckCheck, BarChart3, X,
} from 'lucide-react';
import { appConfirm } from '../utils/appConfirm';
import { hrService } from '../services/hrService';
import { apiClient } from '../services/api.client';
import { notificationService } from '../services/notification.service';
import { AppNotification, NotificationStats, NotificationType } from '../types';
import AdminNotificationFormModal from '../components/notifications/AdminNotificationFormModal';
import NotificationRow from '../components/notifications/NotificationRow';
import { NOTIFICATION_TYPES } from '../utils/notificationPreferences';
import { TYPE_LABELS } from '../components/notifications/notificationMeta';
import { useNotificationContext } from '../context/NotificationContext';
import { useToast } from '../context/ToastContext';

interface Employee {
  id: string;
  name: string;
  department: string;
  role?: string;
}

interface Props {
  user: any;
}

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 300;

const weekdayLabel = (isoDate: string): string => {
  const date = new Date(isoDate + 'T00:00:00');
  if (Number.isNaN(date.getTime())) return isoDate.slice(5);
  return date.toLocaleDateString(undefined, { weekday: 'short' });
};

const StatCard: React.FC<{
  label: string;
  value: number;
  icon: React.ReactNode;
  tone?: string;
}> = ({ label, value, icon, tone = 'bg-primary/10 text-primary' }) => (
  <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
    <div className={'self-start p-2 sm:p-2.5 rounded-xl shrink-0 ' + tone}>{icon}</div>
    <div className="min-w-0">
      <p className="text-[9px] sm:text-[10px] font-bold uppercase tracking-wide sm:tracking-wider text-slate-400">{label}</p>
      <p className="text-xl font-bold text-slate-900 leading-tight">{value}</p>
    </div>
  </div>
);

const AdminNotifications: React.FC<Props> = (_props) => {
  const { showToast } = useToast();
  const { markRead, remove } = useNotificationContext();

  const [stats, setStats] = useState<NotificationStats | null>(null);
  const [items, setItems] = useState<AppNotification[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());

  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<NotificationType | 'ALL'>('ALL');
  const [unreadOnly, setUnreadOnly] = useState(false);

  const [showSendModal, setShowSendModal] = useState(false);
  const [isDeletingAll, setIsDeletingAll] = useState(false);
  const [liveMessage, setLiveMessage] = useState('');
  const requestIdRef = useRef(0);
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const mapEmployees = (list: any[]): Employee[] =>
    (list || []).map((employee: any) => ({
      id: employee.id,
      name: employee.name || 'Unnamed',
      department: employee.department || '',
      role: employee.role,
    }));

  const loadStats = useCallback(async () => {
    try {
      const next = await notificationService.getStats();
      setStats(next);
    } catch {
      setStats(null);
    }
  }, []);

  const load = useCallback(async (append: boolean) => {
    const requestId = ++requestIdRef.current;
    if (append) setIsLoadingMore(true);
    else setIsLoading(true);
    setError(null);
    try {
      const page = await notificationService.fetchNotifications({
        all: true,
        limit: PAGE_SIZE,
        cursor: append ? nextCursor : null,
        type: typeFilter,
        unread: unreadOnly,
        q: query,
      });
      if (requestId !== requestIdRef.current) return;
      setItems(prev => {
        if (!append) return page.data;
        const seen = new Set(prev.map(n => n.id));
        return [...prev, ...page.data.filter(n => !seen.has(n.id))];
      });
      setTotal(page.total);
      setHasMore(page.page.hasMore);
      setNextCursor(page.page.nextCursor);
      setLiveMessage(append ? 'Loaded more notifications.' : 'Notification log updated.');
    } catch (e: any) {
      if (requestId !== requestIdRef.current) return;
      setError(e?.message || 'Could not load the notification log.');
    } finally {
      if (requestId === requestIdRef.current) {
        setIsLoading(false);
        setIsLoadingMore(false);
      }
    }
  }, [nextCursor, query, typeFilter, unreadOnly]);

  // Debounced search.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(searchInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Reload on filter change.
  useEffect(() => {
    void load(false);
    // load identity changes with the filters; the effect intentionally keys on
    // the primitive filter values only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeFilter, unreadOnly, query]);

  const scheduleReload = useCallback(() => {
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(() => {
      reloadTimerRef.current = null;
      void load(false);
      void loadStats();
    }, 400);
  }, [load, loadStats]);

  useEffect(() => {
    let mounted = true;
    const init = async () => {
      const [employeeResult] = await Promise.allSettled([
        hrService.getEmployees(),
        load(false),
        loadStats(),
      ]);
      if (!mounted) return;
      if (employeeResult.status === 'fulfilled') {
        setEmployees(mapEmployees(employeeResult.value as any));
      } else {
        console.error('[AdminNotifications] Could not load employees for the send dialog.');
      }
    };
    void init();
    const unsubscribe = apiClient.subscribe(scheduleReload);
    return () => {
      mounted = false;
      unsubscribe();
      if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const markBusy = (id: string, busy: boolean) => {
    setBusyIds(prev => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleToggleRead = async (notification: AppNotification) => {
    const nextRead = !notification.isRead;
    markBusy(notification.id, true);
    setItems(prev => prev.map(n => n.id === notification.id
      ? { ...n, isRead: nextRead, readAt: nextRead ? new Date().toISOString() : null }
      : n));
    const ok = await markRead(notification.id, nextRead, { wasUnread: !notification.isRead });
    markBusy(notification.id, false);
    if (!ok) {
      setItems(prev => prev.map(n => n.id === notification.id ? notification : n));
      setActionError('Could not update that notification.');
      return;
    }
    void loadStats();
  };

  const handleDelete = async (notification: AppNotification) => {
    const confirmed = await appConfirm({
      title: 'Delete notification',
      message: 'Delete "' + notification.title + '"?\n\nThis removes it for ' + (notification.recipientName || 'its recipient') + ' and cannot be undone.',
      confirmText: 'Delete',
      danger: true,
    });
    if (!confirmed) return;
    markBusy(notification.id, true);
    setItems(prev => prev.filter(n => n.id !== notification.id));
    setTotal(prev => Math.max(0, prev - 1));
    const ok = await remove(notification.id);
    markBusy(notification.id, false);
    if (!ok) {
      setItems(prev => [notification, ...prev].sort((a, b) => (b.created || '').localeCompare(a.created || '')));
      setTotal(prev => prev + 1);
      setActionError('Could not delete that notification.');
      return;
    }
    showToast('Notification deleted.', 'success');
    void loadStats();
  };

  const handleDeleteAll = async () => {
    const confirmed = await appConfirm({
      title: 'Clear all notifications',
      message:
        'Delete ALL notifications for the entire organization — read and unread.\n\n'
        + 'Every user\'s inbox will be cleared. This cannot be undone.',
      confirmText: 'Delete all',
      danger: true,
    });
    if (!confirmed) return;
    setIsDeletingAll(true);
    setActionError(null);
    try {
      const deleted = await notificationService.deleteAllNotifications();
      setItems([]);
      setTotal(0);
      setHasMore(false);
      setNextCursor(null);
      setStats(prev => prev ? { ...prev, total: 0, unread: 0, today: 0, recipients: 0, byType: {}, last7d: prev.last7d } : prev);
      showToast('Deleted ' + deleted + ' notification' + (deleted === 1 ? '' : 's') + '.', 'success');
      setLiveMessage(deleted + ' notifications deleted.');
    } catch (e: any) {
      setActionError(e?.message || 'Failed to delete notifications.');
      showToast('Failed to delete notifications.', 'error');
    } finally {
      setIsDeletingAll(false);
    }
  };

  const handleSent = async (delivered: number) => {
    setShowSendModal(false);
    showToast('Notification sent to ' + delivered + ' recipient' + (delivered === 1 ? '' : 's') + '.', 'success');
    setLiveMessage('Notification sent to ' + delivered + ' recipients.');
    await Promise.allSettled([load(false), loadStats()]);
  };

  const retryLoad = () => {
    void load(false);
    void loadStats();
  };

  const chartMax = useMemo(
    () => Math.max(1, ...(stats?.last7d ?? []).map(day => day.count)),
    [stats],
  );
  return (
    <div className="space-y-5">
      <span className="sr-only" aria-live="polite" aria-atomic="true">{liveMessage}</span>

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2.5 sm:p-3 bg-primary/10 rounded-2xl shrink-0">
            <Bell size={24} className="text-primary" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 leading-tight break-words">Manage Notifications</h1>
            <p className="text-xs text-slate-400 font-medium leading-snug">
              Organisation-wide delivery log, stats and manual sends
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={retryLoad}
            className="inline-flex items-center justify-center p-2.5 text-slate-500 bg-white border border-slate-100 rounded-xl hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            aria-label="Refresh notification log"
            title="Refresh"
          >
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={handleDeleteAll}
            disabled={isDeletingAll || (total === 0 && items.length === 0)}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-rose-700 bg-rose-50 rounded-xl hover:bg-rose-100 transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
          >
            {isDeletingAll
              ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              : <Trash2 size={16} aria-hidden="true" />}
            Clear all
          </button>
          <button
            type="button"
            onClick={() => setShowSendModal(true)}
            className="inline-flex w-full sm:w-auto items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-primary rounded-xl hover:bg-primary-hover transition-colors shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            <Send size={16} aria-hidden="true" />
            Send notification
          </button>
        </div>
      </div>

      {/* Stats */}
      <section aria-label="Notification statistics" className="space-y-3">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <StatCard label="Total" value={stats?.total ?? total} icon={<Inbox size={18} aria-hidden="true" />} />
          <StatCard
            label="Unread"
            value={stats?.unread ?? 0}
            icon={<Bell size={18} aria-hidden="true" />}
            tone="bg-amber-50 text-amber-600"
          />
          <StatCard
            label="Today"
            value={stats?.today ?? 0}
            icon={<BarChart3 size={18} aria-hidden="true" />}
            tone="bg-emerald-50 text-emerald-600"
          />
          <StatCard
            label="Recipients"
            value={stats?.recipients ?? 0}
            icon={<Users size={18} aria-hidden="true" />}
            tone="bg-violet-50 text-violet-600"
          />
        </div>

        {stats && stats.last7d.length > 0 && (
          <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-bold text-slate-800">Last 7 days</h2>
              <p className="text-[10px] font-medium text-slate-400">notifications created per day</p>
            </div>
            <div
              className="flex items-end justify-between gap-2 h-24"
              role="img"
              aria-label={'Notifications per day: ' + stats.last7d.map(day => weekdayLabel(day.date) + ' ' + day.count).join(', ')}
            >
              {stats.last7d.map(day => (
                <div key={day.date} className="flex-1 flex flex-col items-center justify-end h-full gap-1.5" title={day.date + ': ' + day.count}>
                  <span className="text-[10px] font-bold text-slate-500">{day.count}</span>
                  <div
                    className="w-full max-w-8 bg-primary/80 rounded-t-md"
                    style={{ height: Math.max(4, Math.round((day.count / chartMax) * 64)) + 'px' }}
                    aria-hidden="true"
                  />
                  <span className="text-[9px] font-semibold uppercase tracking-wide text-slate-400">
                    {weekdayLabel(day.date)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Filters */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1 min-w-0">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input
              type="search"
              value={searchInput}
              onChange={event => setSearchInput(event.target.value)}
              aria-label="Search notifications"
              placeholder="Search title or message…"
              className="w-full pl-9 pr-8 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
          <select
            aria-label="Filter by notification type"
            value={typeFilter}
            onChange={event => setTypeFilter(event.target.value as NotificationType | 'ALL')}
            className="w-full sm:w-auto text-xs border border-slate-200 rounded-xl px-3 py-2.5 bg-white focus:outline-none focus:ring-2 focus:ring-primary/20"
          >
            <option value="ALL">All types</option>
            {NOTIFICATION_TYPES.map(type => (
              <option key={type} value={type}>{TYPE_LABELS[type]}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setUnreadOnly(prev => !prev)}
            aria-pressed={unreadOnly}
            className={
              'inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-semibold border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ' +
              (unreadOnly
                ? 'bg-amber-50 border-amber-200 text-amber-700'
                : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50')
            }
          >
            <CheckCheck size={14} aria-hidden="true" />
            Unread only
          </button>
        </div>
        <p className="text-[11px] text-slate-400 font-medium">
          {total} matching {total === 1 ? 'notification' : 'notifications'}
          {query ? ' for "' + query + '"' : ''}
        </p>
      </div>

      {actionError && (
        <div role="alert" className="p-3 bg-rose-50 text-rose-700 text-xs font-semibold rounded-2xl flex items-center gap-2">
          <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
          {actionError}
        </div>
      )}

      {/* Log */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
          <h2 className="text-sm font-bold text-slate-800">Delivery log</h2>
          <p className="text-[10px] font-medium text-slate-400">recipient · read state · time</p>
        </div>
        <div className="p-3 sm:p-4">
          {isLoading && items.length === 0 ? (
            <div className="flex items-center justify-center py-14" role="status" aria-label="Loading notification log">
              <Loader2 size={24} className="animate-spin text-slate-400" aria-hidden="true" />
            </div>
          ) : error && items.length === 0 ? (
            <div className="text-center py-12 space-y-3">
              <AlertCircle size={30} className="mx-auto text-rose-400" aria-hidden="true" />
              <p className="text-sm font-semibold text-slate-700">Could not load the notification log</p>
              <p className="text-xs text-slate-400">{error}</p>
              <button
                type="button"
                onClick={retryLoad}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-primary text-white rounded-xl text-xs font-semibold hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <RefreshCw size={13} aria-hidden="true" /> Retry
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="text-center py-12">
              <Inbox size={32} className="mx-auto text-slate-200 mb-2" aria-hidden="true" />
              <p className="text-sm font-semibold text-slate-600">No notifications found</p>
              <p className="text-xs text-slate-400 mt-0.5">
                {query || typeFilter !== 'ALL' || unreadOnly
                  ? 'Try clearing the filters.'
                  : 'Send one with the button above.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <ul role="list" className="space-y-2">
                {items.map(notification => (
                  <NotificationRow
                    key={notification.id}
                    notification={notification}
                    showRecipient
                    onActivate={handleToggleRead}
                    onToggleRead={handleToggleRead}
                    onDelete={handleDelete}
                    busy={busyIds.has(notification.id)}
                  />
                ))}
              </ul>
              <div className="flex flex-col items-center gap-2 pt-1">
                {hasMore ? (
                  <button
                    type="button"
                    onClick={() => void load(true)}
                    disabled={isLoadingMore}
                    className="inline-flex items-center gap-2 px-5 py-2.5 bg-white border border-slate-200 rounded-xl text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {isLoadingMore
                      ? <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                      : <ChevronDown size={15} aria-hidden="true" />}
                    {isLoadingMore ? 'Loading…' : 'Load more'}
                  </button>
                ) : (
                  <p className="text-[11px] text-slate-400">End of log.</p>
                )}
                {error && items.length > 0 && (
                  <div role="alert" className="flex items-center gap-2 text-[11px] text-rose-600 font-semibold">
                    <AlertCircle size={13} aria-hidden="true" /> {error}
                    <button type="button" onClick={retryLoad} className="underline hover:no-underline">Retry</button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {showSendModal && (
        <AdminNotificationFormModal
          employees={employees}
          onClose={() => setShowSendModal(false)}
          onSent={handleSent}
        />
      )}
    </div>
  );
};

export default AdminNotifications;
