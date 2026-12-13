import { Router } from 'express';
import { getOrgId, query } from '../db';
import { ADMIN_OR_HR, requireAuth, requireRole } from '../auth';
import { asyncHandler, badRequest, getOrgTimeZone, notFound, parseIntegerQuery } from '../util';
import {
  AUDITED_TABLES,
  AUDITED_TABLE_LABELS,
  AUDITED_TABLE_NAMES,
  EVENT_TABLE_LABELS,
  SEMANTIC_ACTIONS,
} from '../auditTables';
import { writeAuditEvent } from '../audit';

/**
 * Audit Trail API — READ-ONLY.
 *
 * There is deliberately no POST/PATCH/PUT/DELETE route in this file, and the
 * HTTP method map in index.ts only allows GET on these paths: nobody can edit
 * audit history through the API. Rows are written exclusively by:
 *   - the per-table AFTER triggers (INSERT/UPDATE/DELETE row history), and
 *   - writeAuditEvent() for semantic security events.
 *
 * Every table name that reaches SQL comes from the fixed AUDITED_TABLES
 * allowlist — a client-supplied table is validated against that Set first, so
 * dynamic table names can never be injected.
 */
const router = Router();
router.use(requireAuth, requireRole(...ADMIN_OR_HR));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const CSV_MAX_ROWS = 10_000;
const RECORD_HISTORY_MAX = 500;

type QueryParams = Record<string, unknown>;

interface AuditEntry {
  id: string;
  source: 'table' | 'event';
  table: string;
  recordId: string;
  action: string;
  actorId: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  changedFields: string[];
  oldData: unknown;
  newData: unknown;
  occurredAt: string;
  requestId: string | null;
  ip: string | null;
  organizationId: string | null;
}

// ── query helpers ──────────────────────────────────────────────────────────
function optionalString(raw: unknown, field: string, max = 500): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw badRequest(field + ' must be a text value');
  const value = raw.trim();
  if (value === '') return null;
  if (value.length > max) throw badRequest(field + ' is too long');
  return value;
}

/** Escape LIKE wildcards so a user's "%"/"_" search is a literal search. */
function likePattern(term: string): string {
  return '%' + term.replace(/[\\%_]/g, (match) => '\\' + match) + '%';
}

