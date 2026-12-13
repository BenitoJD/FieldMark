/**
 * Notification domain rules — pure and dependency-free.
 *
 * Kept separate from `notifications.ts` (which touches PostgreSQL and the SSE
 * hub) so every rule can be unit-tested without a database. Anything that
 * needs the database, Express or `pg` belongs in notifications.ts instead.
 */
import { Buffer } from 'buffer';

// ── enums / allowlists ──────────────────────────────────────────────────────
export const NOTIFICATION_TYPES = [
  'ANNOUNCEMENT',
  'LEAVE',
  'ATTENDANCE',
  'REVIEW',
  'SYSTEM',
  'NEW_REGISTRATION',
  'UPGRADE_REQUEST',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type NotificationPriority = (typeof NOTIFICATION_PRIORITIES)[number];

/** Types used by automatic events when an org has no explicit configuration. */
export const DEFAULT_ENABLED_TYPES: NotificationType[] = [
  'ANNOUNCEMENT', 'LEAVE', 'ATTENDANCE', 'REVIEW', 'SYSTEM',
];

/**
 * Internal client routes a notification may deep-link to. The client passes
 * this value straight to its hash router, so anything else (absolute URLs,
 * javascript:, unknown pages) is rejected at the boundary.
 */
export const NAVIGABLE_PATHS = [
  'dashboard',
  'employees',
  'attendance',
  'attendance-logs',
  'attendance-audit',
  'overtime',
  'leave',
  'announcements',
  'notifications',
  'admin-notifications',
  'audit',
  'performance-review',
  'reports',
  'settings',
  'organization',
  'camera-lab',
  'profile',
] as const;
export type NavigablePath = (typeof NAVIGABLE_PATHS)[number];

const NAVIGABLE_SET = new Set<string>(NAVIGABLE_PATHS);
const HHMM_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

// ── result helper ───────────────────────────────────────────────────────────
export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T>(value: T): ValidationResult<T> => ({ ok: true, value });
const fail = <T>(error: string): ValidationResult<T> => ({ ok: false, error });

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function isNotificationType(value: unknown): value is NotificationType {
  return typeof value === 'string' && (NOTIFICATION_TYPES as readonly string[]).includes(value);
}

export function isNotificationPriority(value: unknown): value is NotificationPriority {
  return typeof value === 'string' && (NOTIFICATION_PRIORITIES as readonly string[]).includes(value);
}

export function validateType(raw: unknown): ValidationResult<NotificationType> {
  if (isNotificationType(raw)) return ok(raw);
  return fail('type must be one of: ' + NOTIFICATION_TYPES.join(', '));
}

export function validatePriority(raw: unknown): ValidationResult<NotificationPriority> {
  if (raw === undefined || raw === null || raw === '') return ok('NORMAL');
  if (isNotificationPriority(raw)) return ok(raw);
  return fail('priority must be one of: ' + NOTIFICATION_PRIORITIES.join(', '));
}

// ── deep links ──────────────────────────────────────────────────────────────
/**
 * Normalise a notification action URL to a bare internal route
 * ('overtime'), accepting '#/overtime', '/overtime' and 'overtime'.
 * Empty/absent → null. Anything outside NAVIGABLE_PATHS is an error.
 */
export function validateActionUrl(raw: unknown): ValidationResult<string | null> {
  if (raw === undefined || raw === null) return ok(null);
  if (typeof raw !== 'string') return fail('action_url must be a string');
  let value = raw.trim();
  if (value === '') return ok(null);
  if (value.length > 200) return fail('action_url is too long');
  // Strip the hash-router prefixes the UI may use in links.
  value = value.replace(/^#/, '').replace(/^\/+/, '').replace(/\/+$/, '');
  // Query strings are not part of the route allowlist.
  if (value.includes('?') || value.includes('#')) return fail('action_url must not contain a query or hash');
  if (!NAVIGABLE_SET.has(value)) {
    return fail('action_url must be one of the in-app routes: ' + [...NAVIGABLE_SET].join(', '));
  }
  return ok(value);
}

// ── preferences ─────────────────────────────────────────────────────────────
export type QuietHours = { start: string; end: string };
/** null = inherit the organization setting; false = explicitly disabled. */
export type QuietHoursPreference = QuietHours | null | false;

export interface NotificationPreferences {
  mutedTypes: NotificationType[];
  quietHours: QuietHoursPreference;
  toasts: boolean;
}

export function defaultPreferences(): NotificationPreferences {
  return { mutedTypes: [], quietHours: null, toasts: true };
}

export function parseQuietHours(raw: unknown): ValidationResult<QuietHoursPreference> {
  if (raw === undefined || raw === null) return ok(null);
  if (raw === false) return ok(false);
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('quietHours must be null, false, or { start, end }');
  }
  const start = (raw as Record<string, unknown>).start;
  const end = (raw as Record<string, unknown>).end;
  if (typeof start !== 'string' || !HHMM_RE.test(start)) {
    return fail('quietHours.start must be a time formatted HH:MM');
  }
  if (typeof end !== 'string' || !HHMM_RE.test(end)) {
    return fail('quietHours.end must be a time formatted HH:MM');
  }
  return ok({ start, end });
}

/**
 * Validate + normalise user notification preferences.
 * Unknown fields (including the legacy emailDigestFrequency) are dropped.
 */
export function validatePreferences(
  raw: unknown,
  options: { strict?: boolean } = {},
): { prefs: NotificationPreferences; errors: string[] } {
  const strict = options.strict !== false;
  const errors: string[] = [];
  const prefs = defaultPreferences();
  if (raw === undefined || raw === null) return { prefs, errors };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    if (strict) errors.push('preferences must be an object');
    return { prefs, errors };
  }
  const source = raw as Record<string, unknown>;

  if (source.mutedTypes !== undefined) {
    if (!Array.isArray(source.mutedTypes)) {
      if (strict) errors.push('mutedTypes must be an array');
    } else {
      const seen = new Set<string>();
      for (const entry of source.mutedTypes) {
        if (!isNotificationType(entry)) {
          if (strict) errors.push('mutedTypes contains an invalid type: ' + String(entry));
          continue;
        }
        if (!seen.has(entry)) {
          seen.add(entry);
          prefs.mutedTypes.push(entry);
        }
      }
    }
  }

  if (source.quietHours !== undefined) {
    const parsed = parseQuietHours(source.quietHours);
    if (parsed.ok) prefs.quietHours = parsed.value;
    else if (strict) errors.push(parsed.error);
  }

  if (source.toasts !== undefined) {
    if (typeof source.toasts === 'boolean') prefs.toasts = source.toasts;
    else if (strict) errors.push('toasts must be a boolean');
  }

  return { prefs, errors };
}

