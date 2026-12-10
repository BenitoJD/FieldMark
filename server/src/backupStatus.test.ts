import { describe, expect, it } from 'vitest';
import {
  parseHistory, parseKeyValue, parseLastAttempt, parseRestoreDrill,
  summarizeBackupHealth,
} from './backupStatus';

const NOW = new Date('2026-12-10T12:00:00Z');

describe('parseKeyValue', () => {
  it('parses key=value lines and keeps values containing =', () => {
    expect(parseKeyValue('a=1\nb=x=y\n# comment\n\nbad line\nok= fine '))
      .toEqual({ a: '1', b: 'x=y', ok: ' fine ' });
  });
  it('returns an empty object for empty input', () => {
    expect(parseKeyValue('')).toEqual({});
  });
});

describe('parseHistory', () => {
  it('parses TSV attempts and skips malformed rows', () => {
    const text = [
      '20261209T020000Z\t1\t2026-12-09T02:00:00Z\t2026-12-09T02:00:10Z\t10000\t900000\t',
      'not-a-stamp\t1\tx\tx\t0\t0\t',
      '20261210T020000Z\t0\t2026-12-10T02:00:00Z\t2026-12-10T02:00:02Z\t2000\t0\tpg_dump failed',
    ].join('\n');
    const attempts = parseHistory(text);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ stamp: '20261209T020000Z', ok: true, durationMs: 10000, totalBytes: 900000 });
    expect(attempts[1]).toMatchObject({ stamp: '20261210T020000Z', ok: false, error: 'pg_dump failed' });
  });

  it('dedupes by stamp keeping the later line', () => {
    const text = '20261209T020000Z\t0\ta\tb\t1\t1\terr\n20261209T020000Z\t1\ta\tb\t2\t2\t';
    expect(parseHistory(text)).toEqual([{ stamp: '20261209T020000Z', ok: true, startedAt: 'a', finishedAt: 'b', durationMs: 2, totalBytes: 2, error: null }]);
  });
});

describe('parseLastAttempt / parseRestoreDrill', () => {
  it('parses the last-attempt file including row counts and checksums', () => {
    const attempt = parseLastAttempt(parseKeyValue([
      'stamp=20261210T020000Z', 'ok=1', 'started_at=2026-12-10T02:00:00Z',
      'finished_at=2026-12-10T02:00:10Z', 'duration_ms=10000', 'db_bytes=100',
      'appdata_bytes=200', 'total_bytes=300', 'backend=docker', 'checksums_ok=1',
      'row_counts=profiles=6..6;attendance=17..17', 'disk_free_bytes=5000000000', 'error=',
    ].join('\n')));
    expect(attempt).toMatchObject({
      stamp: '20261210T020000Z', ok: true, dbBytes: 100, appdataBytes: 200, totalBytes: 300,
      backend: 'docker', checksumsOk: true, diskFreeBytes: 5000000000,
    });
    expect(attempt?.rowCounts).toEqual({ profiles: '6..6', attendance: '17..17' });
  });

  it('returns null without a stamp or for an empty file', () => {
    expect(parseLastAttempt({})).toBeNull();
    expect(parseLastAttempt({ ok: '1' })).toBeNull();
  });

  it('parses the restore-drill status', () => {
    const drill = parseRestoreDrill(parseKeyValue('at=2026-12-10T03:00:00Z\nok=1\nbackup=20261210T020000Z\ntables=26\nchecks=6\nerror='));
    expect(drill).toMatchObject({ ok: true, backupId: '20261210T020000Z', tables: 26, checks: 6 });
    expect(parseRestoreDrill({})).toBeNull();
  });
});

