
import React, { useState, useRef, useEffect } from 'react';
import {
  Bell, Megaphone, CalendarDays, Clock, ClipboardCheck, Info, CheckCheck, Settings,
  ArrowLeft, Building2, ArrowUpCircle, CheckCircle2, XCircle,
} from 'lucide-react';
import { useNotifications } from '../../hooks/notifications/useNotifications';
import { useAuth } from '../../context/AuthContext';
import { AppNotification, NotificationType, EmailDigestFrequency } from '../../types';

interface NotificationBellProps {
  onNavigate: (path: string) => void;
}

const typeIcons: Record<NotificationType, React.ReactNode> = {
  ANNOUNCEMENT: <Megaphone size={16} className="text-blue-500" />,
  LEAVE: <CalendarDays size={16} className="text-green-500" />,
  ATTENDANCE: <Clock size={16} className="text-amber-500" />,
  REVIEW: <ClipboardCheck size={16} className="text-purple-500" />,
  SYSTEM: <Info size={16} className="text-slate-500" />,
  NEW_REGISTRATION: <Building2 size={16} className="text-emerald-500" />,
  UPGRADE_REQUEST: <ArrowUpCircle size={16} className="text-orange-500" />,
};

const TYPE_LABELS: Record<NotificationType, string> = {
  ANNOUNCEMENT: 'Announcements',
  LEAVE: 'Leave',
  ATTENDANCE: 'Attendance',
  REVIEW: 'Reviews',
  SYSTEM: 'System',
  NEW_REGISTRATION: 'New Registration',
  UPGRADE_REQUEST: 'Upgrade Request',
};

const TYPE_TONES: Record<NotificationType, string> = {
  ANNOUNCEMENT: 'bg-blue-50',
  LEAVE: 'bg-green-50',
  ATTENDANCE: 'bg-amber-50',
  REVIEW: 'bg-purple-50',
  SYSTEM: 'bg-slate-100',
  NEW_REGISTRATION: 'bg-emerald-50',
  UPGRADE_REQUEST: 'bg-orange-50',
};

/**
 * Overtime notifications carry a metadata.kind. Give them a clearer icon than
 * the generic attendance clock so an approval decision is recognisable at a
 * glance in the bell.
 */
const OVERTIME_VISUALS: Record<string, { icon: React.ReactNode; tone: string }> = {
  OVERTIME_PENDING: { icon: <Clock size={16} className="text-amber-600" />, tone: 'bg-amber-50' },
  OVERTIME_APPROVED: { icon: <CheckCircle2 size={16} className="text-emerald-600" />, tone: 'bg-emerald-50' },
  OVERTIME_REJECTED: { icon: <XCircle size={16} className="text-rose-600" />, tone: 'bg-rose-50' },
};

const visualFor = (notification: AppNotification): { icon: React.ReactNode; tone: string } => {
  const kind = typeof notification.metadata?.kind === 'string' ? notification.metadata.kind : '';
  if (OVERTIME_VISUALS[kind]) return OVERTIME_VISUALS[kind];
  return {
    icon: typeIcons[notification.type] ?? <Info size={16} className="text-slate-500" />,
    tone: TYPE_TONES[notification.type] ?? 'bg-slate-50',
  };
};

const DIGEST_OPTIONS: { value: EmailDigestFrequency; label: string }[] = [
  { value: 'IMMEDIATE', label: 'Immediate' },
  { value: 'DAILY', label: 'Daily' },
  { value: 'WEEKLY', label: 'Weekly' },
  { value: 'OFF', label: 'Off' },
];

function timeAgo(dateStr: string): string {
  const now = new Date();
  const date = new Date(dateStr);
  const seconds = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString();
}

