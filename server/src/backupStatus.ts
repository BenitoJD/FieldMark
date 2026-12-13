/**
 * Backup/restore health reporting for the admin System Health page.
 *
 * The nightly backup/restore scripts write small, world-readable key=value and
 * TSV files under <dataDir>/backups/status (see deploy/backup.sh and
 * scripts/production/restore-drill.sh). This module parses those files and
 * derives a UI-friendly report. Pure parsing/summarising functions are kept
 * free of I/O so they can be unit-tested; readBackupHealthReport() adds the
 * filesystem access used by the route.
 */
import fs from 'fs/promises';
import path from 'path';

export type BackupHealth = 'OK' | 'FAILING' | 'STALE' | 'UNKNOWN';
export type DayStatus = 'success' | 'failure' | 'missing';

export interface BackupAttempt {
  stamp: string;
  ok: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  totalBytes: number | null;
  error: string | null;
}

export interface BackupRunStatus extends BackupAttempt {
  dbBytes: number | null;
  appdataBytes: number | null;
  backend: string | null;
  checksumsOk: boolean | null;
  rowCounts: Record<string, string>;
  diskFreeBytes: number | null;
}

export interface RestoreDrillRun {
  at: string | null;
  ok: boolean;
  backupId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  tables: number | null;
  checks: number | null;
  error: string | null;
}

export interface HealthWarning {
  code: string;
  severity: 'warning' | 'critical';
  message: string;
}

export interface CalendarDay {
  date: string;
  status: DayStatus;
  attempts: number;
  lastError: string | null;
  durationMs: number | null;
}

export interface BackupHealthReport {
  generatedAt: string;
  configured: boolean;
  health: BackupHealth;
  schedule: { cron: string; timezone: string; nextRun: string };
  storage: { dir: string; available: boolean };
  lastAttempt: BackupRunStatus | null;
  lastSuccess: BackupAttempt | null;
  restoreDrill: RestoreDrillRun | null;
  history: BackupAttempt[];
  calendar: CalendarDay[];
  warnings: HealthWarning[];
  inProgress: { stamp: string; startedAt: string } | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A daily backup is considered stale once it is older than this. */
const STALE_AFTER_HOURS = 26;
const RESTORE_DRILL_WARN_DAYS = 45;
const LOW_DISK_BYTES = 2 * 1024 * 1024 * 1024;
const CRON_HOUR_UTC = 2;

const MAX_HISTORY = 200;

function clean(value: unknown): string {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim();
}

function numOrNull(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function boolOrNull(value: unknown): boolean | null {
  if (value === undefined || value === null || value === '') return null;
  const v = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'ok'].includes(v)) return true;
  if (['0', 'false', 'no', 'failed'].includes(v)) return false;
  return null;
}

/** Parse a KEY=VALUE file. Values may contain '='; keys are conservative. */
export function parseKeyValue(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, '');
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    if (!/^[A-Za-z0-9_.-]+$/.test(key)) continue;
    out[key] = line.slice(idx + 1);
  }
  return out;
}

export function parseRowCounts(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(value ?? '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const table = part.slice(0, idx).trim();
    if (!/^[a-z_]+$/.test(table)) continue;
    out[table] = clean(part.slice(idx + 1));
  }
  return out;
}

/** Parse the tab-separated history file (stamp, ok, started, finished, ms, bytes, error). */
export function parseHistory(text: string): BackupAttempt[] {
  const attempts: BackupAttempt[] = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const fields = raw.split('\t');
    const stamp = clean(fields[0]);
    if (!/^\d{8}T\d{6}Z$/.test(stamp)) continue;
    attempts.push({
      stamp,
      ok: boolOrNull(fields[1]) === true,
      startedAt: clean(fields[2]) || null,
      finishedAt: clean(fields[3]) || null,
      durationMs: numOrNull(fields[4]),
      totalBytes: numOrNull(fields[5]),
      error: clean(fields[6]) || null,
    });
  }
  // Oldest first, dedupe identical stamps keeping the later line.
  const byStamp = new Map<string, BackupAttempt>();
  for (const attempt of attempts) byStamp.set(attempt.stamp, attempt);
  return [...byStamp.values()].sort((a, b) => a.stamp.localeCompare(b.stamp)).slice(-MAX_HISTORY);
}

export function parseLastAttempt(kv: Record<string, string>): BackupRunStatus | null {
  if (!kv || Object.keys(kv).length === 0) return null;
  const stamp = clean(kv.stamp);
  if (!stamp) return null;
  return {
    stamp,
    ok: boolOrNull(kv.ok) === true,
    startedAt: clean(kv.started_at) || null,
    finishedAt: clean(kv.finished_at) || null,
    durationMs: numOrNull(kv.duration_ms),
    totalBytes: numOrNull(kv.total_bytes),
    error: clean(kv.error) || null,
    dbBytes: numOrNull(kv.db_bytes),
    appdataBytes: numOrNull(kv.appdata_bytes),
    backend: clean(kv.backend) || null,
    checksumsOk: boolOrNull(kv.checksums_ok),
    rowCounts: parseRowCounts(kv.row_counts),
    diskFreeBytes: numOrNull(kv.disk_free_bytes),
  };
}

