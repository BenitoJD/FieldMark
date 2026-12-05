/**
 * Calendar-date helpers.
 *
 * NEVER derive a calendar date with `toISOString()` — that converts to UTC and
 * shifts the day for users east of UTC (e.g. an IST punch at 01:19 becomes the
 * previous day). All attendance/leave/report date keys go through this module.
 *
 * Dates are computed in the organization's timezone when it is known (set from
 * the login/me/app-config payloads), otherwise in the device's local timezone.
 */

const TZ_STORAGE_KEY = 'gw-org-timezone';

export function setOrgTimeZone(timeZone?: string | null): void {
  try {
    if (timeZone) localStorage.setItem(TZ_STORAGE_KEY, timeZone);
  } catch {
    /* storage unavailable */
  }
}

export function getOrgTimeZone(): string | undefined {
  try {
    return localStorage.getItem(TZ_STORAGE_KEY) || undefined;
  } catch {
    return undefined;
  }
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

function ymdInTimeZone(date: Date, timeZone: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value;
    const y = get('year');
    const m = get('month');
    const d = get('day');
    if (y && m && d) return `${y}-${m}-${d}`;
    return null;
  } catch {
    return null;
  }
}

/** Format a Date as YYYY-MM-DD (organization timezone when known, else local). */
export function toYMD(date: Date = new Date()): string {
  const tz = getOrgTimeZone();
  if (tz) {
    const inTz = ymdInTimeZone(date, tz);
    if (inTz) return inTz;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Today's calendar date as YYYY-MM-DD. */
export const todayYMD = (): string => toYMD(new Date());

/** Parse a YYYY-MM-DD string into a local-midnight Date. */
export function ymdToDate(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y || 1970, (m || 1) - 1, d || 1);
}

/** Add (or subtract) whole days from a YYYY-MM-DD key. */
export function addDaysYMD(ymd: string, days: number): string {
  const date = ymdToDate(ymd);
  date.setDate(date.getDate() + days);
  return toYMD(date);
}

/** Current local clock time as HH:mm (24h) — used for punch timestamps. */
export function currentTimeHM(date: Date = new Date()): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