/** Tolerant read of stored preferences — invalid/legacy fields fall back. */
export function normalizePreferences(raw: unknown): NotificationPreferences {
  return validatePreferences(raw, { strict: false }).prefs;
}

// ── organization notification config ────────────────────────────────────────
export interface OrgNotificationConfig {
  enabledTypes: NotificationType[];
  quietHours: QuietHours | null;
}

export function defaultOrgNotificationConfig(): OrgNotificationConfig {
  return { enabledTypes: [...DEFAULT_ENABLED_TYPES], quietHours: null };
}

/**
 * Normalise the stored notification_config value.
 *  - missing enabledTypes → defaults (legacy rows keep working)
 *  - explicit [] → nothing enabled (an admin can deliberately switch all off)
 *  - invalid types are dropped
 *  - legacy emailDigestFrequency/quietHours* keys are ignored
 */
export function normalizeOrgConfig(raw: unknown): OrgNotificationConfig {
  const base = defaultOrgNotificationConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const source = raw as Record<string, unknown>;
  let enabledTypes: NotificationType[] = base.enabledTypes;
  if (Array.isArray(source.enabledTypes)) {
    const seen = new Set<string>();
    enabledTypes = [];
    for (const entry of source.enabledTypes) {
      if (isNotificationType(entry) && !seen.has(entry)) {
        seen.add(entry);
        enabledTypes.push(entry);
      }
    }
    // A non-empty list where NOTHING is a valid type silently switched every
    // automatic notification off. An intentional empty list stays allowed.
    if (enabledTypes.length === 0 && source.enabledTypes.length > 0) {
      console.warn(
        '[notifications] notification_config.enabledTypes contained no valid type (' +
          source.enabledTypes.length +
          ' entries) — falling back to the defaults instead of muting everything',
      );
      enabledTypes = base.enabledTypes;
    }
  }
  let quietHours: QuietHours | null = null;
  if (source.quietHours && typeof source.quietHours === 'object' && !Array.isArray(source.quietHours)) {
    const parsed = parseQuietHours(source.quietHours);
    if (parsed.ok && parsed.value) quietHours = parsed.value;
  }
  return { enabledTypes, quietHours };
}

