/**
 * Header notification bell.
 *
 * Reads everything from NotificationContext (no data fetching of its own):
 * recent 8 notifications, unread badge, mark-all-read, preferences modal and
 * the admin console shortcut. Full keyboard/AT support: opens on click or
 * ArrowDown, focuses the panel, Escape closes and returns focus to the bell,
 * outside click closes, and unread changes are announced through a polite
 * live region.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, Settings, Loader2, RefreshCw, AlertCircle, ChevronRight } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useNotificationContext } from '../../context/NotificationContext';
import { AppNotification } from '../../types';
import NotificationRow from './NotificationRow';
import NotificationPreferencesModal from './NotificationPreferencesModal';

interface NotificationBellProps {
  onNavigate: (path: string) => void;
}

const RECENT_COUNT = 8;

const NotificationBell: React.FC<NotificationBellProps> = ({ onNavigate }) => {
  const { user } = useAuth();
  const {
    notifications, unreadCount, isLoading, error, refresh, markRead, markAllRead,
  } = useNotificationContext();
  const canManageNotifications = user?.role === 'ADMIN' || user?.role === 'HR';

  const [isOpen, setIsOpen] = useState(false);
  const [showPrefs, setShowPrefs] = useState(false);
  const [isMarkingAll, setIsMarkingAll] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);
  // Focus the panel only on a real closed -> open transition, not when the
  // preferences modal closes over it (that would steal focus from the bell).
  const shouldFocusPanelRef = useRef(false);

  const closePanel = useCallback((restoreFocus: boolean) => {
    setIsOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => bellRef.current?.focus());
    }
  }, []);

  const openPanel = useCallback(() => {
    shouldFocusPanelRef.current = true;
    setIsOpen(true);
    setActionError(null);
    void refresh();
  }, [refresh]);

  // Outside click closes the popover.
  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        closePanel(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [isOpen, closePanel]);

  // Escape closes and returns focus to the bell (dialog pattern).
  useEffect(() => {
    if (!isOpen || showPrefs) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closePanel(true);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, showPrefs, closePanel]);

  // Move focus into the panel when it opens so keyboard/AT users land on its
  // content. Closing the preferences modal restores focus to the bell instead.
  useEffect(() => {
    if (!isOpen || showPrefs || !shouldFocusPanelRef.current) return;
    shouldFocusPanelRef.current = false;
    const timer = window.setTimeout(() => panelRef.current?.focus({ preventScroll: true }), 0);
    return () => window.clearTimeout(timer);
  }, [isOpen, showPrefs]);

  const handleNotificationClick = async (notification: AppNotification) => {
    closePanel(false);
    if (!notification.isRead) {
      await markRead(notification.id, true, { wasUnread: true });
    }
    if (notification.actionUrl) onNavigate(notification.actionUrl);
    else onNavigate('notifications');
  };

  const handleToggleRead = async (notification: AppNotification) => {
    const ok = await markRead(notification.id, !notification.isRead, { wasUnread: !notification.isRead });
    if (!ok) setActionError('Could not update that notification. Please try again.');
  };

  const handleMarkAllRead = async () => {
    setIsMarkingAll(true);
    setActionError(null);
    const ok = await markAllRead();
    setIsMarkingAll(false);
    if (!ok) setActionError('Could not mark all as read. Please try again.');
  };

  const recent = notifications.slice(0, RECENT_COUNT);
  const badge = unreadCount > 99 ? '99+' : String(unreadCount);

  return (
    <div className="relative" ref={dropdownRef}>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {unreadCount === 0 ? 'No unread notifications' : unreadCount + (unreadCount === 1 ? ' unread notification' : ' unread notifications')}
      </span>

      <button
        ref={bellRef}
        type="button"
        onClick={() => (isOpen ? closePanel(false) : openPanel())}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' && !isOpen) {
            event.preventDefault();
            openPanel();
          }
        }}
        className="p-2 sm:p-2.5 rounded-xl text-slate-500 hover:text-primary hover:bg-slate-100 transition-all relative focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        title="Notifications"
        aria-label={'Notifications' + (unreadCount > 0 ? ', ' + unreadCount + ' unread' : '')}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls="notification-panel"
      >
        <Bell size={20} aria-hidden="true" />
        {unreadCount > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-rose-600 text-white text-[10px] font-bold px-1 leading-none"
          >
            {badge}
          </span>
        )}
      </button>

      {isOpen && !showPrefs && (
        <div
          id="notification-panel"
          ref={panelRef}
          tabIndex={-1}
          role="dialog"
          aria-label="Notifications"
          className="fixed left-3 right-3 top-[calc(5.25rem+env(safe-area-inset-top))] sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[min(24rem,calc(100vw-1.5rem))] w-auto bg-white rounded-2xl shadow-xl border border-slate-100 z-[65] overflow-hidden focus:outline-none animate-in fade-in slide-in-from-top-2 duration-200 flex flex-col max-h-[calc(100dvh-11rem-env(safe-area-inset-top))] sm:max-h-[min(34rem,calc(100dvh-7rem-env(safe-area-inset-top)))]"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-4 py-3 border-b border-slate-100 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="font-semibold text-sm text-slate-800">Notifications</h2>
              {unreadCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-primary/10 text-primary text-[10px] font-bold">
                  {unreadCount} new
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  disabled={isMarkingAll}
                  className="flex items-center gap-1 text-[11px] font-semibold text-primary hover:text-primary-hover px-2 py-1 rounded-lg hover:bg-primary/5 transition-colors disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {isMarkingAll
                    ? <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                    : <CheckCheck size={13} aria-hidden="true" />}
                  Mark all read
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowPrefs(true)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-primary hover:bg-slate-100 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                title="Notification preferences"
                aria-label="Notification preferences"
              >
                <Settings size={15} aria-hidden="true" />
              </button>
            </div>
          </div>

          {actionError && (
            <div role="alert" className="mx-3 mt-3 p-2.5 bg-rose-50 text-rose-700 text-[11px] font-semibold rounded-xl flex items-center gap-2">
              <AlertCircle size={13} className="shrink-0" aria-hidden="true" />
              {actionError}
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {isLoading && recent.length === 0 ? (
              <div className="py-8 flex flex-col items-center gap-2 text-slate-400">
                <Loader2 size={20} className="animate-spin" aria-hidden="true" />
                <p className="text-xs">Loading notifications…</p>
              </div>
            ) : error && recent.length === 0 ? (
              <div className="py-6 text-center space-y-2 px-4">
                <AlertCircle size={22} className="mx-auto text-rose-400" aria-hidden="true" />
                <p className="text-xs text-slate-500">{error}</p>
                <button
                  type="button"
                  onClick={() => void refresh()}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:text-primary-hover"
                >
                  <RefreshCw size={13} aria-hidden="true" /> Retry
                </button>
              </div>
            ) : recent.length === 0 ? (
              <div className="py-8 text-center">
                <Bell size={26} className="mx-auto text-slate-200 mb-2" aria-hidden="true" />
                <p className="text-sm font-medium text-slate-500">You're all caught up</p>
                <p className="text-[11px] text-slate-400 mt-0.5">New notifications will appear here.</p>
              </div>
            ) : (
              <ul role="list" className="space-y-1.5">
                {recent.map(notification => (
                  <NotificationRow
                    key={notification.id}
                    notification={notification}
                    compact
                    onActivate={handleNotificationClick}
                    onToggleRead={handleToggleRead}
                  />
                ))}
              </ul>
            )}
          </div>

          <div className="border-t border-slate-100 p-2 space-y-0.5 shrink-0">
            <button
              type="button"
              onClick={() => { closePanel(false); onNavigate('notifications'); }}
              className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold text-primary hover:bg-primary/5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              View all notifications
              <ChevronRight size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setShowPrefs(true)}
              className="w-full text-left px-3 py-2 rounded-xl text-xs font-medium text-slate-500 hover:bg-slate-50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Notification preferences
            </button>
            {canManageNotifications && (
              <button
                type="button"
                onClick={() => { closePanel(false); onNavigate('admin-notifications'); }}
                className="w-full text-left px-3 py-2 rounded-xl text-xs font-medium text-slate-500 hover:bg-slate-50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Manage notifications
              </button>
            )}
          </div>
        </div>
      )}

      <NotificationPreferencesModal
        open={showPrefs}
        onClose={() => {
          setShowPrefs(false);
          setIsOpen(false);
          window.requestAnimationFrame(() => bellRef.current?.focus());
        }}
      />
    </div>
  );
};

export default NotificationBell;
