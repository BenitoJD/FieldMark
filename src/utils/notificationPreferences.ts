/**
 * Notification preference semantics — single source of truth for the UI.
 *
 * Mirrors docs/NOTIFICATIONS.md section 2:
 *  - muted types are hidden from the user's list/unread count (server-enforced)
 *  - quiet hours only suppress transient toasts, never the inbox
 *  - user quietHours: null = inherit org, false = explicitly off, object = custom
 *  - start === end disables the window
 *  - URGENT bypasses quiet hours (but is still muted when its type is muted)
 *
 * These helpers are pure so they can be unit-tested without a DOM or network.
 */

import {
  AppNotification,
  NotificationType,
  OrgNotificationConfig,
  OrgNotificationContext,
  QuietHours,
  UserNotificationPreferences,
} from '../types';
import { DEFAULT_NOTIFICATION_CONFIG } from '../constants';

export const NOTIFICATION_TYPES: NotificationType[] = [
  'ANNOUNCEMENT',
  'LEAVE',
  'ATTENDANCE',
  'REVIEW',
  'SYSTEM',
  'NEW_REGISTRATION',
  'UPGRADE_REQUEST',
];

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const isValidHHMM = (value: unknown): value is string =>
  typeof value === 'string' && HHMM_RE.test(value);

/** Coerce arbitrary stored input to HH:MM (seconds/whitespace tolerated). */
export const toHHMM = (value: unknown, fallback: string): string => {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().slice(0, 5);
  return HHMM_RE.test(trimmed) ? trimmed : fallback;
};

export const normalizeMutedTypes = (raw: unknown): NotificationType[] => {
  if (!Array.isArray(raw)) return [];
  return NOTIFICATION_TYPES.filter(type => raw.includes(type));
};

/**
 * Normalize the user's stored quietHours value.
 *  - {start,end} -> validated object (invalid times fall back to the default window)
 *  - false       -> explicitly off
 *  - null/other  -> null (inherit org)
 */
export const normalizeQuietHours = (raw: unknown): QuietHours | null | false => {
  if (raw === false) return false;
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') {
    const source = raw as Record<string, unknown>;
    return {
      start: toHHMM(source.start, '22:00'),
      end: toHHMM(source.end, '07:00'),
    };
  }
  return null;
};

/** Normalize user preferences (also absorbs legacy settings-row shapes). */
export const normalizePreferences = (raw: unknown): UserNotificationPreferences => {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, any>) : {};
  const quietSource =
    source.quietHours !== undefined
      ? source.quietHours
      : source.quietHoursEnabled === true
        ? { start: source.quietHoursStart, end: source.quietHoursEnd }
        : null;
  return {
    mutedTypes: normalizeMutedTypes(source.mutedTypes ?? source.muted_types),
    quietHours: normalizeQuietHours(quietSource),
    toasts: source.toasts === undefined ? true : source.toasts !== false,
  };
};

/** Normalize the org notification_config settings row. */
export const normalizeOrgNotificationConfig = (raw: unknown): OrgNotificationConfig => {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, any>) : {};
  const enabledRaw = Array.isArray(source.enabledTypes)
    ? source.enabledTypes
    : Array.isArray(source.enabled_types)
      ? source.enabled_types
      : null;
  const enabledTypes = enabledRaw
    ? NOTIFICATION_TYPES.filter(type => enabledRaw.includes(type))
    : [...DEFAULT_NOTIFICATION_CONFIG.enabledTypes];

  let quietHours: QuietHours | null = null;
  if (source.quietHours && typeof source.quietHours === 'object') {
    quietHours = normalizeQuietHours(source.quietHours) as QuietHours | null;
  } else if (source.quietHoursEnabled === true) {
    quietHours = {
      start: toHHMM(source.quietHoursStart, '22:00'),
      end: toHHMM(source.quietHoursEnd, '07:00'),
    };
  }

  return { enabledTypes, quietHours };
};

export const normalizeOrgContext = (raw: unknown): OrgNotificationContext => {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, any>) : {};
  return {
    quietHours: source.quietHours ? (normalizeQuietHours(source.quietHours) as QuietHours | null) : null,
    enabledTypes: Array.isArray(source.enabledTypes)
      ? NOTIFICATION_TYPES.filter(type => source.enabledTypes.includes(type))
      : [...DEFAULT_NOTIFICATION_CONFIG.enabledTypes],
  };
};

