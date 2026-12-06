/**
 * The business tables that own a dedicated `<table>_audit` row-history table.
 *
 * Keep this list in sync with the CREATE TABLE / CREATE TRIGGER block at the
 * bottom of server/src/db/init.sql (the DB is the source of truth; this list is
 * the runtime allowlist used by the audit API, the CSV export and retention).
 * The audit API only ever interpolates table names taken from this list, so a
 * caller-supplied string can never reach SQL as an identifier.
 */
export interface AuditedTableDef {
  /** Physical table name (also the `<table>_audit` prefix). */
  table: string;
  /** Human label used by the Audit Trail filter UI. */
  label: string;
}

export const AUDITED_TABLES: readonly AuditedTableDef[] = [
  { table: 'profiles', label: 'Employees' },
  { table: 'organizations', label: 'Organization' },
  { table: 'attendance', label: 'Attendance' },
  { table: 'leaves', label: 'Leave Requests' },
  { table: 'announcements', label: 'Announcements' },
  { table: 'notifications', label: 'Notifications' },
  { table: 'teams', label: 'Teams' },
  { table: 'shifts', label: 'Shifts' },
  { table: 'settings', label: 'Settings' },
  { table: 'review_cycles', label: 'Review Cycles' },
  { table: 'performance_reviews', label: 'Performance Reviews' },
  { table: 'location_pings', label: 'Location Pings' },
];

export const AUDITED_TABLE_NAMES: ReadonlySet<string> = new Set(
  AUDITED_TABLES.map((t) => t.table),
);

export const AUDITED_TABLE_LABELS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(AUDITED_TABLES.map((t) => [t.table, t.label])),
);

/** Row actions recorded by the per-table triggers. */
export const ROW_ACTIONS = ['INSERT', 'UPDATE', 'DELETE'] as const;

/**
 * Semantic events written explicitly to the central `audit_logs` table
 * (security/auth/export events that are not a single row mutation).
 * MUST match the action CHECK constraint in init.sql.
 */
export const SEMANTIC_ACTIONS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'LOGIN_SUCCESS',
  'LOGIN_FAILED',
  'LOGIN_LOCKED',
  'LOGOUT',
  'PASSWORD_CHANGE',
  'PASSWORD_RESET',
  'EXPORT',
  'ACCESS_DENIED',
] as const;

export type AuditAction = (typeof SEMANTIC_ACTIONS)[number];

/** `audit_logs.table_name` values used by semantic events, with UI labels. */
export const EVENT_TABLE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  auth: 'Security events',
  authz: 'Access control',
  audit: 'Audit exports',
});
