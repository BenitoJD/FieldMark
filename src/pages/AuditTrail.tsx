import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Download,
  Filter,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  auditService,
  type AuditEntry,
  type AuditFeed,
  type AuditedTableOption,
  type AuditFilters,
} from '../services/audit.service';
import { useToast } from '../context/ToastContext';
import { useMediaQuery } from '../hooks/useMediaQuery';

/**
 * Audit Trail — read-only, org-scoped history of every audited action.
 *
 * Two entry sources are shown together:
 *   - per-table row history (source 'table'): old/new values + changed fields
 *   - semantic security events (source 'event'): logins, logouts, password
 *     changes/resets, exports, access denials
 *
 * Filtering/pagination/search happen server-side; this page never mutates an
 * audit record (the API exposes no write route).
 */

const PAGE_SIZE = 50;

interface FilterState {
  table: string;
  action: string;
  actorEmail: string;
  recordId: string;
  from: string;
  to: string;
  search: string;
}

const EMPTY_FILTERS: FilterState = {
  table: '',
  action: '',
  actorEmail: '',
  recordId: '',
  from: '',
  to: '',
  search: '',
};

const EMPTY_FEED: AuditFeed = { data: [], total: 0, limit: PAGE_SIZE, offset: 0, order: 'desc' };

const ROW_ACTIONS = [
  { value: 'INSERT', label: 'Created (INSERT)' },
  { value: 'UPDATE', label: 'Updated (UPDATE)' },
  { value: 'DELETE', label: 'Deleted (DELETE)' },
];

const SECURITY_ACTIONS = [
  { value: 'LOGIN_SUCCESS', label: 'Login succeeded' },
  { value: 'LOGIN_FAILED', label: 'Login failed' },
  { value: 'LOGIN_LOCKED', label: 'Login locked out' },
  { value: 'LOGOUT', label: 'Logout' },
  { value: 'PASSWORD_CHANGE', label: 'Password changed' },
  { value: 'PASSWORD_RESET', label: 'Password reset' },
  { value: 'EXPORT', label: 'Audit export' },
  { value: 'ACCESS_DENIED', label: 'Access denied' },
];

const ACTION_BADGES: Record<string, string> = {
  INSERT: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
  UPDATE: 'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300',
  DELETE: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
  LOGIN_SUCCESS: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
  LOGIN_FAILED: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
  LOGIN_LOCKED: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  LOGOUT: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  PASSWORD_CHANGE: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  PASSWORD_RESET: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  EXPORT: 'bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
  ACCESS_DENIED: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
};

const ROLE_BADGES: Record<string, string> = {
  ADMIN: 'bg-primary/10 text-primary',
  HR: 'bg-teal-100 text-teal-700',
  MANAGER: 'bg-indigo-100 text-indigo-700',
  TEAM_LEAD: 'bg-sky-100 text-sky-700',
  MANAGEMENT: 'bg-violet-100 text-violet-700',
  EMPLOYEE: 'bg-slate-100 text-slate-600',
};

const ACTION_LABELS: Record<string, string> = Object.fromEntries(
  [...ROW_ACTIONS, ...SECURITY_ACTIONS].map((option) => [option.value, option.label]),
);

const INPUT_CLASS =
  'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 ' +
  'focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary';

/** Human "3 minutes ago" label; the exact timestamp is in the tooltip. */
function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '—';
  const diffMs = Date.now() - then;
  const abs = Math.abs(diffMs);
  const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 31_536_000_000],
    ['month', 2_592_000_000],
    ['week', 604_800_000],
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
    ['second', 1_000],
  ];
  for (const [unit, size] of units) {
    if (abs >= size || unit === 'second') {
      return formatter.format(Math.round(-diffMs / size), unit);
    }
  }
  return '—';
}

function fullTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function clip(value: string, max = 320): string {
  return value.length > max ? value.slice(0, max) + '…' : value;
}

interface DiffRow {
  key: string;
  before: string;
  after: string;
  changed: boolean;
}