const NotificationBell: React.FC<NotificationBellProps> = ({ onNavigate }) => {
  const { notifications, unreadCount, markAsRead, markAllAsRead, userPreferences, updatePreferences } = useNotifications();
  const { user } = useAuth();
  const canManageNotifications = user?.role === 'ADMIN' || user?.role === 'HR';
  const [isOpen, setIsOpen] = useState(false);
  const [showPrefs, setShowPrefs] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);

  const closePanel = (restoreFocus: boolean) => {
    setIsOpen(false);
    setShowPrefs(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => bellRef.current?.focus());
    }
  };

  // Close on outside click
  useEffect(() => {
    if (!isOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setShowPrefs(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [isOpen]);

  // Escape closes the panel and returns focus to the bell (keyboard pattern).
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closePanel(true);
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen]);

  // Move focus into the panel when it opens: keyboard and screen-reader users
  // should land on the dialog content instead of guessing where it appeared.
  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setTimeout(() => panelRef.current?.focus({ preventScroll: true }), 0);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  const handleNotificationClick = async (notification: AppNotification) => {
    try {
      if (!notification.isRead) {
        await markAsRead(notification.id);
      }
    } catch (e) {
      // Navigation should still work if the mark-as-read call fails.
      console.warn('[NotificationBell] Could not mark notification as read:', e);
    }
    if (notification.actionUrl) {
      onNavigate(notification.actionUrl);
    }
    setIsOpen(false);
    setShowPrefs(false);
  };

  const toggleMuteType = (type: NotificationType) => {
    const isMuted = userPreferences.mutedTypes.includes(type);
    const next = isMuted
      ? userPreferences.mutedTypes.filter(t => t !== type)
      : [...userPreferences.mutedTypes, type];
    updatePreferences({ ...userPreferences, mutedTypes: next });
  };

  const setDigestFrequency = (freq: EmailDigestFrequency) => {
    updatePreferences({ ...userPreferences, emailDigestFrequency: freq });
  };

  const displayNotifications = notifications.slice(0, 10);

  return (
    <div className="relative" ref={dropdownRef}>
      {/* Bell Button */}
      <button
        ref={bellRef}
        onClick={() => { setIsOpen(!isOpen); if (isOpen) setShowPrefs(false); }}
        className="p-2.5 rounded-xl text-slate-500 hover:text-primary hover:bg-slate-100 transition-all relative focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        title="Notifications"
        aria-label={'Notifications' + (unreadCount > 0 ? ', ' + unreadCount + ' unread' : '')}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls="notification-panel"
      >
        <Bell size={20} aria-hidden="true" />
        {unreadCount > 0 && (
          <span aria-hidden="true" className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-rose-500 text-white text-[10px] font-bold px-1 leading-none">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {/* Dropdown */}
      {isOpen && (
        <div
          id="notification-panel"
          ref={panelRef}
          tabIndex={-1}
          role="dialog"
          aria-label={showPrefs ? 'Notification preferences' : 'Notifications'}
          className="absolute right-0 top-full mt-2 w-80 bg-white rounded-xl shadow-xl border border-slate-100 z-50 overflow-hidden focus:outline-none animate-in fade-in slide-in-from-top-2 duration-200"
        >
          {showPrefs ? (
            <>
              {/* Preferences Header */}
              <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-100">
                <button onClick={() => setShowPrefs(false)} aria-label="Back to notifications" title="Back" className="p-1 rounded-lg hover:bg-slate-100 transition-colors">
                  <ArrowLeft size={16} className="text-slate-500" />
                </button>
                <h2 className="font-semibold text-sm text-slate-800">Notification Preferences</h2>
              </div>

              {/* Preferences Content */}
              <div className="max-h-80 overflow-y-auto p-4 space-y-4">
                {/* Mute Toggles */}
                <div>
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">Notification Types</p>
                  <div className="space-y-1.5">
                    {(Object.keys(TYPE_LABELS) as NotificationType[]).map(type => {
                      const isMuted = userPreferences.mutedTypes.includes(type);
                      return (
                        <label key={type} className={`flex items-center gap-3 px-3 py-2.5 rounded-lg cursor-pointer transition-all ${isMuted ? 'bg-slate-50 opacity-60' : 'bg-white hover:bg-slate-50'}`}>
                          <input
                            type="checkbox"
                            checked={!isMuted}
                            onChange={() => toggleMuteType(type)}
                            className="w-3.5 h-3.5 accent-primary rounded"
                          />
                          <div className="flex items-center gap-2 flex-1">
                            {typeIcons[type]}
                            <span className="text-xs font-semibold text-slate-700">{TYPE_LABELS[type]}</span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Email Digest */}
                <div>
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">Email Digest</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {DIGEST_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        onClick={() => setDigestFrequency(opt.value)}
                        className={`py-2 px-3 rounded-lg text-[10px] font-semibold transition-all ${userPreferences.emailDigestFrequency === opt.value ? 'bg-primary text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <>
              {/* Notification Header */}
              <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
                <h2 className="font-semibold text-sm text-slate-800">Notifications</h2>
                <div className="flex items-center gap-2">
                  {unreadCount > 0 && (
                    <button
                      onClick={markAllAsRead}
                      className="flex items-center gap-1 text-xs text-primary hover:text-primary/80 transition-colors"
                    >
                      <CheckCheck size={14} />
                      Mark all read
                    </button>
                  )}
                  <button
                    onClick={() => setShowPrefs(true)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-primary hover:bg-slate-100 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    title="Notification Preferences"
                    aria-label="Notification preferences"
                  >
                    <Settings size={14} />
                  </button>
                </div>
              </div>

              {/* Notification List */}
              <div className="max-h-80 overflow-y-auto">
                {displayNotifications.length === 0 ? (
                  <div className="py-8 text-center text-sm text-slate-400">
                    No notifications
                  </div>
                ) : (
                  displayNotifications.map(notification => {
                    const visual = visualFor(notification);
                    return (
                      <button
                        key={notification.id}
                        onClick={() => handleNotificationClick(notification)}
                        title={notification.message ? `${notification.title} — ${notification.message}` : notification.title}
                        className={`w-full text-left px-4 py-3 flex items-start gap-3 hover:bg-slate-50 transition-colors border-b border-slate-50 last:border-0 ${
                          notification.priority === 'URGENT'
                            ? 'bg-rose-50/60'
                            : !notification.isRead
                              ? 'bg-primary-light/20'
                              : ''
                        }`}
                      >
                        {/* Type / outcome icon */}
                        <div className={`mt-0.5 shrink-0 w-8 h-8 rounded-xl flex items-center justify-center ${visual.tone}`}>
                          {visual.icon}
                        </div>

                        {/* Content */}
                        <div className="flex-1 min-w-0">
                          <p className={`text-sm leading-snug line-clamp-2 ${!notification.isRead ? 'font-semibold text-slate-800' : 'text-slate-600'}`}>
                            {notification.title}
                          </p>
                          {notification.message && (
                            <p className="text-[11px] leading-snug text-slate-400 mt-0.5 line-clamp-2">
                              {notification.message}
                            </p>
                          )}
                          <p className="text-[10px] text-slate-400 mt-1 flex items-center gap-1.5">
                            <span>{timeAgo(notification.created)}</span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span>{TYPE_LABELS[notification.type] || 'Notification'}</span>
                          </p>
                        </div>

                        {/* Unread dot */}
                        {!notification.isRead && (
                          <div className="mt-2 shrink-0">
                            <div className="w-2 h-2 rounded-full bg-blue-500" />
                          </div>
                        )}
                      </button>
                    );
                  })
                )}
              </div>

              {/* Footer — only admins have an organisation-wide notification console. */}
              {canManageNotifications && (
                <div className="border-t border-slate-100 px-4 py-2.5">
                  <button
                    onClick={() => { onNavigate('admin-notifications'); setIsOpen(false); }}
                    className="text-xs text-primary hover:text-primary/80 font-medium transition-colors"
                  >
                    Manage notifications
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default NotificationBell;
