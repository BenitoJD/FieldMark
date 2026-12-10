import { describe, expect, it } from 'vitest';
import {
  absoluteTime, dayGroupOf, daysAgo, groupByDay, relativeTime,
} from '../utils/notificationTime';

const now = new Date(2026, 11, 10, 15, 0, 0); // 10 Dec 2026, 15:00 local
const iso = (date: Date): string => date.toISOString();
const shift = (base: Date, ms: number): Date => new Date(base.getTime() - ms);

describe('relativeTime', () => {
  it('labels recent timestamps', () => {
    expect(relativeTime(iso(shift(now, 10_000)), now)).toBe('Just now');
    expect(relativeTime(iso(shift(now, 5 * 60_000)), now)).toBe('5m ago');
    expect(relativeTime(iso(shift(now, 3 * 3_600_000)), now)).toBe('3h ago');
    expect(relativeTime(iso(shift(now, 2 * 86_400_000)), now)).toBe('2d ago');
  });

  it('falls back to a locale date after a week', () => {
    const label = relativeTime(iso(shift(now, 10 * 86_400_000)), now);
    expect(label).not.toMatch(/ago/);
    expect(label.length).toBeGreaterThan(0);
  });

  it('returns an empty string for missing/invalid input', () => {
    expect(relativeTime('', now)).toBe('');
    expect(relativeTime('not-a-date', now)).toBe('');
    expect(relativeTime(null, now)).toBe('');
  });

  it('never returns a negative relative time for future timestamps', () => {
    expect(relativeTime(iso(new Date(now.getTime() + 60_000)), now)).toBe('Just now');
  });
});

describe('day grouping', () => {
  it('computes whole local days', () => {
    expect(daysAgo(iso(new Date(2026, 11, 10, 1, 0)), now)).toBe(0);
    expect(daysAgo(iso(new Date(2026, 11, 9, 23, 0)), now)).toBe(1);
    expect(daysAgo(iso(new Date(2026, 11, 1, 12, 0)), now)).toBe(9);
    expect(daysAgo('nope', now)).toBeNull();
  });

  it('classifies today / yesterday / earlier', () => {
    expect(dayGroupOf(iso(new Date(2026, 11, 10, 9, 0)), now)).toBe('today');
    expect(dayGroupOf(iso(new Date(2026, 11, 9, 9, 0)), now)).toBe('yesterday');
    expect(dayGroupOf(iso(new Date(2026, 11, 1, 9, 0)), now)).toBe('earlier');
    expect(dayGroupOf('garbage', now)).toBe('earlier');
  });

  it('groups sorted notifications preserving order and omitting empty groups', () => {
    const items = [
      { id: 'a', created: iso(new Date(2026, 11, 10, 14, 0)) },
      { id: 'b', created: iso(new Date(2026, 11, 10, 9, 0)) },
      { id: 'c', created: iso(new Date(2026, 11, 9, 9, 0)) },
      { id: 'd', created: iso(new Date(2026, 11, 1, 9, 0)) },
    ];
    const groups = groupByDay(items, item => item.created, now);
    expect(groups.map(group => group.key)).toEqual(['today', 'yesterday', 'earlier']);
    expect(groups[0].label).toBe('Today');
    expect(groups[0].items.map(item => item.id)).toEqual(['a', 'b']);
    expect(groups[2].items.map(item => item.id)).toEqual(['d']);
  });

  it('returns no groups for an empty list', () => {
    expect(groupByDay([], () => iso(now), now)).toEqual([]);
  });
});

describe('absoluteTime', () => {
  it('formats a full timestamp and tolerates bad input', () => {
    expect(absoluteTime(iso(now))).toMatch(/2026/);
    expect(absoluteTime(null)).toBe('');
    expect(absoluteTime('nope')).toBe('');
  });
});
