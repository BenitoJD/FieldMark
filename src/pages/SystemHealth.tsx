/**
 * Admin System Health page (#/system-health).
 *
 * Read-only visibility into the nightly backup / restore readiness. The server
 * reads the small status files written by deploy/backup.sh and the restore
 * drill (mounted read-only into the app), so an admin can see in one glance
 * whether yesterday's backup ran, whether it is fresh, and whether a restore
 * has been proven recently — without shell access.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, Clock, DatabaseBackup, HardDrive, Loader2,
  RefreshCw, RotateCcw, ServerCog, ShieldAlert, ShieldCheck, ShieldQuestion,
  XCircle,
} from 'lucide-react';
import {
  BackupAttempt, BackupDayStatus, BackupHealth, HealthWarning, SystemHealthReport,
  systemHealthService,
} from '../services/systemHealth.service';

interface Props {
  user?: any;
}

const POLL_INTERVAL_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const HEALTH_META: Record<BackupHealth, {
  label: string;
  description: string;
  tone: string;
  chip: string;
  icon: React.ReactNode;
}> = {
  OK: {
    label: 'Backups healthy',
    description: 'The latest nightly backup completed, its checksums verified, and a recent restore has been proven restorable.',
    tone: 'border-emerald-200 bg-emerald-50 text-emerald-950',
    chip: 'bg-emerald-600 text-white',
    icon: <ShieldCheck size={22} />,
  },
  FAILING: {
    label: 'Last backup failed',
    description: 'The most recent backup attempt did not complete. Investigate the error below and the server log before relying on backups.',
    tone: 'border-rose-200 bg-rose-50 text-rose-950',
    chip: 'bg-rose-600 text-white',
    icon: <ShieldAlert size={22} />,
  },
  STALE: {
    label: 'Backups are stale',
    description: 'No successful backup within the last 26 hours. The nightly cron may not be running — check the server.',
    tone: 'border-amber-200 bg-amber-50 text-amber-950',
    chip: 'bg-amber-600 text-white',
    icon: <AlertTriangle size={22} />,
  },
  UNKNOWN: {
    label: 'Backup status unavailable',
    description: 'No backup run has been recorded yet, or the status directory is not mounted into the app.',
    tone: 'border-slate-200 bg-slate-50 text-slate-800',
    chip: 'bg-slate-600 text-white',
    icon: <ShieldQuestion size={22} />,
  },
};

const DAY_STATUS_META: Record<BackupDayStatus, { dot: string; label: string }> = {
  success: { dot: 'bg-emerald-700 border-emerald-800 text-white', label: 'Backup succeeded' },
  failure: { dot: 'bg-rose-700 border-rose-800 text-white', label: 'Backup failed' },
  missing: { dot: 'bg-slate-100 border-slate-200 text-slate-400', label: 'No backup recorded' },
};

const fmtBytes = (bytes: number | null | undefined): string => {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return value.toFixed(value >= 10 ? 0 : 1) + ' ' + units[unit];
};

const fmtDateTime = (iso: string | null | undefined): string => {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

const fmtRelative = (iso: string | null | undefined, now = Date.now()): string => {
  if (!iso) return '—';
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return '—';
  const diff = now - time;
  if (diff < 0) return 'in ' + fmtDuration(Math.abs(diff));
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return Math.floor(diff / 60_000) + 'm ago';
  if (diff < DAY_MS) return Math.floor(diff / 3_600_000) + 'h ago';
  return Math.floor(diff / DAY_MS) + 'd ago';
};

const fmtDuration = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return Math.round(ms) + 'ms';
  if (ms < 60_000) return (ms / 1000).toFixed(ms < 10_000 ? 1 : 0) + 's';
  return Math.floor(ms / 60_000) + 'm ' + Math.round((ms % 60_000) / 1000) + 's';
};

const fmtDay = (date: string): string => {
  const parsed = new Date(date + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

const rowCountLabel = (value: string | undefined): string => {
  if (!value) return '—';
  const parts = value.split('..');
  return parts[parts.length - 1] || value;
};

const Card: React.FC<{ title: string; icon: React.ReactNode; children: React.ReactNode; className?: string }> = ({
  title, icon, children, className = '',
}) => (
  <section className={'rounded-2xl border border-slate-100 bg-white p-4 shadow-sm sm:p-5 ' + className}>
    <div className="flex items-center gap-2 mb-3">
      <span className="p-2 rounded-xl bg-primary/5 text-primary">{icon}</span>
      <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">{title}</h2>
    </div>
    {children}
  </section>
);

const WarningRow: React.FC<{ warning: HealthWarning }> = ({ warning }) => (
  <li className={'flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs ' + (warning.severity === 'critical' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-amber-200 bg-amber-50 text-amber-800')}>
    <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
    <span>{warning.message}</span>
  </li>
);

const SystemHealth: React.FC<Props> = (_props) => {
  const [report, setReport] = useState<SystemHealthReport | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);

  const load = useCallback(async (background = false) => {
    if (background) setIsRefreshing(true);
    else setIsLoading(true);
    try {
      const next = await systemHealthService.get();
      setReport(next);
      setError(null);
      setLastChecked(new Date());
    } catch (e: any) {
      setError(e?.status === 403
        ? 'Only administrators can view system health.'
        : (e?.message || 'Could not load system health. Please try again.'));
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { void load(true); }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const meta = HEALTH_META[report?.health ?? 'UNKNOWN'];
  const lastAttempt = report?.lastAttempt ?? null;
  const lastSuccess = report?.lastSuccess ?? null;
  const drill = report?.restoreDrill ?? null;
  const warnings = report?.warnings ?? [];
  const history = useMemo<BackupAttempt[]>(() => (report?.history ?? []).slice(0, 10), [report]);

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 xl:max-w-6xl 2xl:max-w-7xl">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex-shrink-0 rounded-2xl bg-primary/10 p-2.5 sm:p-3">
            <ServerCog size={24} className="text-primary" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">System Health</h1>
            <p className="text-xs font-medium leading-snug text-slate-400">Backups, restore readiness and the nightly job status</p>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 sm:justify-end">
          <span className="text-[11px] text-slate-400" aria-live="polite">
            {lastChecked ? 'Checked ' + fmtRelative(lastChecked.toISOString()) : 'Loading…'}
          </span>
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={isRefreshing}
            className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60"
          >
            <RefreshCw size={14} className={isRefreshing ? 'animate-spin' : ''} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-24 text-slate-400">
          <Loader2 className="animate-spin" size={28} aria-hidden="true" />
          <span className="sr-only">Loading system health</span>
        </div>
      ) : error ? (
        <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800 flex items-start gap-3">
          <AlertTriangle size={18} className="shrink-0 mt-0.5" aria-hidden="true" />
          <div className="flex-1">
            <p className="font-semibold">Could not load system health</p>
            <p className="text-xs mt-1">{error}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-3 px-4 py-2 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700"
            >
              Retry
            </button>
          </div>
        </div>
      ) : !report?.configured ? (
        <section className="bg-white rounded-2xl border border-slate-100 shadow-sm p-6 space-y-3">
          <div className="flex items-center gap-3">
            <ShieldQuestion size={22} className="text-slate-400" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-bold text-slate-800">Backup monitoring is not connected yet</h2>
              <p className="text-xs text-slate-400">The app cannot see the host backup status directory.</p>
            </div>
          </div>
          <ul className="text-xs text-slate-600 space-y-1.5 list-disc pl-5">
            <li>Mount the host <code className="px-1 py-0.5 bg-slate-100 rounded">/opt/fieldmark/backups</code> at <code className="px-1 py-0.5 bg-slate-100 rounded">/app/data/backups</code> (read-only) in the production compose file.</li>
            <li>Ensure the nightly backup has run at least once with the current deploy scripts (it writes <code className="px-1 py-0.5 bg-slate-100 rounded">backups/status/</code>).</li>
            <li>Optional: set <code className="px-1 py-0.5 bg-slate-100 rounded">BACKUP_STATUS_DIR</code> if the directory lives somewhere else.</li>
          </ul>
          {warnings.length > 0 && (
            <ul className="space-y-2 pt-1">{warnings.map(w => <WarningRow key={w.code} warning={w} />)}</ul>
          )}
        </section>
      ) : (
        <>
          {/* Overall status */}
          <section className={'rounded-2xl border p-5 sm:p-6 ' + meta.tone} aria-live="polite">
            <div className="flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="flex items-center gap-3 flex-1 min-w-0">
                <span className="p-2.5 rounded-xl bg-white/70 border border-white/60 shrink-0" aria-hidden="true">
                  {meta.icon}
                </span>
                <div className="min-w-0">
                  <p className="text-base font-bold">{meta.label}</p>
                  <p className="text-xs mt-0.5">{meta.description}</p>
                </div>
              </div>
              <div className="text-xs sm:text-right shrink-0">
                <p className="font-semibold">Next backup</p>
                <p>{fmtDateTime(report.schedule.nextRun)}</p>
                <p className="mt-0.5">Daily at 02:00 UTC</p>
              </div>
            </div>
          </section>

          {warnings.length > 0 && (
            <ul className="space-y-2" aria-label="Warnings">
              {warnings.map(w => <WarningRow key={w.code} warning={w} />)}
            </ul>
          )}

          {report.inProgress && (
            <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-800 flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              A backup is running (started {fmtRelative(report.inProgress.startedAt)}).
            </div>
          )}

          {/* Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card title="Last backup" icon={<DatabaseBackup size={16} />}>
              {lastAttempt ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className={'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ' + (lastAttempt.ok ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700')}>
                      {lastAttempt.ok ? <CheckCircle2 size={11} aria-hidden="true" /> : <XCircle size={11} aria-hidden="true" />}
                      {lastAttempt.ok ? 'Success' : 'Failed'}
                    </span>
                    <span className="text-[11px] text-slate-400">{fmtRelative(lastAttempt.finishedAt || lastAttempt.startedAt)}</span>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                    <dt className="text-slate-400">Finished</dt><dd className="text-slate-700 font-medium">{fmtDateTime(lastAttempt.finishedAt)}</dd>
                    <dt className="text-slate-400">Duration</dt><dd className="text-slate-700 font-medium">{fmtDuration(lastAttempt.durationMs)}</dd>
                    <dt className="text-slate-400">Database</dt><dd className="text-slate-700 font-medium">{fmtBytes(lastAttempt.dbBytes)}</dd>
                    <dt className="text-slate-400">Uploads</dt><dd className="text-slate-700 font-medium">{fmtBytes(lastAttempt.appdataBytes)}</dd>
                    <dt className="text-slate-400">Checksums</dt><dd className="text-slate-700 font-medium">{lastAttempt.checksumsOk === null ? '—' : lastAttempt.checksumsOk ? 'Verified' : 'Not verified'}</dd>
                  </dl>
                  {Object.keys(lastAttempt.rowCounts).length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {Object.entries(lastAttempt.rowCounts).slice(0, 6).map(([table, value]) => (
                        <span key={table} className="px-2 py-0.5 rounded-md bg-slate-50 border border-slate-100 text-[10px] text-slate-500">
                          {table} <strong className="text-slate-700">{rowCountLabel(value)}</strong>
                        </span>
                      ))}
                    </div>
                  )}
                  {lastAttempt.error && (
                    <p className="text-[11px] leading-snug text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-2.5 py-2">
                      {lastAttempt.error}
                    </p>
                  )}
                </div>
              ) : <p className="text-xs text-slate-400">No backup attempt recorded yet.</p>}
            </Card>

            <Card title="Restore drill" icon={<RotateCcw size={16} />}>
              {drill ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className={'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ' + (drill.ok ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700')}>
                      {drill.ok ? <CheckCircle2 size={11} aria-hidden="true" /> : <XCircle size={11} aria-hidden="true" />}
                      {drill.ok ? 'Restorable' : 'Failed'}
                    </span>
                    <span className="text-[11px] text-slate-400">{fmtRelative(drill.at)}</span>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                    <dt className="text-slate-400">Ran</dt><dd className="text-slate-700 font-medium">{fmtDateTime(drill.at)}</dd>
                    <dt className="text-slate-400">Duration</dt><dd className="text-slate-700 font-medium">{fmtDuration(drill.durationMs)}</dd>
                    <dt className="text-slate-400">Tables</dt><dd className="text-slate-700 font-medium">{drill.tables ?? '—'}</dd>
                    <dt className="text-slate-400">Row checks</dt><dd className="text-slate-700 font-medium">{drill.checks ?? '—'}</dd>
                    <dt className="text-slate-400">Backup</dt><dd className="break-all text-slate-700 font-medium">{drill.backupId ?? '—'}</dd>
                  </dl>
                  {drill.error && (
                    <p className="text-[11px] text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-2.5 py-2">{drill.error}</p>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs text-slate-500">No restore drill has been recorded.</p>
                  <p className="text-[11px] text-slate-400">Run <code className="px-1 py-0.5 bg-slate-100 rounded">bash /opt/fieldmark/restore-drill.sh --docker</code> monthly — an untested backup is not a backup.</p>
                </div>
              )}
            </Card>
          </div>

          {/* Calendar */}
          <Card title="Last 30 days" icon={<Clock size={16} />}>
            <div className="flex flex-wrap gap-1.5" role="list" aria-label="Backup status for the last 30 days">
              {(report.calendar ?? []).map(day => {
                const dayMeta = DAY_STATUS_META[day.status];
                const label = fmtDay(day.date) + ': ' + dayMeta.label + (day.durationMs !== null ? ' in ' + fmtDuration(day.durationMs) : '') + (day.lastError ? ' — ' + day.lastError : '');
                return (
                  <div
                    key={day.date}
                    role="listitem"
                    title={label}
                    aria-label={label}
                    className={'w-8 h-8 rounded-lg border flex items-center justify-center text-[10px] font-bold ' + dayMeta.dot}
                  >
                    {Number(day.date.slice(8))}
                  </div>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-4 mt-3 text-[10px] text-slate-400">
              <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded bg-emerald-700" aria-hidden="true" /> Success</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded bg-rose-500" aria-hidden="true" /> Failed</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded bg-slate-200" aria-hidden="true" /> No record</span>
              <span className="ml-auto">Oldest → newest</span>
            </div>
          </Card>

          {/* Storage / schedule */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card title="Storage" icon={<HardDrive size={16} />}>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                <dt className="text-slate-400">Free on backup disk</dt><dd className="text-slate-700 font-medium">{fmtBytes(lastAttempt?.diskFreeBytes)}</dd>
                <dt className="text-slate-400">Status directory</dt><dd className="break-all text-slate-700 font-medium">{report.storage.dir}</dd>
                <dt className="text-slate-400">Backend</dt><dd className="text-slate-700 font-medium">{lastAttempt?.backend ?? '—'}</dd>
                <dt className="text-slate-400">Retention</dt><dd className="text-slate-700 font-medium">14 nightly backups</dd>
              </dl>
            </Card>
            <Card title="Schedule" icon={<Clock size={16} />}>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                <dt className="text-slate-400">Cron</dt><dd className="text-slate-700 font-medium">{report.schedule.cron}</dd>
                <dt className="text-slate-400">Timezone</dt><dd className="text-slate-700 font-medium">{report.schedule.timezone}</dd>
                <dt className="text-slate-400">Next run</dt><dd className="text-slate-700 font-medium">{fmtDateTime(report.schedule.nextRun)}</dd>
                <dt className="text-slate-400">Last success</dt><dd className="text-slate-700 font-medium">{lastSuccess ? fmtRelative(lastSuccess.finishedAt || lastSuccess.startedAt) : 'Never'}</dd>
              </dl>
              <p className="text-[11px] text-slate-400 mt-3">The backup runs on the server host from cron and writes its status here after every attempt.</p>
            </Card>
          </div>

          {/* Recent attempts */}
          <Card title="Recent attempts" icon={<DatabaseBackup size={16} />}>
            {history.length === 0 ? (
              <p className="text-xs text-slate-400">No attempts recorded yet.</p>
            ) : (
              <div className="-mx-1 overflow-x-auto">
                <table className="w-full table-fixed text-xs">
                  <caption className="sr-only">Recent backup attempts</caption>
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-wider text-slate-400">
                      <th scope="col" className="w-[62%] px-1 py-2 font-semibold sm:w-[28%]">Finished</th>
                      <th scope="col" className="w-[38%] px-1 py-2 font-semibold sm:w-[14%]">Status</th>
                      <th scope="col" className="hidden sm:table-cell px-1 py-2 font-semibold sm:w-[12%]">Duration</th>
                      <th scope="col" className="hidden sm:table-cell px-1 py-2 font-semibold sm:w-[12%]">Size</th>
                      <th scope="col" className="hidden px-1 py-2 font-semibold sm:table-cell sm:w-[34%]">Error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map(attempt => (
                      <tr key={attempt.stamp} className="border-t border-slate-50">
                        <td className="break-words px-1 py-2 leading-snug text-slate-600">
                          {fmtDateTime(attempt.finishedAt)}
                          {attempt.error && (
                            <p className="mt-1 break-words text-[10px] leading-snug text-rose-600 sm:hidden">{attempt.error}</p>
                          )}
                        </td>
                        <td className="px-1 py-2">
                          <span className={'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ' + (attempt.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700')}>
                            {attempt.ok ? 'Success' : 'Failed'}
                          </span>
                        </td>
                        <td className="hidden px-1 py-2 text-slate-500 sm:table-cell">{fmtDuration(attempt.durationMs)}</td>
                        <td className="hidden px-1 py-2 text-slate-500 sm:table-cell">{fmtBytes(attempt.totalBytes)}</td>
                        <td className="hidden break-words px-1 py-2 text-rose-600 sm:table-cell">{attempt.error ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <p className="text-[11px] text-slate-400 pb-2">
            Showing the last 30 recorded attempts. For alerts when the app itself is down, also use an external uptime monitor on <code className="px-1 py-0.5 bg-slate-100 rounded">/api/ready</code>.
          </p>
        </>
      )}
    </div>
  );
};

export default SystemHealth;