/** SQL literal for a table name that has already passed the allowlist. */
function tableLiteral(table: string): string {
  return "'" + table.replace(/'/g, "''") + "'";
}

/**
 * Accept a full ISO timestamp or a YYYY-MM-DD calendar date.
 *
 * A date-only value is a CALENDAR day in the organization's timezone (every
 * other date key in this product is), not UTC: resolving it as 00:00Z excluded
 * the first 5h30m of the day for an IST organization, and "to" included the
 * next morning.
 */
function parseDateParam(
  raw: unknown,
  field: string,
  endOfDay: boolean,
  timeZone = 'UTC',
): string | null {
  const value = optionalString(raw, field, 40);
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const wall = value + (endOfDay ? 'T23:59:59.999' : 'T00:00:00.000');
    return zonedWallClockToIso(wall, timeZone);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw badRequest(field + ' must be a valid date/time');
  return parsed.toISOString();
}

/**
 * Convert a YYYY-MM-DDTHH:mm:ss.sss wall clock in the given IANA zone to a
 * UTC ISO instant (iterative offset resolution, DST-safe).
 */
export function zonedWallClockToIso(wall: string, timeZone: string): string {
  const naive = new Date(wall + 'Z');
  if (Number.isNaN(naive.getTime())) throw badRequest('Invalid date/time');
  const target = naive.getTime();
  const partsOf = (ms: number): number => {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
    const parts = fmt.formatToParts(new Date(ms));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  };
  let guess = target;
  for (let i = 0; i < 3; i += 1) {
    const delta = target - partsOf(guess);
    if (delta === 0) break;
    guess += delta;
  }
  return new Date(guess).toISOString();
}

interface WhereTemplate {
  /** SQL condition template with __ACTION__ and __TABLE__ placeholders. */
  template: string;
  params: unknown[];
}

/**
 * Build the shared WHERE clause once. Each UNION arm substitutes
 * __ACTION__/__TABLE__ with its own column/literal expression (all arms expose
 * the same $n parameter positions, so the parameter list is built only once).
 */
function buildWhereTemplate(
  queryParams: QueryParams,
  orgId: string,
  /** Organization timezone for date-only filters (see parseDateParam). */
  timeZone = 'UTC',
): WhereTemplate {
  const params: unknown[] = [orgId];
  const conditions: string[] = ['organization_id = $1'];
  const push = (value: unknown): number => {
    params.push(value);
    return params.length;
  };

  const table = optionalString(queryParams.table, 'table', 64);
  if (table) {
    // Table names used as SQL *identifiers* come exclusively from the fixed
    // AUDITED_TABLES allowlist (see allArms). This value is only ever a bound
    // parameter, so semantic-event groups ('auth', 'authz', 'audit', …) can be
    // filtered too; it is still restricted to identifier shape.
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(table)) {
      throw badRequest('table must be a valid table name');
    }
    conditions.push('__TABLE__ = $' + push(table));
  }

  const action = optionalString(queryParams.action, 'action', 40);
  if (action) {
    if (!(SEMANTIC_ACTIONS as readonly string[]).includes(action)) {
      throw badRequest('action must be one of: ' + SEMANTIC_ACTIONS.join(', '));
    }
    conditions.push('__ACTION__ = $' + push(action));
  }

  const actorId = optionalString(queryParams.actorId, 'actorId', 64);
  if (actorId) {
    if (!UUID_RE.test(actorId)) throw badRequest('actorId must be a UUID');
    conditions.push('actor_id = $' + push(actorId) + '::uuid');
  }

  const actorEmail = optionalString(queryParams.actorEmail, 'actorEmail', 254);
  if (actorEmail) {
    conditions.push("coalesce(actor_email, '') ilike $" + push(likePattern(actorEmail)));
  }

  const recordId = optionalString(queryParams.recordId, 'recordId', 200);
  if (recordId) {
    conditions.push('record_id ilike $' + push(likePattern(recordId)));
  }

  const from = parseDateParam(queryParams.from, 'from', false, timeZone);
  if (from) conditions.push('occurred_at >= $' + push(from) + '::timestamptz');

  const to = parseDateParam(queryParams.to, 'to', true, timeZone);
  if (to) conditions.push('occurred_at <= $' + push(to) + '::timestamptz');

  const search = optionalString(queryParams.q, 'q', 300);
  if (search) {
    const p = push(likePattern(search));
    conditions.push(
      '(record_id ilike $' + p +
      " or coalesce(actor_email, '') ilike $" + p +
      " or coalesce(actor_role, '') ilike $" + p +
      ' or __TABLE__ ilike $' + p +
      " or coalesce(array_to_string(changed_fields, ' '), '') ilike $" + p +
      ' or coalesce(old_data::text, \'\') ilike $' + p +
      ' or coalesce(new_data::text, \'\') ilike $' + p + ')',
    );
  }

  return { template: conditions.join(' and '), params };
}

const FEED_COLUMNS =
  'source, table_name, id, record_id, action, actor_id, actor_email, actor_role, ' +
  'changed_fields, old_data, new_data, occurred_at, request_id, ip, organization_id';

/** One UNION arm per audited table (__TABLE__ is that table's literal name). */
function tableArm(table: string, template: string): string {
  const where = template
    .replace(/__ACTION__/g, 'operation')
    .replace(/__TABLE__/g, tableLiteral(table));
  return (
    "select 'table'::text as source, " + tableLiteral(table) + '::text as table_name, ' +
    'id, record_id, operation as action, actor_id, actor_email, actor_role, ' +
    'changed_fields, old_data, new_data, occurred_at, request_id, ip, organization_id ' +
    'from ' + table + '_audit where ' + where
  );
}

/** The central audit_logs arm (semantic events + legacy row-change rows). */
function eventArm(template: string): string {
  const where = template
    .replace(/__ACTION__/g, 'action')
    .replace(/__TABLE__/g, 'table_name');
  return (
    "select 'event'::text as source, table_name, id, record_id, action, actor_id, " +
    'actor_email, actor_role, changed_fields, old_data, new_data, occurred_at, ' +
    'request_id, ip, organization_id from audit_logs where ' + where
  );
}

function allArms(template: string): string[] {
  return [...AUDITED_TABLES.map((def) => tableArm(def.table, template)), eventArm(template)];
}

function toEntry(row: Record<string, any>): AuditEntry {
  return {
    id: row.id,
    source: row.source === 'event' ? 'event' : 'table',
    table: row.table_name,
    recordId: row.record_id,
    action: row.action,
    actorId: row.actor_id ?? null,
    actorEmail: row.actor_email ?? null,
    actorRole: row.actor_role ?? null,
    changedFields: Array.isArray(row.changed_fields) ? row.changed_fields : [],
    oldData: row.old_data ?? null,
    newData: row.new_data ?? null,
    occurredAt: row.occurred_at instanceof Date ? row.occurred_at.toISOString() : String(row.occurred_at),
    requestId: row.request_id ?? null,
    ip: row.ip ?? null,
    organizationId: row.organization_id ?? null,
  };
}

