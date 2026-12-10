/**
 * Human-friendly timestamps and day grouping for notification feeds.
 * Pure functions with an injectable clock so they can be unit-tested.
 */

export type DayGroupKey = 'today' | 'yesterday' | 'earlier';

export const DAY_GROUP_LABELS: Record<DayGroupKey, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  earlier: 'Earlier',
};

const startOfLocalDay = (date: Date): number =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Whole local days between the timestamp and now (today = 0). */
export const daysAgo = (iso: string, now: Date = new Date()): number | null => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const diff = startOfLocalDay(now) - startOfLocalDay(date);
  return Math.round(diff / 86_400_000);
};

export const dayGroupOf = (iso: string, now: Date = new Date()): DayGroupKey => {
  const days = daysAgo(iso, now);
  if (days === null || days > 1) return 'earlier';
  return days <= 0 ? 'today' : 'yesterday';
};

/**
 * Relative label used in lists: "Just now", "5m ago", "3h ago", "2d ago",
 * then a locale date for anything older than a week.
 */
export const relativeTime = (iso: string | null | undefined, now: Date = new Date()): string => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const seconds = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 1000));
  if (seconds < 45) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return String(Math.max(1, minutes)) + 'm ago';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return String(hours) + 'h ago';
  const days = Math.floor(hours / 24);
  if (days < 7) return String(days) + 'd ago';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

/** Full timestamp for the title attribute / screen-reader text. */
export const absoluteTime = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export interface DayGroup<T> {
  key: DayGroupKey;
  label: string;
  items: T[];
}

/**
 * Group already-sorted (newest first) notifications into Today / Yesterday /
 * Earlier buckets, preserving order inside each bucket and omitting empty ones.
 */
export const groupByDay = <T>(
  items: T[],
  getCreated: (item: T) => string,
  now: Date = new Date(),
): DayGroup<T>[] => {
  const groups: DayGroup<T>[] = [];
  const byKey = new Map<DayGroupKey, DayGroup<T>>();
  for (const item of items) {
    const key = dayGroupOf(getCreated(item), now);
    let group = byKey.get(key);
    if (!group) {
      group = { key, label: DAY_GROUP_LABELS[key], items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
};
