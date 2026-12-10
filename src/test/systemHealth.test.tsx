import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SystemHealth from '../pages/SystemHealth';

const state = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('../services/systemHealth.service', () => ({
  systemHealthService: { get: state.get },
}));

const day = (offset: number): string => {
  const base = Date.UTC(2026, 11, 10);
  return new Date(base - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
};

const attempt = (overrides: Record<string, any> = {}) => ({
  stamp: '20261210T020000Z',
  ok: true,
  startedAt: '2026-12-10T02:00:00Z',
  finishedAt: '2026-12-10T02:00:10Z',
  durationMs: 10_000,
  totalBytes: 900_000,
  error: null,
  dbBytes: 800_000,
  appdataBytes: 100_000,
  backend: 'docker',
  checksumsOk: true,
  rowCounts: { profiles: '6..6', attendance: '17..17' },
  diskFreeBytes: 10 * 1024 ** 3,
  ...overrides,
});

const report = (overrides: Record<string, any> = {}) => ({
  generatedAt: '2026-12-10T12:00:00Z',
  configured: true,
  health: 'OK',
  schedule: { cron: '0 2 * * *', timezone: 'UTC', nextRun: '2026-12-11T02:00:00Z' },
  storage: { dir: '/app/data/backups/status', available: true },
  lastAttempt: attempt(),
  lastSuccess: attempt(),
  restoreDrill: {
    at: '2026-12-09T03:00:00Z', ok: true, backupId: '20261209T020000Z',
    startedAt: '2026-12-09T03:00:00Z', finishedAt: '2026-12-09T03:00:32Z',
    durationMs: 32_000, tables: 26, checks: 6, error: null,
  },
  history: [attempt()],
  calendar: Array.from({ length: 30 }, (_, index) => ({
    date: day(29 - index),
    status: 'success',
    attempts: 1,
    lastError: null,
    durationMs: 10_000,
  })),
  warnings: [],
  inProgress: null,
  ...overrides,
});

beforeEach(() => {
  state.get.mockReset();
  state.get.mockResolvedValue(report());
});

afterEach(() => cleanup());

describe('SystemHealth page', () => {
  it('renders the healthy report, cards, calendar and history', async () => {
    render(<SystemHealth />);
    await waitFor(() => expect(screen.getByText('Backups healthy')).toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'System Health' })).toBeInTheDocument();
    expect(screen.getByText('Last backup')).toBeInTheDocument();
    expect(screen.getByText('Restore drill')).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.getAllByText('26').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('listitem')).toHaveLength(30);
    expect(screen.getAllByText('Success').length).toBeGreaterThan(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a failing banner, the error and a critical warning', async () => {
    state.get.mockResolvedValue(report({
      health: 'FAILING',
      lastAttempt: attempt({ ok: false, error: 'pg_dump failed', checksumsOk: false }),
      warnings: [{ code: 'LAST_BACKUP_FAILED', severity: 'critical', message: 'The last backup failed: pg_dump failed' }],
    }));
    render(<SystemHealth />);
    await waitFor(() => expect(screen.getByText('Last backup failed')).toBeInTheDocument());
    expect(screen.getAllByText(/pg_dump failed/).length).toBeGreaterThan(0);
    expect(screen.getByText('The last backup failed: pg_dump failed')).toBeInTheDocument();
  });

  it('shows the stale state', async () => {
    state.get.mockResolvedValue(report({
      health: 'STALE',
      lastAttempt: attempt({ stamp: '20261208T020000Z', finishedAt: '2026-12-08T02:00:10Z' }),
      lastSuccess: attempt({ stamp: '20261208T020000Z', finishedAt: '2026-12-08T02:00:10Z' }),
      warnings: [{ code: 'BACKUP_STALE', severity: 'critical', message: 'No successful backup for 76 hours.' }],
    }));
    render(<SystemHealth />);
    await waitFor(() => expect(screen.getByText('Backups are stale')).toBeInTheDocument());
    expect(screen.getByText('No successful backup for 76 hours.')).toBeInTheDocument();
  });

  it('explains how to connect monitoring when it is not configured', async () => {
    state.get.mockResolvedValue(report({
      configured: false,
      health: 'UNKNOWN',
      lastAttempt: null,
      lastSuccess: null,
      restoreDrill: null,
      history: [],
      calendar: [],
      warnings: [{ code: 'NOT_CONFIGURED', severity: 'warning', message: 'Backup status directory is not available.' }],
    }));
    render(<SystemHealth />);
    await waitFor(() => expect(screen.getByText('Backup monitoring is not connected yet')).toBeInTheDocument());
    expect(screen.getByText('Backup status directory is not available.')).toBeInTheDocument();
    expect(screen.queryByText('Backups healthy')).toBeNull();
  });

  it('shows an error with retry and recovers', async () => {
    state.get.mockRejectedValueOnce(new Error('network down'));
    state.get.mockResolvedValue(report());
    render(<SystemHealth />);
    await waitFor(() => expect(screen.getByText('Could not load system health')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Backups healthy')).toBeInTheDocument());
  });

  it('refreshes on demand', async () => {
    render(<SystemHealth />);
    await waitFor(() => expect(screen.getByText('Backups healthy')).toBeInTheDocument());
    expect(state.get).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(2));
  });
});