export function isTypeEnabled(config: OrgNotificationConfig, type: NotificationType): boolean {
  return config.enabledTypes.includes(type);
}

/** Canonical value written back to settings.notification_config. */
export function serializeOrgConfig(config: OrgNotificationConfig): string {
  return JSON.stringify({ enabledTypes: config.enabledTypes, quietHours: config.quietHours });
}

// ── quiet hours ─────────────────────────────────────────────────────────────
/** Resolve the effective quiet-hours window (user override or org default). */
export function resolveQuietHours(
  prefs: NotificationPreferences,
  org: OrgNotificationConfig,
): QuietHours | null {
  if (prefs.quietHours === false) return null;
  if (prefs.quietHours === null) return org.quietHours;
  return prefs.quietHours;
}

/** True when HH:MM is inside the window (supports windows crossing midnight). */
export function isWithinQuietHours(hours: QuietHours | null, minutesOfDay: number): boolean {
  if (!hours) return false;
  if (!Number.isFinite(minutesOfDay)) return false;
  const toMinutes = (value: string): number => {
    const [h, m] = value.split(':').map(Number);
    return h * 60 + m;
  };
  const start = toMinutes(hours.start);
  const end = toMinutes(hours.end);
  // start === end would silently mean "all day" or "never" depending on the
  // comparison; treat it as disabled instead of surprising the user.
  if (start === end) return false;
  const minute = ((Math.floor(minutesOfDay) % 1440) + 1440) % 1440;
  if (start < end) return minute >= start && minute < end;
  return minute >= start || minute < end;
}

/**
 * Should a live notification be delivered silently (no toast)?
 * URGENT always interrupts; everything else respects quiet hours.
 */
export function shouldSilence(
  priority: NotificationPriority,
  quietHours: QuietHours | null,
  minutesOfDay: number,
): boolean {
  if (priority === 'URGENT') return false;
  return isWithinQuietHours(quietHours, minutesOfDay);
}

// ── search / cursor ─────────────────────────────────────────────────────────
export function validateSearchQuery(raw: unknown): ValidationResult<string | null> {
  if (raw === undefined || raw === null) return ok(null);
  if (typeof raw !== 'string') return fail('q must be a string');
  const value = raw.trim();
  if (value === '') return ok(null);
  if (value.length > 100) return fail('q must be at most 100 characters');
  return ok(value);
}

/** Escape a user query for a LIKE/ILIKE pattern (backslash is the escape char). */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => '\\' + match);
}

/**
 * Cursor = base64url("<created ISO>|<uuid>"). Keeps pagination stable when new
 * rows arrive between pages (unlike offset pagination).
 */
export function encodeCursor(created: string | Date, id: string): string {
  const iso = created instanceof Date ? created.toISOString() : new Date(created).toISOString();
  return Buffer.from(iso + '|' + id, 'utf8').toString('base64url');
}

/** Encode a cursor from a DB-precision timestamp string (microseconds kept). */
export function encodeCursorTimestamp(createdAt: string, id: string): string {
  return Buffer.from(createdAt + '|' + id, 'utf8').toString('base64url');
}

export function decodeCursor(raw: unknown): { createdAt: string; id: string } | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 200) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(raw, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const separator = decoded.indexOf('|');
  if (separator <= 0) return null;
  const createdAt = decoded.slice(0, separator);
  const id = decoded.slice(separator + 1);
  if (!UUID_RE.test(id)) return null;
  if (!ISO_RE.test(createdAt)) return null;
  const parsed = new Date(createdAt);
  if (Number.isNaN(parsed.getTime())) return null;
  return { createdAt, id };
}

// ── dedupe ──────────────────────────────────────────────────────────────────
const MAX_DEDUPE_KEY_LENGTH = 200;
/**
 * Build a stable dedupe key for event notifications. The unique index is
 * (organization_id, user_id, dedupe_key), so callers only pass the
 * event-specific part (e.g. "overtime-pending:<attendanceId>").
 */
export function buildDedupeKey(...parts: Array<string | number | null | undefined>): string | null {
  const clean = parts
    .filter((part): part is string | number => part !== null && part !== undefined)
    .map((part) => String(part).trim())
    .filter((part) => part.length > 0);
  if (clean.length === 0) return null;
  return clean.join(':').slice(0, MAX_DEDUPE_KEY_LENGTH);
}

/** Human-friendly date label used by event notification messages. */
export function formatNotificationDate(value: string): string {
  const date = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
}