export function parseRestoreDrill(kv: Record<string, string>): RestoreDrillRun | null {
  if (!kv || Object.keys(kv).length === 0 || !clean(kv.at || kv.finished_at)) return null;
  return {
    at: clean(kv.at || kv.finished_at) || null,
    ok: boolOrNull(kv.ok) === true,
    backupId: clean(kv.backup) || null,
    startedAt: clean(kv.started_at) || null,
    finishedAt: clean(kv.finished_at) || null,
    durationMs: numOrNull(kv.duration_ms),
    tables: numOrNull(kv.tables),
    checks: numOrNull(kv.checks),
    error: clean(kv.error) || null,
  };
}

export function parseInProgress(kv: Record<string, string>): { stamp: string; startedAt: string } | null {
  if (!kv || Object.keys(kv).length === 0) return null;
  const stamp = clean(kv.stamp);
  const startedAt = clean(kv.started_at);
  if (!stamp || !startedAt) return null;
  return { stamp, startedAt };
}

/** UTC day key (YYYY-MM-DD) for a timestamp; falls back to the stamp. */
function dayKey(attempt: BackupAttempt): string | null {
  const candidate = attempt.finishedAt || attempt.startedAt;
  const date = candidate ? new Date(candidate) : null;
  if (date && Number.isFinite(date.getTime())) return date.toISOString().slice(0, 10);
  const match = /^(\d{4})(\d{2})(\d{2})T/.exec(attempt.stamp);
  return match ? match[1] + '-' + match[2] + '-' + match[3] : null;
}

function nextCronRun(now: Date): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), CRON_HOUR_UTC, 0, 0));
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString();
}

function buildCalendar(attempts: BackupAttempt[], now: Date): CalendarDay[] {
  const latestByDay = new Map<string, BackupAttempt>();
  for (const attempt of attempts) {
    const key = dayKey(attempt);
    if (!key) continue;
    const existing = latestByDay.get(key);
    if (!existing || attempt.stamp > existing.stamp) latestByDay.set(key, attempt);
  }
  const days: CalendarDay[] = [];
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let offset = 29; offset >= 0; offset -= 1) {
    const day = new Date(end - offset * DAY_MS);
    // Local midnight noise isn't relevant: all keys are UTC dates.
    const key = day.toISOString().slice(0, 10);
    const attempt = latestByDay.get(key);
    days.push({
      date: key,
      status: attempt ? (attempt.ok ? 'success' : 'failure') : 'missing',
      attempts: attempts.filter(a => dayKey(a) === key).length,
      lastError: attempt?.error ?? null,
      durationMs: attempt?.durationMs ?? null,
    });
  }
  return days;
}

export interface SummarizeInput {
  now: Date;
  statusDir: string;
  available: boolean;
  lastAttempt: BackupRunStatus | null;
  history: BackupAttempt[];
  restoreDrill: RestoreDrillRun | null;
  inProgress: { stamp: string; startedAt: string } | null;
}