interface FeedQuery {
  order: 'asc' | 'desc';
  limit: number;
  offset: number;
}

function parseFeedQuery(queryParams: QueryParams): FeedQuery {
  const orderRaw = optionalString(queryParams.order, 'order', 10);
  if (orderRaw && orderRaw !== 'asc' && orderRaw !== 'desc') {
    throw badRequest('order must be asc or desc');
  }
  return {
    order: orderRaw === 'asc' ? 'asc' : 'desc',
    limit: parseIntegerQuery(queryParams.limit, 'limit', DEFAULT_LIMIT, 1, MAX_LIMIT),
    offset: parseIntegerQuery(queryParams.offset, 'offset', 0, 0, 10_000_000),
  };
}

async function runFeed(queryParams: QueryParams, orgId: string): Promise<{
  rows: AuditEntry[];
  total: number;
  limit: number;
  offset: number;
  order: 'asc' | 'desc';
}> {
  const { order, limit, offset } = parseFeedQuery(queryParams);
  const orgTimeZone = await getOrgTimeZone(orgId);
  const { template, params } = buildWhereTemplate(queryParams, orgId, orgTimeZone);
  const arms = allArms(template);
  const union = arms.join('\n  union all\n');
  const dir = order === 'asc' ? 'asc' : 'desc';

  const countValues = [...params];
  const feedValues = [...params, limit, offset];
  const [countResult, rowsResult] = await Promise.all([
    query<{ total: string }>('select count(*)::bigint as total from (' + union + ') feed', countValues),
    query(
      'select ' + FEED_COLUMNS + ' from (' + union + ') feed ' +
      'order by occurred_at ' + dir + ', id ' + dir +
      ' limit $' + (params.length + 1) + ' offset $' + (params.length + 2),
      feedValues,
    ),
  ]);
  return {
    rows: rowsResult.rows.map(toEntry),
    total: Number(countResult.rows[0]?.total ?? 0),
    limit,
    offset,
    order,
  };
}

// ── CSV helpers ────────────────────────────────────────────────────────────
/**
 * Excel-safe CSV cell: quote everything, double embedded quotes, and prefix a
 * formula-looking value with a single quote (OWASP CSV injection).
 */
function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function buildCsv(rows: AuditEntry[]): string {
  const header = ['Timestamp', 'Actor', 'Role', 'Action', 'Table', 'Record', 'Changed fields', 'Old data', 'New data'];
  const lines = [header.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push([
      row.occurredAt,
      row.actorEmail || row.actorId || 'System',
      row.actorRole || '',
      row.action,
      row.table,
      row.recordId,
      row.changedFields.join(', '),
      row.oldData ? JSON.stringify(row.oldData) : '',
      row.newData ? JSON.stringify(row.newData) : '',
    ].map(csvCell).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

// ── routes ─────────────────────────────────────────────────────────────────

/**
 * GET /api/audit/tables — audited tables + semantic-event groups with counts.
 * Powers the "Table" filter in the UI.
 */
router.get('/tables', asyncHandler(async (_req, res) => {
  const orgId = await getOrgId();
  const tables = await Promise.all(AUDITED_TABLES.map(async (def) => {
    const { rows } = await query<{ count: number }>(
      'select count(*)::int as count from ' + def.table + '_audit where organization_id = $1',
      [orgId],
    );
    return { table: def.table, label: def.label, count: rows[0]?.count ?? 0, source: 'table' as const };
  }));
  const { rows: eventRows } = await query<{ table_name: string; count: number }>(
    `select table_name, count(*)::int as count from audit_logs
      where organization_id = $1 group by table_name order by count desc`,
    [orgId],
  );
  const events = eventRows
    // Tables that own a row-history mirror are already listed above; their
    // semantic events remain visible through the action/table filters.
    .filter((row) => !AUDITED_TABLE_NAMES.has(row.table_name))
    .map((row) => ({
      table: row.table_name,
      label: EVENT_TABLE_LABELS[row.table_name] ?? AUDITED_TABLE_LABELS[row.table_name] ?? 'Security events',
      count: row.count,
      source: 'event' as const,
    }));
  res.json({ data: [...events, ...tables] });
}));

/**
 * GET /api/audit — unified, org-scoped, filterable feed.
 * Query: table, action, actorId, actorEmail, recordId, from, to, q, order,
 *        limit (1-500, default 100), offset.
 */
router.get('/', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const result = await runFeed(req.query as QueryParams, orgId);
  res.json({
    data: result.rows,
    total: result.total,
    limit: result.limit,
    offset: result.offset,
    order: result.order,
  });
}));

/**
 * GET /api/audit/export.csv — the same filters as the feed, exported as CSV.
 * The export itself is an audited event (EXPORT).
 */
router.get('/export.csv', asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const orgTimeZone = await getOrgTimeZone(orgId);
  const { template, params } = buildWhereTemplate(req.query as QueryParams, orgId, orgTimeZone);
  const union = allArms(template).join('\n  union all\n');
  const { rows } = await query(
    'select ' + FEED_COLUMNS + ' from (' + union + ') feed ' +
    'order by occurred_at desc, id desc limit $' + (params.length + 1),
    [...params, CSV_MAX_ROWS],
  );
  const entries = rows.map(toEntry);
  const filters: Record<string, unknown> = {};
  for (const key of ['table', 'action', 'actorId', 'actorEmail', 'recordId', 'from', 'to', 'q']) {
    const value = optionalString((req.query as QueryParams)[key], key, 300);
    if (value) filters[key] = value;
  }
  await writeAuditEvent({
    action: 'EXPORT',
    table: 'audit',
    recordId: 'audit-trail-csv',
    actorId: req.user!.id,
    actorEmail: req.user!.email,
    actorRole: req.user!.role,
    organizationId: req.user!.organizationId,
    details: { format: 'csv', filters, rows: entries.length },
    req,
  });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="audit-trail-' + stamp + '.csv"');
  res.setHeader('Cache-Control', 'no-store');
  res.send(buildCsv(entries));
}));

