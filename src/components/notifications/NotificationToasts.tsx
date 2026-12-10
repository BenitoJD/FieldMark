/**
 * Transient toasts for live notification arrivals.
 *
 * Behaviour (docs/NOTIFICATIONS.md): only live arrivals, muted/silent ones are
 * filtered by the provider, skipped while the tab is hidden, deduped by id,
 * auto-dismissed after ~6s, paused on hover/focus, max 3 stacked, polite live
 * region, and "View" marks the notification read then follows its deep link.
 *
 * Positioned above the generic toast stack and the mobile bottom navigation so
 * the two systems never overlap.
 */

import React from 'react';
import { Bell, X } from 'lucide-react';
import type { NotificationToastItem } from '../../context/NotificationContext';
import { relativeTime } from '../../utils/notificationTime';
import { notificationVisual, TYPE_LABELS } from './notificationMeta';

interface Props {
  toasts: NotificationToastItem[];
  onView: (toast: NotificationToastItem) => void;
  onDismiss: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
}

export const NotificationToasts: React.FC<Props> = ({
  toasts, onView, onDismiss, onPause, onResume,
}) => {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-relevant="additions"
      aria-label="New notifications"
      className="fixed right-4 bottom-36 md:bottom-24 z-[60] flex flex-col gap-2.5 w-[calc(100vw-2rem)] max-w-sm pointer-events-none"
    >
      {toasts.map(toast => {
        const notification = toast.notification;
        const visual = notificationVisual(notification);
        const urgent = notification.priority === 'URGENT';
        return (
          <div
            key={toast.id}
            role="status"
            onMouseEnter={() => onPause(toast.id)}
            onMouseLeave={() => onResume(toast.id)}
            onFocus={() => onPause(toast.id)}
            onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                onResume(toast.id);
              }
            }}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                onDismiss(toast.id);
              }
            }}
            className={
              'pointer-events-auto bg-white rounded-2xl border shadow-xl overflow-hidden ' +
              'animate-slide-up ' +
              (urgent ? 'border-rose-200' : 'border-slate-100')
            }
          >
            <div className="p-3.5 flex items-start gap-3">
              <div className={'mt-0.5 shrink-0 w-9 h-9 rounded-xl flex items-center justify-center ' + visual.tone}>
                {visual.icon}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-800 leading-snug line-clamp-2">
                    {notification.title}
                  </p>
                  <button
                    type="button"
                    onClick={() => onDismiss(toast.id)}
                    aria-label={'Dismiss notification: ' + notification.title}
                    title="Dismiss"
                    className="-mr-1 -mt-1 p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary shrink-0"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
                {notification.message && (
                  <p className="text-xs text-slate-500 leading-snug mt-1 line-clamp-2">
                    {notification.message}
                  </p>
                )}
                <div className="flex items-center justify-between gap-2 mt-2">
                  <p className="text-[10px] font-medium text-slate-400 truncate">
                    {TYPE_LABELS[notification.type] || 'Notification'}
                    <span aria-hidden="true"> · </span>
                    {relativeTime(notification.created)}
                  </p>
                  <button
                    type="button"
                    onClick={() => onView(toast)}
                    aria-label={'View notification: ' + notification.title}
                    className="shrink-0 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:text-primary-hover rounded-lg px-2 py-1 hover:bg-primary/5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <Bell size={12} aria-hidden="true" />
                    View
                  </button>
                </div>
              </div>
            </div>
            {urgent && (
              <div aria-hidden="true" className="h-0.5 bg-rose-500" />
            )}
          </div>
        );
      })}
    </div>
  );
};

export default NotificationToasts;
