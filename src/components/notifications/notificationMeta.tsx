/**
 * Shared notification presentation metadata.
 *
 * One place for type icons/labels/tones, priority badges and the admin send
 * console's action-link allowlist so the bell, center, toasts and admin log
 * stay visually and semantically consistent.
 */

import React from 'react';
import {
  Megaphone, CalendarDays, Clock, ClipboardCheck, Info, Building2, ArrowUpCircle,
  CheckCircle2, XCircle, AlertTriangle, ArrowUpRight, Bell,
} from 'lucide-react';
import { AppNotification, NotificationPriority, NotificationType } from '../../types';

export const TYPE_LABELS: Record<NotificationType, string> = {
  ANNOUNCEMENT: 'Announcements',
  LEAVE: 'Leave',
  ATTENDANCE: 'Attendance',
  REVIEW: 'Reviews',
  SYSTEM: 'System',
  NEW_REGISTRATION: 'New Registration',
  UPGRADE_REQUEST: 'Upgrade Request',
};

export const TYPE_DESCRIPTIONS: Record<NotificationType, string> = {
  ANNOUNCEMENT: 'Noticeboard and company-wide announcements',
  LEAVE: 'Leave submissions, approvals and rejections',
  ATTENDANCE: 'Late alerts, missed check-outs and overtime outcomes',
  REVIEW: 'Review cycle updates and assessment notifications',
  SYSTEM: 'System alerts, maintenance and admin messages',
  NEW_REGISTRATION: 'New organisation sign-up alerts',
  UPGRADE_REQUEST: 'Organisation upgrade request alerts',
};

export const TYPE_TONES: Record<NotificationType, string> = {
  ANNOUNCEMENT: 'bg-blue-50 text-blue-600',
  LEAVE: 'bg-emerald-50 text-emerald-600',
  ATTENDANCE: 'bg-amber-50 text-amber-600',
  REVIEW: 'bg-violet-50 text-violet-600',
  SYSTEM: 'bg-slate-100 text-slate-500',
  NEW_REGISTRATION: 'bg-teal-50 text-teal-600',
  UPGRADE_REQUEST: 'bg-orange-50 text-orange-600',
};

export const TYPE_ICONS: Record<NotificationType, React.ReactNode> = {
  ANNOUNCEMENT: <Megaphone size={16} aria-hidden="true" />,
  LEAVE: <CalendarDays size={16} aria-hidden="true" />,
  ATTENDANCE: <Clock size={16} aria-hidden="true" />,
  REVIEW: <ClipboardCheck size={16} aria-hidden="true" />,
  SYSTEM: <Info size={16} aria-hidden="true" />,
  NEW_REGISTRATION: <Building2 size={16} aria-hidden="true" />,
  UPGRADE_REQUEST: <ArrowUpCircle size={16} aria-hidden="true" />,
};

/**
 * Overtime notifications carry a metadata.kind. Give them an outcome icon so an
 * approval decision is recognisable at a glance.
 */
const OVERTIME_VISUALS: Record<string, { icon: React.ReactNode; tone: string }> = {
  OVERTIME_PENDING: { icon: <Clock size={16} aria-hidden="true" />, tone: 'bg-amber-50 text-amber-600' },
  OVERTIME_APPROVED: { icon: <CheckCircle2 size={16} aria-hidden="true" />, tone: 'bg-emerald-50 text-emerald-600' },
  OVERTIME_REJECTED: { icon: <XCircle size={16} aria-hidden="true" />, tone: 'bg-rose-50 text-rose-600' },
};

export const notificationVisual = (
  notification: Pick<AppNotification, 'type' | 'metadata'>,
): { icon: React.ReactNode; tone: string } => {
  const kind = typeof notification.metadata?.kind === 'string' ? notification.metadata.kind : '';
  if (OVERTIME_VISUALS[kind]) return OVERTIME_VISUALS[kind];
  return {
    icon: TYPE_ICONS[notification.type] ?? <Bell size={16} aria-hidden="true" />,
    tone: TYPE_TONES[notification.type] ?? 'bg-slate-100 text-slate-500',
  };
};

export interface PriorityMeta {
  label: string;
  /** Badge classes for the priority pill; NORMAL renders no pill. */
  badge: string;
  /** Tiny dot classes for compact rows. */
  dot: string;
  rank: number;
}

export const PRIORITY_META: Record<NotificationPriority, PriorityMeta> = {
  LOW: { label: 'Low', badge: 'bg-slate-100 text-slate-500', dot: 'bg-slate-300', rank: 0 },
  NORMAL: { label: 'Normal', badge: 'bg-slate-100 text-slate-500', dot: 'bg-slate-300', rank: 1 },
  HIGH: { label: 'High', badge: 'bg-amber-100 text-amber-700', dot: 'bg-amber-500', rank: 2 },
  URGENT: { label: 'Urgent', badge: 'bg-rose-100 text-rose-700', dot: 'bg-rose-500', rank: 3 },
};

export const PRIORITY_OPTIONS: { value: NotificationPriority; label: string; description: string }[] = [
  { value: 'LOW', label: 'Low', description: 'Quiet information, no badge' },
  { value: 'NORMAL', label: 'Normal', description: 'Standard in-app notification' },
  { value: 'HIGH', label: 'High', description: 'Flagged in the list with an amber badge' },
  { value: 'URGENT', label: 'Urgent', description: 'Also bypasses quiet hours for toasts' },
];

/**
 * Internal navigable destinations accepted by the server's action_url
 * allowlist. Values are internal route ids used by handleNavigate().
 */
export const ACTION_URL_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'No link' },
  { value: 'dashboard', label: 'Dashboard' },
  { value: 'employees', label: 'Team Directory' },
  { value: 'attendance-logs', label: 'My Attendance' },
  { value: 'attendance-audit', label: 'Attendance Audit' },
  { value: 'overtime', label: 'Overtime' },
  { value: 'leave', label: 'Leave' },
  { value: 'announcements', label: 'Announcements' },
  { value: 'notifications', label: 'Notification Center' },
  { value: 'performance-review', label: 'Performance Reviews' },
  { value: 'reports', label: 'Reports' },
  { value: 'settings', label: 'Settings' },
  { value: 'organization', label: 'Organization' },
  { value: 'profile', label: 'My Profile' },
  { value: 'admin-notifications', label: 'Manage Notifications' },
];

export const isValidActionUrl = (value: string | null | undefined): boolean => {
  if (!value) return true;
  return ACTION_URL_OPTIONS.some(option => option.value === value);
};

export const actionUrlLabel = (value: string | null | undefined): string | null => {
  if (!value) return null;
  return ACTION_URL_OPTIONS.find(option => option.value === value)?.label ?? null;
};

export const OpenLinkIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <ArrowUpRight size={size} aria-hidden="true" />
);

export const PriorityBadge: React.FC<{ priority: NotificationPriority; className?: string }> = ({
  priority,
  className = '',
}) => {
  if (priority === 'NORMAL' || priority === 'LOW') return null;
  const meta = PRIORITY_META[priority];
  return (
    <span
      className={
        'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wide ' +
        meta.badge + (className ? ' ' + className : '')
      }
    >
      {priority === 'URGENT' && <AlertTriangle size={10} aria-hidden="true" />}
      {meta.label}
    </span>
  );
};
