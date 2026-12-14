/**
 * Notification Center (#/notifications) — the full inbox for every role.
 *
 * Server-driven: cursor pagination, type/unread/search filters and counts all
 * come from the API (the provider owns mutations + unread badge consistency).
 * Optimistic row actions with rollback, bulk selection, day grouping, skeletons
 * and honest error/retry states.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell, CheckCheck, CheckSquare, ChevronDown, Loader2, RefreshCw, Search, Settings,
  Trash2, X, AlertCircle, Inbox, Square,
} from 'lucide-react';
import { AppNotification, NotificationType } from '../types';
import { useNotificationContext } from '../context/NotificationContext';
import { appConfirm } from '../utils/appConfirm';
import { groupByDay } from '../utils/notificationTime';
import { NOTIFICATION_TYPES } from '../utils/notificationPreferences';
import NotificationRow from '../components/notifications/NotificationRow';
import NotificationPreferencesModal from '../components/notifications/NotificationPreferencesModal';
import { TYPE_LABELS, TYPE_ICONS } from '../components/notifications/notificationMeta';

interface Props {
  onNavigate: (path: string) => void;
}

type Tab = 'all' | 'unread';

const PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 300;

/** Epoch ms for a wire timestamp; 0 when missing/unparseable. */
const createdAtMs = (value: string | null | undefined): number => {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
};

