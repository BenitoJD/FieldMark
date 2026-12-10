import { api } from './api';

export type BackupHealth = 'OK' | 'FAILING' | 'STALE' | 'UNKNOWN';
export type BackupDayStatus = 'success' | 'failure' | 'missing';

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
  status: BackupDayStatus;
  attempts: number;
  lastError: string | null;
  durationMs: number | null;
}

export interface SystemHealthReport {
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

export const systemHealthService = {
  /** Admin-only read-only report; the server assembles it from backup status files. */
  async get(): Promise<SystemHealthReport> {
    return api.get<SystemHealthReport>('/api/ops/system-health');
  },
};
