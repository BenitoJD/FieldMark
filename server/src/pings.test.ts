import { describe, expect, it } from 'vitest';
import { filterAndDedupePings, type NormalizedPing } from './routes/pings.routes';

describe('filterAndDedupePings', () => {
  const startMs = Date.parse('2026-12-10T04:00:00.000Z');
  const endMs = Date.parse('2026-12-10T18:29:00.000Z');

  it('accepts in-session pings and marks sessionClosed=false when open', () => {
    const pings: NormalizedPing[] = [
      { latitude: 8.17, longitude: 77.43, accuracy: 15, captured_at: '2026-12-10T04:15:00.000Z' },
      { latitude: 8.18, longitude: 77.44, accuracy: 20, captured_at: '2026-12-10T04:30:00.000Z' },
    ];
    const res = filterAndDedupePings(pings, startMs, null);
    expect(res.sessionClosed).toBe(false);
    expect(res.dropped).toBe(0);
    expect(res.accepted).toHaveLength(2);
  });

  it('reports sessionClosed=true and counts dropped post-checkout pings', () => {
    const pings: NormalizedPing[] = [
      { latitude: 8.17, longitude: 77.43, accuracy: 15, captured_at: '2026-12-10T17:00:00.000Z' },
      { latitude: 8.25, longitude: 77.43, accuracy: 12, captured_at: '2026-12-11T02:15:00.000Z' },
      { latitude: 8.25, longitude: 77.43, accuracy: 12, captured_at: '2026-12-11T02:38:00.000Z' },
    ];
    const res = filterAndDedupePings(pings, startMs, endMs);
    expect(res.sessionClosed).toBe(true);
    expect(res.accepted).toHaveLength(1);
    expect(res.dropped).toBe(2);
  });

  it('deduplicates identical captured_at timestamps within a single batch', () => {
    const pings: NormalizedPing[] = [
      { latitude: 8.24584, longitude: 77.43243, accuracy: 100, captured_at: '2026-12-10T15:56:13.880Z' },
      { latitude: 8.24584, longitude: 77.43243, accuracy: 100, captured_at: '2026-12-10T15:56:13.880Z' },
    ];
    const res = filterAndDedupePings(pings, startMs, null);
    expect(res.accepted).toHaveLength(1);
    expect(res.dropped).toBe(0);
  });

  it('honours the 60-second grace window around check-in and check-out', () => {
    const pings: NormalizedPing[] = [
      { latitude: 8.17, longitude: 77.43, accuracy: 10, captured_at: '2026-12-10T03:59:10.000Z' },
      { latitude: 8.17, longitude: 77.43, accuracy: 10, captured_at: '2026-12-10T03:58:00.000Z' },
      { latitude: 8.17, longitude: 77.43, accuracy: 10, captured_at: '2026-12-10T18:29:50.000Z' },
      { latitude: 8.17, longitude: 77.43, accuracy: 10, captured_at: '2026-12-10T18:31:00.000Z' },
    ];
    const res = filterAndDedupePings(pings, startMs, endMs);
    expect(res.accepted.map((p) => p.captured_at)).toEqual([
      '2026-12-10T03:59:10.000Z',
      '2026-12-10T18:29:50.000Z',
    ]);
    expect(res.dropped).toBe(2);
  });
});