describe('summarizeBackupHealth', () => {
  const healthyAttempt = {
    stamp: '20261210T020000Z', ok: true, startedAt: '2026-12-10T02:00:00Z',
    finishedAt: '2026-12-10T02:00:10Z', durationMs: 10000, totalBytes: 900000,
    error: null, dbBytes: 800000, appdataBytes: 100000, backend: 'docker',
    checksumsOk: true, rowCounts: { profiles: '6..6' }, diskFreeBytes: 10 * 1024 ** 3,
  };
  const base = {
    now: NOW, statusDir: '/app/data/backups/status', available: true,
    lastAttempt: healthyAttempt, history: [healthyAttempt],
    restoreDrill: { at: '2026-12-09T03:00:00Z', ok: true, backupId: '20261209T020000Z', startedAt: null, finishedAt: null, durationMs: 30000, tables: 26, checks: 6, error: null },
    inProgress: null,
  };

  it('reports OK for a fresh successful backup with a recent restore drill', () => {
    const report = summarizeBackupHealth(base);
    expect(report.health).toBe('OK');
    expect(report.warnings).toEqual([]);
    expect(report.lastSuccess?.stamp).toBe('20261210T020000Z');
    expect(report.calendar).toHaveLength(30);
    expect(report.calendar[report.calendar.length - 1]).toMatchObject({ date: '2026-12-10', status: 'success' });
    expect(report.schedule.timezone).toBe('UTC');
    expect(new Date(report.schedule.nextRun).toISOString()).toBe('2026-12-11T02:00:00.000Z');
  });

  it('reports FAILING when the latest attempt failed', () => {
    const failed = { ...healthyAttempt, stamp: '20261211T020000Z', ok: false, error: 'pg_dump failed' };
    const report = summarizeBackupHealth({ ...base, lastAttempt: failed, history: [healthyAttempt, failed] });
    expect(report.health).toBe('FAILING');
    expect(report.warnings.map(w => w.code)).toContain('LAST_BACKUP_FAILED');
    expect(report.warnings.find(w => w.code === 'LAST_BACKUP_FAILED')?.severity).toBe('critical');
  });

  it('reports STALE when the last success is older than 26 hours', () => {
    const old = { ...healthyAttempt, stamp: '20261208T020000Z', finishedAt: '2026-12-08T02:00:10Z' };
    const report = summarizeBackupHealth({ ...base, lastAttempt: old, history: [old] });
    expect(report.health).toBe('STALE');
    expect(report.warnings.map(w => w.code)).toContain('BACKUP_STALE');
    expect(report.calendar.find(d => d.date === '2026-12-08')?.status).toBe('success');
    expect(report.calendar.find(d => d.date === '2026-12-09')?.status).toBe('missing');
  });

  it('reports UNKNOWN when not configured', () => {
    const report = summarizeBackupHealth({ ...base, available: false, lastAttempt: null, history: [], restoreDrill: null });
    expect(report.health).toBe('UNKNOWN');
    expect(report.configured).toBe(false);
    expect(report.warnings.map(w => w.code)).toContain('NOT_CONFIGURED');
  });

  it('warns about a missing/failed restore drill and low disk', () => {
    const lowDisk = { ...healthyAttempt, diskFreeBytes: 100 * 1024 * 1024 };
    const report = summarizeBackupHealth({ ...base, lastAttempt: lowDisk, history: [lowDisk], restoreDrill: null });
    expect(report.warnings.map(w => w.code)).toEqual(expect.arrayContaining(['RESTORE_DRILL_MISSING', 'LOW_DISK']));
    const failedDrill = { ...base.restoreDrill, ok: false, error: 'restore failed' };
    const report2 = summarizeBackupHealth({ ...base, restoreDrill: failedDrill });
    expect(report2.warnings.find(w => w.code === 'RESTORE_DRILL_FAILED')?.severity).toBe('critical');
  });

  it('keeps at most 30 history entries newest first', () => {
    const history = Array.from({ length: 40 }, (_, i) => ({
      ...healthyAttempt,
      stamp: '202601' + String(1 + Math.floor(i / 10)).padStart(2, '0') + 'T0200' + String(i % 60).padStart(2, '0') + 'Z',
      ok: true,
    }));
    const report = summarizeBackupHealth({ ...base, history, lastAttempt: history[history.length - 1] });
    expect(report.history).toHaveLength(30);
    expect(report.history[0].stamp >= report.history[29].stamp).toBe(true);
  });
});