/** A window whose start and end are identical is treated as disabled. */
export const activeQuietHoursWindow = (hours: QuietHours | null | false | undefined): QuietHours | null => {
  if (!hours || typeof hours !== 'object') return null;
  if (!isValidHHMM(hours.start) || !isValidHHMM(hours.end)) return null;
  if (hours.start === hours.end) return null;
  return hours;
};

const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Is the wall-clock instant inside the window? Cross-midnight supported. */
export const isWithinQuietHours = (hours: QuietHours | null | false | undefined, now: Date): boolean => {
  const window = activeQuietHoursWindow(hours);
  if (!window) return false;
  const minute = now.getHours() * 60 + now.getMinutes();
  const start = minutesOf(window.start);
  const end = minutesOf(window.end);
  if (start < end) return minute >= start && minute < end;
  // Crosses midnight: e.g. 22:00 -> 07:00 means [22:00, 24:00) and [00:00, 07:00).
  return minute >= start || minute < end;
};

/**
 * Resolve the window that actually applies to a user.
 * user null -> inherit org; user false -> off; user object -> custom.
 */
export const effectiveQuietHours = (
  prefs: Pick<UserNotificationPreferences, 'quietHours'> | null | undefined,
  org: Pick<OrgNotificationContext, 'quietHours'> | null | undefined,
): QuietHours | null => {
  const userValue = prefs?.quietHours;
  if (userValue === false) return null;
  if (userValue && typeof userValue === 'object') return activeQuietHoursWindow(userValue);
  return activeQuietHoursWindow(org?.quietHours ?? null);
};

/** Convenience: does quiet time apply right now for this user/org pairing? */
export const isQuietHoursNow = (
  prefs: Pick<UserNotificationPreferences, 'quietHours'> | null | undefined,
  org: Pick<OrgNotificationContext, 'quietHours'> | null | undefined,
  now: Date = new Date(),
): boolean => isWithinQuietHours(effectiveQuietHours(prefs, org), now);

export const isMutedType = (
  type: NotificationType,
  prefs: Pick<UserNotificationPreferences, 'mutedTypes'> | null | undefined,
): boolean => Array.isArray(prefs?.mutedTypes) && prefs.mutedTypes.includes(type);

export interface ShouldToastOptions {
  /** Injectable clock for tests. */
  now?: Date;
  /** True when document.hidden — no toast for a tab the user cannot see. */
  hidden?: boolean;
  /** Server-computed silent flag from the SSE payload (authoritative). */
  silent?: boolean;
}

/**
 * Decide whether a live arrival may show a transient toast.
 * The toast is the only thing quiet hours / muting affect: the notification
 * still belongs in the inbox and badge.
 */
export const shouldToast = (
  notification: Pick<AppNotification, 'type' | 'priority'>,
  prefs: UserNotificationPreferences | null | undefined,
  org: Pick<OrgNotificationContext, 'quietHours'> | null | undefined,
  options: ShouldToastOptions = {},
): boolean => {
  if (!prefs) return false;
  if (prefs.toasts === false) return false;
  if (isMutedType(notification.type, prefs)) return false;
  if (options.hidden) return false;

  const silent =
    options.silent !== undefined
      ? options.silent
      : isQuietHoursNow(prefs, org, options.now ?? new Date());
  if (silent && notification.priority !== 'URGENT') return false;
  return true;
};

/** Validation helper for the preferences modal; null means valid. */
export const validateQuietHoursInput = (start: string, end: string): string | null => {
  if (!isValidHHMM(start) || !isValidHHMM(end)) return 'Enter both times as HH:MM (24-hour).';
  return null;
};

/** Server accepts this exact shape; normalise before PUT. */
export const toPreferencePayload = (prefs: UserNotificationPreferences): UserNotificationPreferences => ({
  mutedTypes: normalizeMutedTypes(prefs.mutedTypes),
  quietHours: normalizeQuietHours(prefs.quietHours),
  toasts: prefs.toasts !== false,
});