export const Notifications: React.FC<Props> = ({ onNavigate }) => {
  const {
    counts, fetchPage, syncUnreadCount, markRead, markAllRead, remove, refreshCounts,
    notifications: contextNotifications, liveEvent,
  } = useNotificationContext();

  const [tab, setTab] = useState<Tab>('all');
  const [typeFilter, setTypeFilter] = useState<NotificationType | 'ALL'>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<AppNotification[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isMarkingAll, setIsMarkingAll] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showPrefs, setShowPrefs] = useState(false);
  const [liveMessage, setLiveMessage] = useState('');
  const requestIdRef = useRef(0);
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ all: null, unread: null });
  const itemsRef = useRef<AppNotification[]>([]);
  itemsRef.current = items;

  const refreshCountsSafe = useCallback(() => {
    void refreshCounts().catch(() => {});
  }, [refreshCounts]);

  const load = useCallback(async (append: boolean) => {
    const requestId = ++requestIdRef.current;
    if (append) setIsLoadingMore(true);
    else setIsLoading(true);
    setError(null);
    try {
      const page = await fetchPage({
        limit: PAGE_SIZE,
        cursor: append ? nextCursor : null,
        type: typeFilter,
        unread: tab === 'unread',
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
      syncUnreadCount(page.unreadCount);
      setLiveMessage(append ? 'Loaded more notifications.' : 'Notifications updated.');
    } catch (e: any) {
      if (requestId !== requestIdRef.current) return;
      if (e?.status === 403) setError('You do not have access to notifications.');
      else setError(e?.message || 'Could not load notifications.');
    } finally {
      if (requestId === requestIdRef.current) {
        setIsLoading(false);
        setIsLoadingMore(false);
      }
    }
  }, [fetchPage, nextCursor, query, syncUnreadCount, tab, typeFilter]);

  // Debounce the search box before hitting the server.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(searchInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Reload from page 1 whenever a filter changes.
  useEffect(() => {
    void load(false);
    // load identity changes with filters; re-running on its own would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, typeFilter, query]);

  useEffect(() => {
    refreshCountsSafe();
  }, [refreshCountsSafe]);

  const matchesActiveFilters = useCallback((notification: AppNotification): boolean => {
    if (tab === 'unread' && notification.isRead) return false;
    if (typeFilter !== 'ALL' && notification.type !== typeFilter) return false;
    if (query) {
      const haystack = (notification.title + ' ' + (notification.message ?? '')).toLowerCase();
      if (!haystack.includes(query.toLowerCase())) return false;
    }
    return true;
  }, [tab, typeFilter, query]);

  // Live stream arrivals: prepend matching rows without resetting pagination.
  useEffect(() => {
    if (!liveEvent) return;
    if (liveEvent.kind === 'notification' && liveEvent.notification) {
      const notification = liveEvent.notification;
      if (!matchesActiveFilters(notification)) return;
      const exists = itemsRef.current.some(item => item.id === notification.id);
      if (exists) {
        // An event for a row we already hold is always applied in place.
        setItems(prev => prev.map(item => (item.id === notification.id
          ? { ...item, ...notification }
          : item)));
        return;
      }
      // A lagging SSE event must not jump above rows that are newer than it:
      // created-desc ordering is the server's contract, and older rows are
      // still reachable through normal cursor pagination. Empty list = allow.
      const newest = itemsRef.current[0];
      if (newest && createdAtMs(notification.created) < createdAtMs(newest.created)) {
        return;
      }
      setItems(prev => [notification, ...prev]);
      setTotal(prev => prev + 1);
      setLiveMessage('New notification arrived.');
      return;
    }
    if (liveEvent.kind === 'removed' && liveEvent.notificationId) {
      const id = liveEvent.notificationId;
      if (itemsRef.current.some(item => item.id === id)) {
        setItems(prev => prev.filter(item => item.id !== id));
        setTotal(prev => Math.max(0, prev - 1));
      }
      return;
    }
    if (liveEvent.kind === 'cleared') {
      setItems([]);
      setTotal(0);
      setHasMore(false);
      setNextCursor(null);
      setLiveMessage('All notifications were cleared.');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveEvent]);

  // Cross-tab read/unread/removal propagation: the provider re-syncs its recent
  // list; mirror changed read state on rows this page already holds.
  useEffect(() => {
    if (contextNotifications.length === 0) return;
    const byId = new Map(contextNotifications.map(item => [item.id, item]));
    setItems(prev => {
      let changed = false;
      const next = prev.map(row => {
        const update = byId.get(row.id);
        if (!update) return row;
        if (update.isRead === row.isRead && (update.readAt ?? null) === (row.readAt ?? null)) return row;
        changed = true;
        return { ...row, isRead: update.isRead, readAt: update.readAt ?? null };
      });
      return changed ? next : prev;
    });
  }, [contextNotifications]);

  const markBusy = (ids: string[], busy: boolean) => {
    setBusyIds(prev => {
      const next = new Set(prev);
      for (const id of ids) {
        if (busy) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const updateLocalRow = (id: string, patch: Partial<AppNotification>) => {
    setItems(prev => prev.map(n => (n.id === id ? { ...n, ...patch } : n)));
  };

  const handleToggleRead = async (notification: AppNotification) => {
    const nextRead = !notification.isRead;
    markBusy([notification.id], true);
    setActionError(null);
    updateLocalRow(notification.id, {
      isRead: nextRead,
      readAt: nextRead ? new Date().toISOString() : null,
    });
    const ok = await markRead(notification.id, nextRead, { wasUnread: !notification.isRead });
    markBusy([notification.id], false);
    if (!ok) {
      updateLocalRow(notification.id, {
        isRead: notification.isRead,
        readAt: notification.readAt ?? null,
      });
      setActionError('Could not update that notification. Please try again.');
      return;
    }
    void refreshCountsSafe();
    setLiveMessage(nextRead ? 'Notification marked as read.' : 'Notification marked as unread.');
  };

  const handleActivate = async (notification: AppNotification) => {
    if (!notification.isRead) {
      updateLocalRow(notification.id, { isRead: true, readAt: new Date().toISOString() });
      void markRead(notification.id, true, { wasUnread: true });
    }
    if (notification.actionUrl) onNavigate(notification.actionUrl);
  };

  const handleDelete = async (notification: AppNotification) => {
    const confirmed = await appConfirm({
      title: 'Delete notification',
      message: 'Delete "' + notification.title + '"?\n\nThis cannot be undone.',
      confirmText: 'Delete',
      danger: true,
    });
    if (!confirmed) return;
    markBusy([notification.id], true);
    setActionError(null);
    setItems(prev => prev.filter(n => n.id !== notification.id));
    setTotal(prev => Math.max(0, prev - 1));
    const ok = await remove(notification.id);
    markBusy([notification.id], false);
    if (!ok) {
      setItems(prev => {
        const next = [...prev, notification];
        return next.sort((a, b) => (b.created || '').localeCompare(a.created || ''));
      });
      setTotal(prev => prev + 1);
      setActionError('Could not delete that notification. Please try again.');
      return;
    }
    void refreshCountsSafe();
    setLiveMessage('Notification deleted.');
  };

  const handleMarkAllRead = async () => {
    setIsMarkingAll(true);
    setActionError(null);
    const ok = await markAllRead();
    setIsMarkingAll(false);
    if (!ok) {
      setActionError('Could not mark all as read. Please try again.');
      return;
    }
    const nowIso = new Date().toISOString();
    setItems(prev => prev.map(n => (n.isRead ? n : { ...n, isRead: true, readAt: nowIso })));
    void refreshCountsSafe();
    setLiveMessage('All notifications marked as read.');
  };

  const toggleSelection = (id: string, selected: boolean) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selectedRows = useMemo(
    () => items.filter(n => selectedIds.has(n.id)),
    [items, selectedIds],
  );

  const toggleSelectAllVisible = () => {
    if (selectedIds.size >= items.length && items.length > 0) setSelectedIds(new Set());
    else setSelectedIds(new Set(items.map(n => n.id)));
  };

  const exitSelection = () => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  };

  const handleBulkRead = async () => {
    const targets = selectedRows.filter(n => !n.isRead);
    if (targets.length === 0) {
      setLiveMessage('Selected notifications are already read.');
      return;
    }
    const nowIso = new Date().toISOString();
    setItems(prev => prev.map(n => (selectedIds.has(n.id) ? { ...n, isRead: true, readAt: nowIso } : n)));
    markBusy(targets.map(n => n.id), true);
    await Promise.all(targets.map(n => markRead(n.id, true, { wasUnread: true })));
    markBusy(targets.map(n => n.id), false);
    void refreshCountsSafe();
    exitSelection();
    setLiveMessage(targets.length + ' notifications marked as read.');
  };

  const handleBulkDelete = async () => {
    if (selectedRows.length === 0) return;
    const confirmed = await appConfirm({
      title: 'Delete selected notifications',
      message: 'Delete ' + selectedRows.length + ' selected notification' + (selectedRows.length === 1 ? '' : 's') + '?\n\nThis cannot be undone.',
      confirmText: 'Delete',
      danger: true,
    });
    if (!confirmed) return;
    const ids = selectedRows.map(n => n.id);
    setItems(prev => prev.filter(n => !selectedIds.has(n.id)));
    setTotal(prev => Math.max(0, prev - selectedRows.length));
    markBusy(ids, true);
    await Promise.all(ids.map(id => remove(id)));
    markBusy(ids, false);
    void refreshCountsSafe();
    exitSelection();
    setLiveMessage(ids.length + ' notifications deleted.');
  };

  const clearFilters = () => {
    setSearchInput('');
    setQuery('');
    setTypeFilter('ALL');
    setTab('all');
  };

  const groups = useMemo(() => groupByDay(items, n => n.created), [items]);
  const visibleUnread = items.filter(n => !n.isRead).length;
  const isFiltered = tab === 'unread' || typeFilter !== 'ALL' || query.length > 0;
  const countsFor = (type: NotificationType | 'ALL'): number => {
    if (!counts) return 0;
    if (type === 'ALL') return tab === 'unread' ? counts.unread : counts.total;
    const source = tab === 'unread' ? counts.unreadByType : counts.byType;
    return source?.[type] ?? 0;
  };

  return (
    <div className="space-y-5">
      <span className="sr-only" aria-live="polite" aria-atomic="true">{liveMessage}</span>

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-3 bg-primary/10 rounded-2xl shrink-0">
            <Bell size={24} className="text-primary" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-slate-900 truncate">Notifications</h1>
            <p className="text-xs text-slate-400 font-medium">
              {total > 0 ? total + (total === 1 ? ' notification' : ' notifications') : 'Your inbox'}
              {counts && counts.unread > 0 ? ' · ' + counts.unread + ' unread' : ''}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setShowPrefs(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2.5 text-sm font-semibold text-slate-600 bg-white border border-slate-100 rounded-xl hover:bg-slate-50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Settings size={15} aria-hidden="true" />
            <span className="hidden sm:inline">Preferences</span>
            <span className="sm:hidden">Prefs</span>
          </button>
          <button
            type="button"
            onClick={handleMarkAllRead}
            disabled={isMarkingAll || (counts?.unread ?? 0) === 0}
            className="inline-flex items-center gap-2 px-3.5 py-2.5 text-sm font-semibold text-white bg-primary rounded-xl hover:bg-primary-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            {isMarkingAll
              ? <Loader2 size={15} className="animate-spin" aria-hidden="true" />
              : <CheckCheck size={15} aria-hidden="true" />}
            Mark all read
          </button>
        </div>
      </div>

      {/* Tabs + search + filters */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-4 pt-3 flex-wrap">
          <div role="tablist" aria-label="Filter notifications by read state" className="flex items-center gap-1">
            {([
              { id: 'all' as Tab, label: 'All' },
              { id: 'unread' as Tab, label: 'Unread' },
            ]).map(entry => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                id={'notif-tab-' + entry.id}
                aria-label={
                  entry.id === 'unread' && (counts?.unread ?? 0) > 0
                    ? 'Unread notifications (' + counts?.unread + ')'
                    : entry.id === 'unread'
                      ? 'Unread notifications'
                      : 'All notifications'
                }
                aria-selected={tab === entry.id}
                aria-controls="notif-tabpanel"
                tabIndex={tab === entry.id ? 0 : -1}
                ref={element => { tabRefs.current[entry.id] = element; }}
                onClick={() => setTab(entry.id)}
                onKeyDown={event => {
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    event.preventDefault();
                    const next: Tab = entry.id === 'all' ? 'unread' : 'all';
                    // The tabs pattern moves focus together with selection.
                    setTab(next);
                    tabRefs.current[next]?.focus();
                  }
                }}
                className={
                  'px-4 py-2 rounded-xl text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ' +
                  (tab === entry.id ? 'bg-primary text-white' : 'text-slate-500 hover:bg-slate-50')
                }
              >
                {entry.label}
                {entry.id === 'unread' && (counts?.unread ?? 0) > 0 && (
                  <span className={'ml-1.5 text-[10px] font-bold ' + (tab === entry.id ? 'text-white' : 'text-primary')}>
                    {counts?.unread}
                  </span>
                )}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto sm:flex-none min-w-0">
            <div className="relative flex-1 min-w-0 sm:w-64">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <input
                type="search"
                value={searchInput}
                onChange={event => setSearchInput(event.target.value)}
                placeholder="Search"
                aria-label="Search notifications"
                className="w-full pl-8 pr-8 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  aria-label="Clear notification search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={selectionMode ? exitSelection : () => setSelectionMode(true)}
              aria-label={selectionMode ? 'Cancel notification selection' : 'Select notifications'}
              aria-pressed={selectionMode}
              className={
                'inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-semibold border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ' +
                (selectionMode
                  ? 'bg-primary/10 border-primary/20 text-primary'
                  : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50')
              }
            >
              <CheckSquare size={14} aria-hidden="true" />
              <span className="hidden sm:inline">{selectionMode ? 'Cancel' : 'Select'}</span>
            </button>
          </div>
        </div>

        {/* Type chips — phone uses a compact native select so the filter block
            does not push the first notification below the fold. */}
        <div
          className="hidden flex-wrap items-center gap-1.5 px-4 py-3 sm:flex"
          role="group"
          aria-label="Filter by notification type"
        >
          <button
            type="button"
            onClick={() => setTypeFilter('ALL')}
            aria-pressed={typeFilter === 'ALL'}
            className={
              'shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ' +
              (typeFilter === 'ALL'
                ? 'bg-primary text-white border-primary'
                : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50')
            }
          >
            All types
            {countsFor('ALL') > 0 && <span>{countsFor('ALL')}</span>}
          </button>
          {NOTIFICATION_TYPES.map(type => {
            const count = countsFor(type);
            const active = typeFilter === type;
            return (
              <button
                key={type}
                type="button"
                onClick={() => setTypeFilter(active ? 'ALL' : type)}
                aria-pressed={active}
                className={
                  'shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ' +
                  (active
                    ? 'bg-primary text-white border-primary'
                    : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50')
                }
              >
                <span className={active ? 'text-white' : 'text-slate-400'} aria-hidden="true">{TYPE_ICONS[type]}</span>
                {TYPE_LABELS[type]}
                {count > 0 && <span className={active ? 'text-white' : 'text-slate-400'}>{count}</span>}
              </button>
            );
          })}
        </div>
        <div className="px-4 py-3 sm:hidden">
          <label className="sr-only" htmlFor="notification-type-filter">Filter by notification type</label>
          <select
            id="notification-type-filter"
            value={typeFilter}
            onChange={event => setTypeFilter(event.target.value as NotificationType | 'ALL')}
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary/20"
          >
            <option value="ALL">All types{countsFor('ALL') > 0 ? ' (' + countsFor('ALL') + ')' : ''}</option>
            {NOTIFICATION_TYPES.map(type => (
              <option key={type} value={type}>
                {TYPE_LABELS[type]}{countsFor(type) > 0 ? ' (' + countsFor(type) + ')' : ''}
              </option>
            ))}
          </select>
        </div>

        {/* Bulk action bar */}
        {selectionMode && (
          <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 bg-primary/5 border-t border-primary/10">
            <button
              type="button"
              onClick={toggleSelectAllVisible}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-primary hover:bg-primary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {selectedIds.size >= items.length && items.length > 0
                ? <CheckSquare size={13} aria-hidden="true" />
                : <Square size={13} aria-hidden="true" />}
              {selectedIds.size >= items.length && items.length > 0 ? 'Clear selection' : 'Select all visible'}
            </button>
            <span className="text-[11px] font-semibold text-slate-500">{selectedIds.size} selected</span>
            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={handleBulkRead}
                disabled={selectedIds.size === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-primary bg-white border border-primary/20 hover:bg-primary/5 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <CheckCheck size={13} aria-hidden="true" /> Mark read
              </button>
              <button
                type="button"
                onClick={handleBulkDelete}
                disabled={selectedIds.size === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-rose-600 bg-white border border-rose-200 hover:bg-rose-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
              >
                <Trash2 size={13} aria-hidden="true" /> Delete
              </button>
            </div>
          </div>
        )}
      </div>

      {actionError && (
        <div role="alert" className="p-3 bg-rose-50 text-rose-700 text-xs font-semibold rounded-2xl flex items-center gap-2">
          <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
          {actionError}
        </div>
      )}

      {/* Result summary + filtered clear */}
      {!isLoading && !error && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1">
          <p className="text-[11px] font-medium text-slate-400">
            {tab === 'unread' ? 'Unread' : 'All'} notifications
            {query ? ' matching "' + query + '"' : ''}
            {typeFilter !== 'ALL' ? ' · ' + TYPE_LABELS[typeFilter] : ''}
            {' · '}{total} total
          </p>
          {isFiltered && (
            <button
              type="button"
              onClick={clearFilters}
              className="text-[11px] font-semibold text-primary hover:text-primary-hover rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Clear filters
            </button>
          )}
        </div>
      )}

      {/* List */}
      <div id="notif-tabpanel" role="tabpanel" aria-labelledby={'notif-tab-' + tab}>
        {isLoading ? (
          <ul role="list" aria-hidden="true" className="space-y-2">
            {[0, 1, 2, 3, 4].map(index => (
              <li key={index} className="bg-white rounded-2xl border border-slate-100 p-4 sm:p-5 animate-pulse">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-slate-100 shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 bg-slate-100 rounded w-2/3" />
                    <div className="h-3 bg-slate-50 rounded w-full" />
                    <div className="h-2.5 bg-slate-50 rounded w-1/3" />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : error && items.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-100 p-8 text-center space-y-3">
            <AlertCircle size={30} className="mx-auto text-rose-400" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-700">Could not load notifications</p>
            <p className="text-xs text-slate-400">{error}</p>
            <button
              type="button"
              onClick={() => void load(false)}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-primary text-white rounded-xl text-xs font-semibold hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <RefreshCw size={13} aria-hidden="true" /> Retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-100 p-10 text-center space-y-2">
            <Inbox size={32} className="mx-auto text-slate-200" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-600">
              {isFiltered ? 'No notifications match those filters' : 'No notifications yet'}
            </p>
            <p className="text-xs text-slate-400">
              {isFiltered
                ? 'Try a different search or type, or clear the filters.'
                : 'Leave approvals, announcements and admin messages will land here.'}
            </p>
            {isFiltered && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1.5 mt-1 px-4 py-2 bg-slate-100 text-slate-600 rounded-xl text-xs font-semibold hover:bg-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-5">
            {groups.map(group => (
              <section key={group.key} aria-labelledby={'notif-day-' + group.key}>
                <h2
                  id={'notif-day-' + group.key}
                  className="px-1 pb-2 text-[10px] font-bold uppercase tracking-widest text-slate-400"
                >
                  {group.label}
                  <span className="ml-2 normal-case tracking-normal font-medium text-slate-500">
                    {group.items.length}
                  </span>
                </h2>
                <ul role="list" className="space-y-2">
                  {group.items.map(notification => (
                    <NotificationRow
                      key={notification.id}
                      notification={notification}
                      onActivate={handleActivate}
                      onToggleRead={handleToggleRead}
                      onDelete={handleDelete}
                      busy={busyIds.has(notification.id)}
                      selectable={selectionMode}
                      selected={selectedIds.has(notification.id)}
                      onSelectedChange={toggleSelection}
                    />
                  ))}
                </ul>
              </section>
            ))}

            <div className="flex flex-col items-center gap-2 pt-1">
              {hasMore ? (
                <button
                  type="button"
                  onClick={() => void load(true)}
                  disabled={isLoadingMore}
                  className="inline-flex items-center gap-2 px-5 py-3 bg-white border border-slate-200 rounded-xl text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {isLoadingMore
                    ? <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                    : <ChevronDown size={15} aria-hidden="true" />}
                  {isLoadingMore ? 'Loading…' : 'Load more'}
                </button>
              ) : (
                <p className="text-[11px] text-slate-400 py-2">
                  {items.length > 0 && (counts?.unread ?? 0) > 0
                    ? "You've reached the end of your inbox · " + (counts?.unread ?? 0) + ' unread'
                    : "You're all caught up."}
                </p>
              )}
              {error && items.length > 0 && (
                <div role="alert" className="flex items-center gap-2 text-[11px] text-rose-600 font-semibold">
                  <AlertCircle size={13} aria-hidden="true" /> {error}
                  <button
                    type="button"
                    onClick={() => void load(false)}
                    className="underline hover:no-underline rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    Retry
                  </button>
                </div>
              )}
              {visibleUnread > 0 && tab === 'unread' && (
                <p className="text-[11px] text-slate-400">{visibleUnread} unread on this page</p>
              )}
            </div>
          </div>
        )}
      </div>

      <NotificationPreferencesModal open={showPrefs} onClose={() => setShowPrefs(false)} />
    </div>
  );
};

export default Notifications;