/** Side-by-side old/new per field, restricted to changed fields when known. */
function buildDiffRows(entry: AuditEntry): DiffRow[] {
  const before = (entry.oldData ?? {}) as Record<string, unknown>;
  const after = (entry.newData ?? {}) as Record<string, unknown>;
  const changedFields = new Set(entry.changedFields ?? []);
  const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)]));
  const visible = changedFields.size > 0 ? keys.filter((key) => changedFields.has(key)) : keys;
  return visible.sort().map((key) => {
    const oldEntry = before[key];
    const newEntry = after[key];
    const changed = changedFields.size > 0
      ? changedFields.has(key)
      : JSON.stringify(oldEntry ?? null) !== JSON.stringify(newEntry ?? null);
    return {
      key,
      before: clip(formatValue(oldEntry)),
      after: clip(formatValue(newEntry)),
      changed,
    };
  });
}

const Panel: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <div className="min-w-0">
    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
    <div className="mt-0.5 text-xs text-slate-700 break-words">{value}</div>
  </div>
);

const ActionBadge: React.FC<{ action: string }> = ({ action }) => (
  <span
    className={
      'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ' +
      (ACTION_BADGES[action] ?? 'bg-slate-100 text-slate-600')
    }
    title={ACTION_LABELS[action] ?? action}
  >
    {action.replace(/_/g, ' ')}
  </span>
);