/** Pure health derivation used by the API route and unit tests. */
export function summarizeBackupHealth(input: SummarizeInput): BackupHealthReport {
  const { now } = input;
  // The last-attempt file is authoritative for its stamp even if the history
  // append was interrupted (a half-written TSV line can otherwise claim the
  // same stamp with a wrong ok flag).
  const byStamp = new Map<string, BackupAttempt>(input.history.map(a => [a.stamp, a]));
  if (input.lastAttempt) byStamp.set(input.lastAttempt.stamp, input.lastAttempt);
  const attempts = [...byStamp.values()].sort((a, b) => a.stamp.localeCompare(b.stamp));

  const lastSuccessAttempt = [...attempts].reverse().find(a => a.ok) ?? null;
  const fallbackAttempt = attempts.length > 0 ? attempts[attempts.length - 1] : null;
  const lastAttempt: BackupRunStatus | null = input.lastAttempt
    ?? (fallbackAttempt ? {
      ...fallbackAttempt,
      dbBytes: null,
      appdataBytes: null,
      backend: null,
      checksumsOk: null,
      rowCounts: {},
      diskFreeBytes: null,
    } : null);

  let health: BackupHealth = 'UNKNOWN';
  if (!input.available) health = 'UNKNOWN';
  else if (lastAttempt && !lastAttempt.ok) health = 'FAILING';
  else if (!lastSuccessAttempt) health = 'UNKNOWN';
  else {
    const ageMs = now.getTime() - new Date(lastSuccessAttempt.finishedAt || lastSuccessAttempt.startedAt || now).getTime();
    health = ageMs > STALE_AFTER_HOURS * 60 * 60 * 1000 ? 'STALE' : 'OK';
  }

  const warnings: HealthWarning[] = [];
  if (!input.available) {
    warnings.push({
      code: 'NOT_CONFIGURED',
      severity: 'warning',
      message: 'Backup status directory is not available. Set BACKUP_STATUS_DIR or mount the backups directory read-only into the app.',
    });
  }
  if (lastAttempt && !lastAttempt.ok) {
    warnings.push({
      code: 'LAST_BACKUP_FAILED',
      severity: 'critical',
      message: `The last backup failed${lastAttempt.error ? ': ' + lastAttempt.error : '.'}`,
    });
  }
  if (input.available && !lastSuccessAttempt) {
    warnings.push({ code: 'NO_SUCCESSFUL_BACKUP', severity: 'critical', message: 'No successful backup has been recorded yet.' });
  } else if (lastSuccessAttempt) {
    const ageMs = now.getTime() - new Date(lastSuccessAttempt.finishedAt || lastSuccessAttempt.startedAt || now).getTime();
    const hours = Math.floor(ageMs / (60 * 60 * 1000));
    if (hours > STALE_AFTER_HOURS) {
      warnings.push({
        code: 'BACKUP_STALE',
        severity: 'critical',
        message: `No successful backup for ${hours} hours (expected at least every 24 hours).`,
      });
    }
  }
  // A SIGKILLed / rebooted / OOM-killed run leaves the marker behind; the page
  // then says "A backup is running (started 3 days ago)" forever next to the
  // interrupted warning. Treat a marker older than the interrupted threshold as
  // stale.
  const inProgressFresh =
    !!input.inProgress &&
    Number.isFinite(new Date(input.inProgress.startedAt).getTime()) &&
    now.getTime() - new Date(input.inProgress.startedAt).getTime() <= 2 * 60 * 60 * 1000;

  if (inProgressFresh && input.inProgress) {
    const started = new Date(input.inProgress.startedAt).getTime();
    if (Number.isFinite(started) && now.getTime() - started > 2 * 60 * 60 * 1000) {
      warnings.push({
        code: 'BACKUP_INTERRUPTED',
        severity: 'warning',
        message: 'A backup appears to have been interrupted (in-progress marker older than 2 hours).',
      });
    }
  }
  if (input.restoreDrill && !input.restoreDrill.ok) {
    warnings.push({
      code: 'RESTORE_DRILL_FAILED',
      severity: 'critical',
      message: `The last restore drill failed${input.restoreDrill.error ? ': ' + input.restoreDrill.error : '.'}`,
    });
  } else if (input.restoreDrill && input.restoreDrill.at) {
    const ageMs = now.getTime() - new Date(input.restoreDrill.at).getTime();
    if (Number.isFinite(ageMs) && ageMs > RESTORE_DRILL_WARN_DAYS * DAY_MS) {
      warnings.push({
        code: 'RESTORE_DRILL_OLD',
        severity: 'warning',
        message: `The last restore drill was run ${Math.floor(ageMs / DAY_MS)} days ago.`,
      });
    }
  } else if (input.available && lastSuccessAttempt) {
    warnings.push({
      code: 'RESTORE_DRILL_MISSING',
      severity: 'warning',
      message: 'No restore drill has been recorded yet. Run restore-drill.sh monthly to prove backups are restorable.',
    });
  }
  if (lastAttempt && typeof lastAttempt.diskFreeBytes === 'number' && lastAttempt.diskFreeBytes < LOW_DISK_BYTES) {
    warnings.push({
      code: 'LOW_DISK',
      severity: 'critical',
      message: `Low disk space where backups are stored (${Math.max(0, Math.round(lastAttempt.diskFreeBytes / (1024 * 1024)))} MB free).`,
    });
  }

  return {
    generatedAt: now.toISOString(),
    configured: input.available,
    health,
    schedule: { cron: '0 2 * * *', timezone: 'UTC', nextRun: nextCronRun(now) },
    storage: { dir: input.statusDir, available: input.available },
    lastAttempt,
    lastSuccess: lastSuccessAttempt,
    restoreDrill: input.restoreDrill,
    history: attempts.slice(-30).reverse(),
    calendar: buildCalendar(attempts, now),
    warnings,
    inProgress: inProgressFresh ? input.inProgress : null,
  };
}

async function readText(file: string): Promise<string> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return '';
  }
}

/** Read the status files (best-effort — a missing/corrupt file never fails the page). */
export async function readBackupHealthReport(statusDir: string, now: Date = new Date()): Promise<BackupHealthReport> {
  let available = false;
  try {
    await fs.access(statusDir, fs.constants.R_OK);
    available = true;
  } catch {
    available = false;
  }
  if (!available) {
    return summarizeBackupHealth({
      now, statusDir, available: false, lastAttempt: null, history: [], restoreDrill: null, inProgress: null,
    });
  }
  const [lastText, historyText, drillText, progressText] = await Promise.all([
    readText(path.join(statusDir, 'last-attempt')),
    readText(path.join(statusDir, 'history.tsv')),
    readText(path.join(statusDir, 'restore-drill')),
    readText(path.join(statusDir, 'in-progress')),
  ]);
  return summarizeBackupHealth({
    now,
    statusDir,
    available,
    lastAttempt: parseLastAttempt(parseKeyValue(lastText)),
    history: parseHistory(historyText),
    restoreDrill: parseRestoreDrill(parseKeyValue(drillText)),
    inProgress: parseInProgress(parseKeyValue(progressText)),
  });
}