/**
 * GET /api/audit/record/:table/:recordId — complete history of one record,
 * oldest first (row triggers + any semantic events recorded for it).
 */
router.get('/record/:table/:recordId', asyncHandler(async (req, res) => {
  const table = String(req.params.table);
  if (!AUDITED_TABLE_NAMES.has(table)) {
    throw badRequest('table must be one of: ' + [...AUDITED_TABLE_NAMES].join(', '));
  }
  const recordId = String(req.params.recordId ?? '').trim();
  if (!recordId || recordId.length > 200) throw badRequest('recordId is required');
  const orgId = await getOrgId();

  const sql =
    'select ' + FEED_COLUMNS + ' from (\n' +
    "select 'table'::text as source, " + tableLiteral(table) + '::text as table_name, ' +
    'id, record_id, operation as action, actor_id, actor_email, actor_role, ' +
    'changed_fields, old_data, new_data, occurred_at, request_id, ip, organization_id ' +
    'from ' + table + '_audit where organization_id = $1 and record_id = $2\n' +
    'union all\n' +
    "select 'event'::text as source, table_name, id, record_id, action, actor_id, " +
    'actor_email, actor_role, changed_fields, old_data, new_data, occurred_at, ' +
    'request_id, ip, organization_id ' +
    'from audit_logs where organization_id = $1 and table_name = $3 and record_id = $2\n' +
    ') feed order by occurred_at asc, id asc limit $4';
  const { rows } = await query(sql, [orgId, recordId, table, RECORD_HISTORY_MAX]);
  res.json({ data: rows.map(toEntry), table, recordId, total: rows.length });
}));

/**
 * GET /api/audit/:id — one entry's detail (any audited table or audit_logs).
 * Ids are UUID primary keys, so the row is looked up in every arm with an
 * indexed primary-key predicate.
 */
router.get('/:id', asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  if (!UUID_RE.test(id)) throw badRequest('id must be a UUID');
  const orgId = await getOrgId();
  const arms = [
    ...AUDITED_TABLES.map((def) =>
      "select 'table'::text as source, " + tableLiteral(def.table) + '::text as table_name, ' +
      'id, record_id, operation as action, actor_id, actor_email, actor_role, ' +
      'changed_fields, old_data, new_data, occurred_at, request_id, ip, organization_id ' +
      'from ' + def.table + '_audit where id = $1::uuid and organization_id = $2',
    ),
    "select 'event'::text as source, table_name, id, record_id, action, actor_id, " +
    'actor_email, actor_role, changed_fields, old_data, new_data, occurred_at, ' +
    'request_id, ip, organization_id from audit_logs where id = $1::uuid and organization_id = $2',
  ];
  const { rows } = await query('select ' + FEED_COLUMNS + ' from (' + arms.join(' union all ') + ') feed limit 1', [id, orgId]);
  if (rows.length === 0) throw notFound('Audit entry not found');
  res.json({ data: toEntry(rows[0]) });
}));

export default router;
