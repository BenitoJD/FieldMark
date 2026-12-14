/**
 * Shared notification row used by the bell popover, the Notification Center and
 * the admin log. One row is a list item with a primary activation button plus
 * sibling action buttons (never nested buttons), so it is fully keyboard and
 * screen-reader operable.
 */

import React from 'react';
import { Check, Trash2, Undo2, ArrowUpRight, Circle } from 'lucide-react';
import { AppNotification } from '../../types';
import { absoluteTime, relativeTime } from '../../utils/notificationTime';
import {
  notificationVisual, PriorityBadge, TYPE_LABELS, actionUrlLabel,
} from './notificationMeta';

export interface NotificationRowProps {
  notification: AppNotification;
  /** Primary activation: follows the deep link (or opens the center row). */
  onActivate?: (notification: AppNotification) => void;
  onToggleRead?: (notification: AppNotification) => void;
  onDelete?: (notification: AppNotification) => void;
  selectable?: boolean;
  selected?: boolean;
  onSelectedChange?: (id: string, selected: boolean) => void;
  /** Dense layout for the bell popover. */
  compact?: boolean;
  /** Admin log: show recipient identity and read state. */
  showRecipient?: boolean;
  /** Disables action buttons while a request is in flight. */
  busy?: boolean;
}

export const NotificationRow: React.FC<NotificationRowProps> = ({
  notification,
  onActivate,
  onToggleRead,
  onDelete,
  selectable = false,
  selected = false,
  onSelectedChange,
  compact = false,
  showRecipient = false,
  busy = false,
}) => {
  const unread = !notification.isRead;
  const visual = notificationVisual(notification);
  const linkLabel = actionUrlLabel(notification.actionUrl);
  const timeLabel = relativeTime(notification.created);
  const absolute = absoluteTime(notification.created);
  const typeLabel = TYPE_LABELS[notification.type] || 'Notification';

  const activateLabel = [
    notification.title,
    unread ? 'unread' : 'read',
    typeLabel,
    timeLabel,
  ].filter(Boolean).join(', ') + (linkLabel ? ', opens ' + linkLabel : '');

  return (
    <li
      className={
        'relative flex flex-wrap items-start gap-x-2.5 gap-y-2 sm:gap-x-3 rounded-2xl border transition-colors ' +
        (compact ? 'px-3 py-3 ' : 'px-3.5 py-3.5 sm:px-5 sm:py-4 ') +
        (unread
          ? 'bg-primary/[0.035] border-primary/15'
          : 'bg-white border-slate-100')
      }
      data-unread={unread ? 'true' : undefined}
    >
      {unread && (
        <span aria-hidden="true" className="absolute left-0 top-4 bottom-4 w-1 rounded-r-full bg-primary" />
      )}

      {selectable && (
        <label className="mt-1 shrink-0 flex items-center cursor-pointer">
          <input
            type="checkbox"
            checked={selected}
            onChange={event => onSelectedChange?.(notification.id, event.target.checked)}
            aria-label={'Select notification: ' + notification.title}
            className="w-4 h-4 accent-primary rounded cursor-pointer"
          />
        </label>
      )}

      <div className={'mt-0.5 shrink-0 rounded-xl flex items-center justify-center ' + visual.tone + (compact ? ' w-8 h-8' : ' w-9 h-9')}>
        {visual.icon}
      </div>

      <button
        type="button"
        onClick={() => onActivate?.(notification)}
        disabled={!onActivate}
        aria-label={activateLabel}
        className={
          'min-w-0 grow basis-[14rem] text-left rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ' +
          (onActivate ? 'cursor-pointer' : 'cursor-default')
        }
      >
        <div className="flex items-start gap-2 flex-wrap">
          <span className={'text-sm leading-snug break-words min-w-0 ' + (unread ? 'font-semibold text-slate-800' : 'font-medium text-slate-600')}>
            {notification.title}
          </span>
          <PriorityBadge priority={notification.priority} />
          {linkLabel && (
            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-primary">
              <ArrowUpRight size={10} aria-hidden="true" />
              {linkLabel}
            </span>
          )}
        </div>
        {notification.message && (
          <p className={'text-xs leading-snug text-slate-500 mt-1 ' + (compact ? 'line-clamp-2' : 'line-clamp-2')} title={notification.message}>
            {notification.message}
          </p>
        )}
        {showRecipient && notification.recipientName && (
          <p
            className="text-[11px] text-slate-500 mt-1 truncate"
            title={'To ' + notification.recipientName
              + (notification.recipientEmail ? ' · ' + notification.recipientEmail : '')
              + (notification.recipientRole ? ' · ' + notification.recipientRole : '')}
          >
            <span className="font-semibold text-slate-600">To {notification.recipientName}</span>
            {notification.recipientEmail ? ' · ' + notification.recipientEmail : ''}
            {notification.recipientRole ? ' · ' + notification.recipientRole : ''}
          </p>
        )}
        <p className="text-[10px] text-slate-400 mt-1.5 flex items-center gap-1.5 flex-wrap">
          <span title={absolute}>{timeLabel}</span>
          <span aria-hidden="true" className="text-slate-300">·</span>
          <span>{typeLabel}</span>
          {showRecipient && (
            <>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span>{notification.isRead
                ? (notification.readAt ? 'Read ' + absoluteTime(notification.readAt) : 'Read')
                : 'Unread'}</span>
            </>
          )}
        </p>
      </button>

      <div className="shrink-0 flex items-center gap-0.5 mt-0.5 ml-auto">
        {!unread && onActivate && (
          <span aria-hidden="true" className="hidden sm:block w-2 h-2 rounded-full border border-slate-200 mr-1" title="Read" />
        )}
        {unread && (
          <span aria-hidden="true" className="hidden sm:block w-2 h-2 rounded-full bg-primary mr-1" title="Unread" />
        )}
        {onToggleRead && (
          <button
            type="button"
            onClick={() => onToggleRead(notification)}
            disabled={busy}
            aria-label={(unread ? 'Mark as read: ' : 'Mark as unread: ') + notification.title}
            title={unread ? 'Mark as read' : 'Mark as unread'}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-primary disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {unread ? <Check size={16} aria-hidden="true" /> : <Undo2 size={16} aria-hidden="true" />}
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            onClick={() => onDelete(notification)}
            disabled={busy}
            aria-label={'Delete notification: ' + notification.title}
            title="Delete"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
          >
            <Trash2 size={16} aria-hidden="true" />
          </button>
        )}
        {!onToggleRead && !onDelete && (
          <Circle size={8} className={unread ? 'text-primary' : 'text-slate-200'} aria-hidden="true" />
        )}
      </div>
    </li>
  );
};

export default NotificationRow;
