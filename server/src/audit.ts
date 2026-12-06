import type { AuthUser } from './auth';
import { query } from './db';

/**
 * Central audit-trail writer. Every privileged data mutation that the product
 * promises to audit (profiles, attendance, …) routes through this helper so the
 * table/action/actor conventions stay identical.
 */
export async function writeAudit(
  actor: AuthUser | undefined,
  tableName: string,
  recordId: string,
  action: 'INSERT' | 'UPDATE' | 'DELETE',
  oldData?: unknown,
  newData?: unknown,
): Promise<void> {
  await query(
    `insert into audit_logs (actor_id, actor_role, actor_org_id, organization_id, table_name, record_id, action, old_data, new_data)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      actor?.id ?? null, actor?.role ?? null, actor?.organizationId ?? null,
      actor?.organizationId ?? null, tableName, recordId, action,
      oldData ? JSON.stringify(oldData) : null, newData ? JSON.stringify(newData) : null,
    ],
  );
}

/**
 * Bound an audit payload: timestamps are noise, and long free-text/selfie
 * paths are truncated so a correction cannot bloat audit_logs unboundedly.
 */
export function auditSnapshot(
  row: Record<string, any> | null | undefined,
): Record<string, any> | null {
  if (!row) return null;
  const copy: Record<string, any> = { ...row };
  delete copy.created;
  delete copy.updated;
  const trim = (key: string, max: number) => {
    if (typeof copy[key] === 'string' && copy[key].length > max) {
      copy[key] = copy[key].slice(0, max) + '…';
    }
  };
  trim('remarks', 1000);
  trim('selfie', 300);
  trim('employee_name', 200);
  return copy;
}