const DetailPanel: React.FC<{ entry: AuditEntry; tableLabel: string }> = ({ entry, tableLabel }) => {
  const rows = useMemo(() => buildDiffRows(entry), [entry]);
  const isSemanticEvent = entry.source === 'event' && !['INSERT', 'UPDATE', 'DELETE'].includes(entry.action);
  const noBusinessChange = entry.action === 'UPDATE' && entry.changedFields.length === 0;

  return (
    <div
      role="region"
      aria-label={'Audit entry details for ' + entry.recordId}
      className="mx-3 my-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3 sm:mx-4 sm:p-4 dark:border-slate-800 dark:bg-slate-900/40"
    >
      <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-4">
        <Panel label="Entry" value={<span className="font-mono text-[11px]">{entry.id}</span>} />
        <Panel label="Request id" value={<span className="font-mono text-[11px]">{entry.requestId ?? '—'}</span>} />
        <Panel label="IP address" value={<span className="font-mono text-[11px]">{entry.ip ?? '—'}</span>} />
        <Panel
          label="Source"
          value={isSemanticEvent ? 'Security event (central log)' : 'Row history (' + tableLabel + ')'}
        />
      </div>

      {isSemanticEvent ? (
        <div className="mt-4">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Event details</p>
          <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-white p-3 font-mono text-[11px] text-slate-700 dark:bg-slate-950/40 dark:text-slate-300">
            {JSON.stringify(entry.newData ?? {}, null, 2)}
          </pre>
        </div>
      ) : noBusinessChange ? (
        <p className="mt-4 flex items-center gap-2 text-xs text-slate-400">
          <AlertTriangle size={14} /> No business fields changed — only system-managed columns were touched.
        </p>
      ) : (
        <div className="mt-4">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Field changes ({rows.length})
          </p>
          <div className="mt-1 overflow-hidden rounded-lg border border-slate-100 bg-white dark:border-slate-800 dark:bg-slate-950/40">
            <table className="w-full table-fixed text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/80 text-[10px] uppercase tracking-wider text-slate-400 dark:border-slate-800">
                  <th scope="col" className="w-[36%] px-3 py-2 font-bold">Field</th>
                  <th scope="col" className="px-3 py-2 font-bold">Change</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.key}
                    className={
                      'border-b border-slate-50 last:border-0 ' +
                      (row.changed ? 'bg-amber-50/60 dark:bg-amber-950/20' : '')
                    }
                  >
                    <td className={'break-words px-3 py-2 align-top font-mono text-[11px] ' + (row.changed ? 'font-bold text-amber-800 dark:text-amber-300' : 'text-slate-500')}>
                      {row.key}
                    </td>
                    <td className="px-3 py-2 align-top">
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 sm:gap-3">
                        <div className="min-w-0">
                          <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Previous</p>
                          <p className="break-words text-slate-500 line-through decoration-slate-300">{row.before}</p>
                        </div>
                        <div className="min-w-0">
                          <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">New</p>
                          <p className="break-words font-medium text-slate-800">{row.after}</p>
                        </div>
                      </div>
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={2} className="px-3 py-4 text-center text-slate-400">No field values recorded.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

const SkeletonRows: React.FC = () => (
  <div aria-hidden="true" className="animate-pulse divide-y divide-slate-50">
    {Array.from({ length: 6 }).map((_, index) => (
      <div key={index} className="flex items-center gap-4 px-4 py-4">
        <div className="h-3 w-24 rounded bg-slate-100" />
        <div className="h-3 w-40 rounded bg-slate-100" />
        <div className="h-5 w-16 rounded-full bg-slate-100" />
        <div className="h-3 flex-1 rounded bg-slate-100" />
      </div>
    ))}
  </div>
);

function filtersFromState(state: FilterState, page?: number): AuditFilters {
  return {
    tableName: state.table || undefined,
    action: state.action || undefined,
    actorEmail: state.actorEmail.trim() || undefined,
    recordId: state.recordId.trim() || undefined,
    from: state.from || undefined,
    to: state.to || undefined,
    search: state.search.trim() || undefined,
    order: 'desc',
    ...(page === undefined ? {} : { limit: PAGE_SIZE, offset: page * PAGE_SIZE }),
  };
}

const AuditTrail: React.FC = () => {
  const { showToast } = useToast();
  const [tables, setTables] = useState<AuditedTableOption[]>([]);
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [page, setPage] = useState(0);
  const [feed, setFeed] = useState<AuditFeed>(EMPTY_FEED);
  const [isLoading, setIsLoading] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // The four-column feed stops fitting once the lg sidebar narrows the card.
  const isTableLayout = useMediaQuery('(min-width: 1024px)', true);

  const tableLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const option of tables) map.set(option.table, option.label);
    return map;
  }, [tables]);

  const tableLabel = useCallback(
    (table: string) => tableLabels.get(table) ?? table.replace(/_/g, ' '),
    [tableLabels],
  );

  // Debounce text inputs so typing does not fire one request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      setAppliedFilters(filters);
      setPage(0);
    }, 320);
    return () => clearTimeout(timer);
  }, [filters]);

  // Audited tables for the filter dropdown (refreshed with the page).
  useEffect(() => {
    let cancelled = false;
    auditService.getTables().then((options) => {
      if (!cancelled) setTables(options);
    }).catch(() => { /* the feed still works without the dropdown counts */ });
    return () => { cancelled = true; };
  }, [reloadKey]);

  // Feed load.
  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setLoadError(null);
    auditService.getAuditLog(filtersFromState(appliedFilters, page))
      .then((result) => {
        if (cancelled) return;
        setFeed(result);
        setIsLoading(false);
      })
      .catch((error: Error) => {
        if (cancelled) return;
        setFeed(EMPTY_FEED);
        setIsLoading(false);
        setLoadError(error.message || 'Could not load the audit trail.');
        showToast('Could not load the audit trail.', 'error');
      });
    return () => { cancelled = true; };
  }, [appliedFilters, page, reloadKey, showToast]);

  // Collapse an expanded row when the result set changes.
  useEffect(() => { setExpandedId(null); }, [appliedFilters, page]);

  const pageCount = Math.max(1, Math.ceil(feed.total / PAGE_SIZE));
  const shownFrom = feed.total === 0 ? 0 : feed.offset + 1;
  const shownTo = Math.min(feed.offset + feed.data.length, feed.total);
  const hasActiveFilters = Object.values(filters).some((value) => value.trim() !== '');

  const updateFilter = (key: keyof FilterState, value: string) => {
    setFilters((previous) => ({ ...previous, [key]: value }));
  };

  const clearFilters = () => {
    setFilters(EMPTY_FILTERS);
    setAppliedFilters(EMPTY_FILTERS);
    setPage(0);
  };

  const handleRefresh = () => setReloadKey((key) => key + 1);

  const handleExport = async () => {
    setIsExporting(true);
    try {
      await auditService.exportCsv(filtersFromState(appliedFilters));
      showToast('Audit trail exported as CSV.', 'success');
    } catch {
      showToast('Could not export the audit trail.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex-shrink-0 rounded-2xl bg-primary/10 p-2.5 text-primary sm:p-3" aria-hidden="true">
            <ShieldCheck size={24} />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">Audit Trail</h1>
            <p className="mt-0.5 text-xs font-medium text-slate-400">
              Every recorded change and security event in your organization — read-only.
            </p>
          </div>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isLoading}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw size={15} className={isLoading ? 'animate-spin' : ''} aria-hidden="true" /> Refresh
          </button>
          <button
            type="button"
            onClick={handleExport}
            disabled={isExporting || feed.total === 0}
            className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isExporting ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
            Export CSV
          </button>
        </div>
      </div>

      {/* Filters */}
      <section className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm" aria-label="Audit filters">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            <Filter size={13} aria-hidden="true" /> Filters
          </h2>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-400 transition-colors hover:text-rose-600"
            >
              <X size={13} aria-hidden="true" /> Clear all
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="block">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Table</span>
            <select
              aria-label="Filter by table"
              value={filters.table}
              onChange={(event) => updateFilter('table', event.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">All tables</option>
              {tables.map((option) => (
                <option key={option.source + ':' + option.table} value={option.table}>
                  {option.label}
                  {option.count > 0 ? ' (' + option.count + ')' : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Action</span>
            <select
              aria-label="Filter by action"
              value={filters.action}
              onChange={(event) => updateFilter('action', event.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">All actions</option>
              <optgroup label="Row changes">
                {ROW_ACTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </optgroup>
              <optgroup label="Security events">
                {SECURITY_ACTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </optgroup>
            </select>
          </label>

          <label className="block">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Actor email</span>
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <input
                type="search"
                aria-label="Filter by actor email"
                placeholder="priya@company.com"
                value={filters.actorEmail}
                onChange={(event) => updateFilter('actorEmail', event.target.value)}
                className={INPUT_CLASS + ' pl-9'}
              />
            </div>
          </label>

          <label className="block">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Record ID</span>
            <input
              type="search"
              aria-label="Filter by record ID"
              placeholder="UUID or record ID"
              value={filters.recordId}
              onChange={(event) => updateFilter('recordId', event.target.value)}
              className={INPUT_CLASS}
            />
          </label>

          <label className="block">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">From date</span>
            <input
              type="date"
              aria-label="Filter from date"
              value={filters.from}
              max={filters.to || undefined}
              onChange={(event) => updateFilter('from', event.target.value)}
              className={INPUT_CLASS}
            />
          </label>

          <label className="block">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">To date</span>
            <input
              type="date"
              aria-label="Filter to date"
              value={filters.to}
              min={filters.from || undefined}
              onChange={(event) => updateFilter('to', event.target.value)}
              className={INPUT_CLASS}
            />
          </label>

          <label className="block sm:col-span-2 lg:col-span-3">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Search</span>
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <input
                type="search"
                aria-label="Search audit records"
                placeholder="Search records, actors or ids…"
                value={filters.search}
                onChange={(event) => updateFilter('search', event.target.value)}
                className={INPUT_CLASS + ' pl-9'}
              />
            </div>
          </label>
        </div>
      </section>

      {/* Summary chips */}
      <div className="flex flex-wrap items-center gap-2" aria-live="polite">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-[11px] font-bold text-slate-600">
          {feed.total.toLocaleString()} {feed.total === 1 ? 'entry' : 'entries'}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-[11px] font-semibold text-slate-500">
          Showing {shownFrom.toLocaleString()}–{shownTo.toLocaleString()}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-[11px] font-semibold text-primary">
          <ShieldCheck size={12} aria-hidden="true" /> Read-only history
        </span>
        {hasActiveFilters && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-[11px] font-semibold text-amber-800">
            <Filter size={11} aria-hidden="true" /> Filtered
          </span>
        )}
      </div>

      {/* Feed */}
      <section className="overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-sm" aria-label="Audit entries">
        {isLoading ? (
          <SkeletonRows />
        ) : loadError ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
            <AlertTriangle size={28} className="text-rose-300" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-700">Could not load the audit trail.</p>
            <p className="text-xs text-slate-400">{loadError}</p>
            <button
              type="button"
              onClick={handleRefresh}
              className="mt-2 inline-flex min-h-10 items-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-white hover:opacity-90"
            >
              <RefreshCw size={13} aria-hidden="true" /> Try again
            </button>
          </div>
        ) : feed.data.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
            <ShieldCheck size={30} className="text-slate-200" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-700">No audit entries found</p>
            <p className="max-w-sm text-xs text-slate-400">
              {hasActiveFilters
                ? 'No history matches these filters. Try widening the date range or clearing a filter.'
                : 'Audited activity will appear here as soon as someone changes a record.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="mt-2 inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                <X size={13} aria-hidden="true" /> Clear filters
              </button>
            )}
          </div>
        ) : isTableLayout ? (
          <table className="w-full table-fixed text-left">
            <thead>
              <tr className="border-b border-slate-100 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                <th scope="col" className="w-[19%] px-4 py-3">When</th>
                <th scope="col" className="w-[29%] px-4 py-3">Actor</th>
                <th scope="col" className="w-[20%] px-4 py-3">Action</th>
                <th scope="col" className="w-[27%] px-4 py-3">Entity &amp; record</th>
                <th scope="col" className="w-[5%] px-2 py-3"><span className="sr-only">Details</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {feed.data.map((entry) => {
                const isExpanded = expandedId === entry.id;
                const isSystem = !entry.actorEmail && !entry.actorId;
                const actorName = entry.actorEmail ?? (entry.actorId ? entry.actorId.slice(0, 8) : 'System');
                const changedSummary = entry.action === 'INSERT'
                  ? 'created'
                  : entry.action === 'DELETE'
                    ? 'deleted'
                    : entry.changedFields.length > 0
                      ? entry.changedFields.slice(0, 3).join(', ') + (entry.changedFields.length > 3 ? ' +' + (entry.changedFields.length - 3) + ' more' : '')
                      : (entry.source === 'event' ? 'security event' : 'no field changes');
                const stamp = fullTimestamp(entry.occurredAt);
                return (
                  <React.Fragment key={entry.id}>
                    <tr
                      onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                      className={'cursor-pointer transition-colors ' + (isExpanded ? 'bg-primary/[0.04]' : 'hover:bg-slate-50')}
                    >
                      <td className="px-4 py-3 align-top">
                        <p className="text-xs font-semibold text-slate-800" title={stamp}>{relativeTime(entry.occurredAt)}</p>
                        <p className="break-words text-[10px] leading-tight text-slate-400">{stamp}</p>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="flex min-w-0 items-start gap-2">
                          <span
                            aria-hidden="true"
                            className={
                              'hidden h-7 w-7 flex-shrink-0 items-center justify-center rounded-full text-[10px] font-bold xl:flex ' +
                              (isSystem ? 'bg-slate-100 text-slate-500' : 'bg-primary/10 text-primary')
                            }
                          >
                            {isSystem ? <Cpu size={13} /> : actorName.charAt(0).toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <p className={'break-all text-[11px] font-semibold leading-snug xl:text-xs ' + (isSystem ? 'text-slate-500' : 'text-slate-800')} title={actorName}>
                              {isSystem ? 'System' : actorName}
                            </p>
                            {entry.actorRole && (
                              <span className={'mt-0.5 inline-flex rounded px-1.5 text-[9px] font-bold uppercase tracking-wide ' + (ROLE_BADGES[entry.actorRole] ?? 'bg-slate-100 text-slate-600')}>
                                {entry.actorRole}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <ActionBadge action={entry.action} />
                      </td>
                      <td className="px-4 py-3 align-top">
                        <p className="truncate text-xs font-semibold text-slate-700" title={tableLabel(entry.table)}>{tableLabel(entry.table)}</p>
                        <p className="break-all font-mono text-[10px] leading-tight text-slate-400">{entry.recordId}</p>
                        <p className="mt-0.5 break-words text-[10px] leading-tight text-slate-400">{changedSummary}</p>
                      </td>
                      <td className="px-2 py-3 align-top text-right">
                        <button
                          type="button"
                          onClick={(event) => { event.stopPropagation(); setExpandedId(isExpanded ? null : entry.id); }}
                          aria-expanded={isExpanded}
                          aria-controls={'audit-entry-' + entry.id}
                          aria-label={isExpanded ? 'Hide audit entry details' : 'Show audit entry details'}
                          className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
                        >
                          <ChevronDown size={15} aria-hidden="true" className={'transition-transform ' + (isExpanded ? 'rotate-180' : '')} />
                        </button>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr id={'audit-entry-' + entry.id}>
                        <td colSpan={5} className="p-0 align-top">
                          <DetailPanel entry={entry} tableLabel={tableLabel(entry.table)} />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        ) : (
          <ul className="divide-y divide-slate-100">
            {feed.data.map((entry) => {
              const isExpanded = expandedId === entry.id;
              const isSystem = !entry.actorEmail && !entry.actorId;
              const actorName = entry.actorEmail ?? (entry.actorId ? entry.actorId.slice(0, 8) : 'System');
              const changedSummary = entry.action === 'INSERT'
                ? 'created'
                : entry.action === 'DELETE'
                  ? 'deleted'
                  : entry.changedFields.length > 0
                    ? entry.changedFields.slice(0, 3).join(', ') + (entry.changedFields.length > 3 ? ' +' + (entry.changedFields.length - 3) + ' more' : '')
                    : (entry.source === 'event' ? 'security event' : 'no field changes');
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                    aria-expanded={isExpanded}
                    aria-controls={'audit-entry-' + entry.id}
                    className={
                      'block w-full px-4 py-3 text-left transition-colors ' +
                      (isExpanded ? 'bg-primary/[0.04]' : 'hover:bg-slate-50')
                    }
                  >
                    <div className="flex items-center justify-between gap-3">
                      <ActionBadge action={entry.action} />
                      <span className="flex flex-shrink-0 items-center gap-1 text-[11px] font-semibold text-slate-500">
                        {relativeTime(entry.occurredAt)}
                        <ChevronDown
                          size={15}
                          aria-hidden="true"
                          className={'text-slate-300 transition-transform ' + (isExpanded ? 'rotate-180' : '')}
                        />
                      </span>
                    </div>

                    <div className="mt-2 flex min-w-0 items-start gap-2">
                      <span
                        aria-hidden="true"
                        className={
                          'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full text-[10px] font-bold ' +
                          (isSystem ? 'bg-slate-100 text-slate-500' : 'bg-primary/10 text-primary')
                        }
                      >
                        {isSystem ? <Cpu size={13} /> : actorName.charAt(0).toUpperCase()}
                      </span>
                      <div className="min-w-0">
                        <p className={'break-all text-xs font-semibold ' + (isSystem ? 'text-slate-500' : 'text-slate-800')} title={actorName}>
                          {isSystem ? 'System' : actorName}
                        </p>
                        {entry.actorRole && (
                          <span className={'mt-0.5 inline-flex rounded px-1.5 text-[9px] font-bold uppercase tracking-wide ' + (ROLE_BADGES[entry.actorRole] ?? 'bg-slate-100 text-slate-600')}>
                            {entry.actorRole}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="mt-2 min-w-0 border-t border-slate-50 pt-2">
                      <p className="text-xs font-semibold text-slate-700">{tableLabel(entry.table)}</p>
                      <p className="mt-0.5 break-all font-mono text-[10px] text-slate-400">{entry.recordId}</p>
                      <p className="mt-0.5 break-words text-[11px] text-slate-400">{changedSummary}</p>
                      <p className="mt-0.5 text-[10px] text-slate-400">{fullTimestamp(entry.occurredAt)}</p>
                    </div>
                  </button>
                  <div id={'audit-entry-' + entry.id}>
                    {isExpanded && <DetailPanel entry={entry} tableLabel={tableLabel(entry.table)} />}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {/* Pagination */}
        {!isLoading && !loadError && feed.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-3">
            <p className="text-[11px] font-semibold text-slate-400">
              Page {page + 1} of {pageCount}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPage((current) => Math.max(0, current - 1))}
                disabled={page === 0}
                className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft size={14} aria-hidden="true" /> Previous
              </button>
              <button
                type="button"
                onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))}
                disabled={page >= pageCount - 1}
                className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Next <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </section>

      <p className="text-center text-[10px] font-medium text-slate-300">
        Audit history is append-only: entries cannot be edited or deleted from the app.
      </p>
    </div>
  );
};

export default AuditTrail;
