import { api, apiFetch } from './api';
import { downloadFile } from '../utils/downloadFile';

/**
 * Audit Trail client service.
 *
 * The server exposes a READ-ONLY, org-scoped feed over:
 *   - `<table>_audit` row history (source: 'table'), written by DB triggers
 *   - central `audit_logs` semantic events (source: 'event'): logins, logouts,
 *     password changes/resets, exports, access denials
 *
 * Filtering and pagination are done server-side — the client only builds the
 * query string. There is no write path (the API has no mutation endpoints).
 */

/** Row actions plus the semantic security-event actions. */
export type AuditAction =
  | 'INSERT'
  | 'UPDATE'
  | 'DELETE'
  | 'LOGIN_SUCCESS'
  | 'LOGIN_FAILED'
  | 'LOGIN_LOCKED'
  | 'LOGOUT'
  | 'PASSWORD_CHANGE'
  | 'PASSWORD_RESET'
  | 'EXPORT'
  | 'ACCESS_DENIED';

export type AuditSource = 'table' | 'event';

export interface AuditEntry {
  id: string;
  /** 'table' = row-history trigger row, 'event' = semantic `audit_logs` row. */
  source: AuditSource;
  /** Business table or semantic group ('auth', 'authz', 'audit'). */
  table: string;
  recordId: string;
  action: AuditAction | string;
  actorId: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  changedFields: string[];
  oldData: Record<string, unknown> | null;
  newData: Record<string, unknown> | null;
  occurredAt: string;
  requestId: string | null;
  ip: string | null;
  organizationId: string | null;
}

export interface AuditFilters {
  /** Business table name (validated server-side against the allowlist). */
  tableName?: string;
  action?: string;
  actorId?: string;
  /** Case-insensitive partial match on the actor email. */
  actorEmail?: string;
  /** Partial match on the affected record id. */
  recordId?: string;
  /** ISO timestamp or YYYY-MM-DD (inclusive). */
  from?: string;
  /** ISO timestamp or YYYY-MM-DD (inclusive, whole day). */
  to?: string;
  /** Free-text search across record id, actor, table, changed fields, JSON. */
  search?: string;
  order?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface AuditFeed {
  data: AuditEntry[];
  total: number;
  limit: number;
  offset: number;
  order: 'asc' | 'desc';
}

/** One option in the "Table" filter (audited table or semantic-event group). */
export interface AuditedTableOption {
  table: string;
  label: string;
  count: number;
  source: AuditSource;
}

/** Tables the server records row history for (mirrors server/src/auditTables.ts). */
export const AUDITED_TABLES = [
  'profiles',
  'organizations',
  'attendance',
  'leaves',
  'announcements',
  'notifications',
  'teams',
  'shifts',
  'settings',
  'review_cycles',
  'performance_reviews',
  'location_pings',
] as const;

/** Append only the filters the user actually set (never empty params). */
export function buildAuditQuery(filters: AuditFilters = {}): string {
  const params = new URLSearchParams();
  const set = (key: string, value: string | number | undefined) => {
    if (value === undefined || value === null) return;
    const text = String(value).trim();
    if (text !== '') params.set(key, text);
  };
  set('table', filters.tableName);
  set('action', filters.action);
  set('actorId', filters.actorId);
  set('actorEmail', filters.actorEmail);
  set('recordId', filters.recordId);
  set('from', filters.from);
  set('to', filters.to);
  set('q', filters.search);
  set('order', filters.order);
  set('limit', filters.limit);
  set('offset', filters.offset);
  const query = params.toString();
  return query ? '?' + query : '';
}

export const auditService = {
  /** Fetch one page of the unified audit feed. */
  async getAuditLog(filters: AuditFilters = {}): Promise<AuditFeed> {
    try {
      const feed = await api.get<AuditFeed>('/api/audit' + buildAuditQuery(filters));
      return {
        data: Array.isArray(feed?.data) ? feed.data : [],
        total: Number(feed?.total ?? 0),
        limit: Number(feed?.limit ?? filters.limit ?? 100),
        offset: Number(feed?.offset ?? filters.offset ?? 0),
        order: feed?.order === 'asc' ? 'asc' : 'desc',
      };
    } catch (err: any) {
      console.error('[AuditService] Failed to load the audit trail:', err?.message || err);
      throw new Error('Could not load the audit trail.');
    }
  },

  /** Audited tables + counts for the filter dropdown. */
  async getTables(): Promise<AuditedTableOption[]> {
    try {
      const response = await api.get<{ data: AuditedTableOption[] }>('/api/audit/tables');
      return Array.isArray(response?.data) ? response.data : [];
    } catch (err: any) {
      console.error('[AuditService] Failed to load audited tables:', err?.message || err);
      return [];
    }
  },

  /** Full history of one record, oldest first. */
  async getRecordHistory(tableName: string, recordId: string): Promise<AuditEntry[]> {
    const response = await api.get<{ data: AuditEntry[] }>(
      '/api/audit/record/' + encodeURIComponent(tableName) + '/' + encodeURIComponent(recordId),
    );
    return Array.isArray(response?.data) ? response.data : [];
  },

  /** One entry's detail. */
  async getEntry(id: string): Promise<AuditEntry | null> {
    const response = await api.get<{ data: AuditEntry }>('/api/audit/' + encodeURIComponent(id));
    return response?.data ?? null;
  },

  /**
   * Download the current filtered view as CSV (server-generated, and itself
   * recorded as an EXPORT audit event).
   */
  async exportCsv(filters: AuditFilters = {}): Promise<void> {
    const csv = await apiFetch<string>('/api/audit/export.csv' + buildAuditQuery(filters));
    const stamp = new Date().toISOString().slice(0, 10);
    await downloadFile('audit-trail-' + stamp + '.csv', csv, 'text/csv');
  },
};
