/**
 * Legacy hook name kept as a thin re-export so older imports keep compiling.
 * The Notification Bell now consumes NotificationContext directly; all live
 * state (stream, unread, prefs, toasts) is owned by NotificationProvider.
 */
export {
  useNotificationContext as useNotifications,
  useNotificationContextOptional,
} from '../../context/NotificationContext';
