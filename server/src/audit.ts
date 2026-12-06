import type { Request } from 'express';
import type { AuthUser } from './auth';
import { getAuditContext, getOrgId, query } from './db';
import type { AuditAction } from './auditTables';

/**
 * Audit writers.
 *
 *  - Per-table row history is written by PostgreSQL triggers (see
 *    server/src/db/init.sql) and needs no application code: the trigger reads
 *    the actor from the request-scoped settings applied in db.ts.
 *  - This module writes the CENTRAL `audit_logs` semantic events (logins,
 *    logouts, password changes, exports, access denials) — things that are not
 *    one row mutation — and keeps the legacy `writeAudit` helper used by older
 *    code paths.
 *
 * Nothing here ever stores a password, token or selfie payload: payloads go
 * through sanitizeAuditPayload().
 */

/** Request metadata captured on audit rows. */
export interface AuditRequestMeta {
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
}

/** Read request id / IP / user agent from an Express request (never throws). */
export function auditRequestMeta(req: Request | null | undefined): AuditRequestMeta {
  if (!req) return { requestId: null, ip: null, userAgent: null };
  const anyReq = req as Request & { requestId?: string; id?: string };
  const agentHeader = req.headers?.['user-agent'];
  const requestId =
    (typeof anyReq.requestId === 'string' && anyReq.requestId)
      ? anyReq.requestId
      : (typeof anyReq.id === 'string' && anyReq.id ? anyReq.id : null);
  return {
    requestId,
    ip: req.ip ?? null,
    userAgent: typeof agentHeader === 'string' ? agentHeader.slice(0, 500) : null,
  };
}

export interface AuditEventInput {
  action: AuditAction | string;
  /** `audit_logs.table_name` — 'auth', 'authz', 'audit' or a business table. */
  table?: string | null;
  recordId?: string | null;
  actorId?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  organizationId?: string | null;
  /** Stored as new_data. Sanitised before insert. */
  details?: unknown;
  /** Optional previous value (rare for semantic events). */
  oldData?: unknown;
  changedFields?: string[] | null;
  req?: Request | null;
}

// ── payload safety ─────────────────────────────────────────────────────────
const SECRET_KEY_RE = /(pass(word|wd)?|secret|token|authorization|credential|api[_-]?key|session_id)/i;
const MAX_TEXT_LENGTH = 2000;
const MAX_PAYLOAD_BYTES = 65_536;

/**
 * Bound an audit payload: redact credential-looking keys, truncate long text
 * (selfie/base64, remarks) and cap the serialized size so audit tables can
 * never be used as a storage amplifier.
 */
export function sanitizeAuditPayload(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    return value.length > MAX_TEXT_LENGTH
      ? value.slice(0, MAX_TEXT_LENGTH) + '...[truncated]'
      : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (depth > 4) return '[truncated]';
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizeAuditPayload(item, depth + 1));
  }
  if (typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      out[key] = SECRET_KEY_RE.test(key)
        ? '[redacted]'
        : sanitizeAuditPayload(source[key], depth + 1);
    }
    try {
      if (JSON.stringify(out).length > MAX_PAYLOAD_BYTES) {
        return { _truncated: true, _reason: 'payload_exceeds_64kb' };
      }
    } catch {
      return { _truncated: true, _reason: 'unserializable_payload' };
    }
    return out;
  }
  return String(value).slice(0, MAX_TEXT_LENGTH);
}

/** The single company's organization id, or null (seed-less/readiness edge). */
async function defaultOrganizationId(): Promise<string | null> {
  try {
    return await getOrgId();
  } catch {
    return null;
  }
}

/**
 * Write one semantic audit event to the central audit_logs table.
 * Awaited when the caller needs the row before responding (login/logout);
 * use recordAuditEvent() for fire-and-forget paths.
 */
export async function writeAuditEvent(event: AuditEventInput): Promise<void> {
  const context = getAuditContext();
  const meta = auditRequestMeta(event.req);
  const requestId = meta.requestId ?? context?.requestId ?? null;
  const ip = meta.ip ?? context?.ip ?? null;
  const userAgent = meta.userAgent ?? context?.userAgent ?? null;
  const actorId = event.actorId ?? context?.actorId ?? null;
  const actorEmail = event.actorEmail ?? context?.actorEmail ?? null;
  const actorRole = event.actorRole ?? context?.actorRole ?? null;
  const organizationId =
    event.organizationId !== undefined
      ? event.organizationId
      : context?.organizationId ?? (await defaultOrganizationId());

  await query(
    `insert into audit_logs
       (actor_id, actor_email, actor_role, actor_org_id, organization_id,
        table_name, record_id, action, changed_fields, old_data, new_data,
        request_id, ip, user_agent)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      actorId,
      actorEmail,
      actorRole,
      organizationId,
      organizationId,
      event.table ?? 'system',
      event.recordId ?? 'system',
      String(event.action),
      event.changedFields ?? null,
      event.oldData !== undefined && event.oldData !== null
        ? JSON.stringify(sanitizeAuditPayload(event.oldData))
        : null,
      event.details !== undefined && event.details !== null
        ? JSON.stringify(sanitizeAuditPayload(event.details))
        : null,
      requestId,
      ip,
      userAgent,
    ],
  );
}

/**
 * Fire-and-forget audit event. Auditing must never break the request that is
 * being audited (a transient DB hiccup is logged, the action still succeeds).
 */
export function recordAuditEvent(event: AuditEventInput): void {
  void writeAuditEvent(event).catch((err) => {
    console.warn(
      '[audit] failed to record ' + String(event.action) + ' event: ' +
      (err instanceof Error ? err.message : String(err)),
    );
  });
}

/**
 * Legacy central row-change writer (pre-trigger code path).
 * @deprecated Per-table triggers now record every row change in
 * `<table>_audit`; new code should not call this (it would duplicate the row).
 */
export async function writeAudit(
  actor: AuthUser | undefined,
  tableName: string,
  recordId: string,
  action: 'INSERT' | 'UPDATE' | 'DELETE',
  oldData?: unknown,
  newData?: unknown,
): Promise<void> {
  await writeAuditEvent({
    action,
    table: tableName,
    recordId,
    actorId: actor?.id ?? null,
    actorEmail: actor?.email ?? null,
    actorRole: actor?.role ?? null,
    organizationId: actor?.organizationId ?? null,
    details: newData ?? null,
    oldData: oldData ?? null,
  });
}

/**
 * Bound an audit payload (legacy row writer): timestamps are noise, and long
 * free-text/selfie paths are truncated so a correction cannot bloat audit data
 * unboundedly. Kept for backwards compatibility with existing call sites.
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
