import { api } from './api';
import { employeeService } from './employee.service';

// Reads the database audit trail written by the server on every write.
//
// The server scopes the log by organization (SUPER_ADMIN aside) and gates it to
// ADMIN/HR. There is no write path here on purpose — audit history cannot be
// altered through the API by anyone.

export type AuditAction = 'INSERT' | 'UPDATE' | 'DELETE';

export interface AuditEntry {
  id: string;
  occurredAt: string;
  actorId: string | null;
  actorName: string;
  actorRole: string;
  organizationId: string | null;
  organizationName: string;
  tableName: string;
  recordId: string;
  action: AuditAction;
  changedFields: string[];
  oldData: Record<string, unknown> | null;
  newData: Record<string, unknown> | null;
}

export interface AuditFilters {
  organizationId?: string;
  tableName?: string;
  action?: AuditAction;
  actorId?: string;
  /** ISO date; entries on or after this instant. */
  since?: string;
  search?: string;
  limit?: number;
}

/** Tables the server records changes for. */
export const AUDITED_TABLES = [
  'leaves',
  'attendance',
  'profiles',
  'organizations',
  'settings',
] as const;

// Actor names resolve against the directory once per page load, not per row.
let actorNamesPromise: Promise<Map<string, string>> | null = null;

function loadActorNames(): Promise<Map<string, string>> {
  if (!actorNamesPromise) {
    actorNamesPromise = employeeService
      .getEmployees()
      .then(emps => new Map(emps.map(e => [e.id, e.name])))
      .catch(() => new Map<string, string>());
  }
  return actorNamesPromise;
}

// The log is scoped to the caller's organization — resolve its display name once.
async function loadOrgName(): Promise<string> {
  try {
    const data = await api.get<{ organization: any }>('/api/auth/me');
    return data?.organization?.name || 'Unknown';
  } catch { return 'Unknown'; }
}

export const auditService = {
  async getAuditLog(filters: AuditFilters = {}): Promise<AuditEntry[]> {
    const limit = filters.limit ?? 200;

    let rows: any[];
    try {
      const { data } = await api.get<{ data: any[] }>(`/api/audit?limit=${limit}`);
      rows = data ?? [];
    } catch (e: any) {
      console.error('[AuditService] Failed to load audit log:', e?.message || e);
      throw new Error('Could not load the audit log.');
    }

    if (rows.length === 0) return [];

    const [actorMap, orgName] = await Promise.all([loadActorNames(), loadOrgName()]);

    const entries: AuditEntry[] = rows.map((r: any) => ({
      id: r.id,
      occurredAt: r.occurred_at,
      actorId: r.actor_id,
      // A null actor means the write came from a server-side automation —
      // real, and worth naming plainly.
      actorName: r.actor_id
        ? (actorMap.get(r.actor_id) ?? 'Deleted user')
        : 'System / automated job',
      actorRole: r.actor_role || 'UNKNOWN',
      organizationId: r.organization_id,
      organizationName: r.organization_id ? orgName : '—',
      tableName: r.table_name,
      recordId: r.record_id,
      action: r.action,
      changedFields: r.changed_fields ?? [],
      oldData: r.old_data,
      newData: r.new_data,
    }));

    // The /api/audit endpoint only takes ?limit — the remaining filters are
    // applied client-side over the (bounded) page.
    let filtered = entries;
    if (filters.organizationId) filtered = filtered.filter(e => e.organizationId === filters.organizationId);
    if (filters.tableName)      filtered = filtered.filter(e => e.tableName === filters.tableName);
    if (filters.action)         filtered = filtered.filter(e => e.action === filters.action);
    if (filters.actorId)        filtered = filtered.filter(e => e.actorId === filters.actorId);
    if (filters.since)          filtered = filtered.filter(e => e.occurredAt >= filters.since!);

    if (!filters.search?.trim()) return filtered;

    // Client-side text match across the fields a person would actually search.
    const needle = filters.search.trim().toLowerCase();
    return filtered.filter(e =>
      e.actorName.toLowerCase().includes(needle) ||
      e.organizationName.toLowerCase().includes(needle) ||
      e.tableName.toLowerCase().includes(needle) ||
      e.recordId.toLowerCase().includes(needle) ||
      e.changedFields.some(f => f.toLowerCase().includes(needle)) ||
      JSON.stringify(e.newData ?? {}).toLowerCase().includes(needle),
    );
  },

  /** Full history for one record, oldest first — the "what happened to this leave" view. */
  async getRecordHistory(tableName: string, recordId: string): Promise<AuditEntry[]> {
    const entries = await auditService.getAuditLog({ tableName, limit: 500 });
    return entries.filter(e => e.recordId === recordId).reverse();
  },
};
