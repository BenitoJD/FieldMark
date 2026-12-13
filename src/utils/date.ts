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

/** Clock time (HH:mm) of an instant in a specific timezone. */
export function hmInTimeZone(date: Date, timeZone: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value;
    const h = get('hour');
    const m = get('minute');
    if (!h || !m) return null;
    return `${h === '24' ? '00' : h}:${m}`;
  } catch {
    return null;
  }
}

/** Clock time (HH:mm) of an instant in the organization timezone (device zone fallback). */
export function currentTimeHMInOrgZone(date: Date = new Date()): string {
  const tz = getOrgTimeZone();
  if (tz) {
    const hm = hmInTimeZone(date, tz);
    if (hm) return hm;
  }
  return currentTimeHM(date);
}

/**
 * Convert an organization-local wall clock (YYYY-MM-DD + HH:mm[:ss]) into a
 * real UTC instant (ISO string).
 *
 * `new Date('2026-12-10T09:15')` parses in the DEVICE zone, which silently
 * shifts the punch when the device zone differs from the organization's (a
 * travelling manager, a phone stuck on UTC). This resolves the correct offset
 * for that wall time in `timeZone` iteratively, DST-safe.
 */
export function orgWallClockToISO(dateYMD: string, hhmm: string, timeZone?: string | null): string | null {
  const tz = timeZone || getOrgTimeZone();
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(hhmm || '').trim());
  if (!match || !/^\d{4}-\d{2}-\d{2}$/.test(dateYMD)) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = Number(match[3] || '0');
  if (h > 23 || m > 59 || s > 59) return null;

  const asUtcMs = Date.UTC(
    Number(dateYMD.slice(0, 4)),
    Number(dateYMD.slice(5, 7)) - 1,
    Number(dateYMD.slice(8, 10)),
    h,
    m,
    s,
  );

  if (!tz) return new Date(asUtcMs).toISOString();

  // Solve for the offset: guess UTC, measure the zone's wall clock, correct.
  let guess = asUtcMs;
  for (let i = 0; i < 3; i += 1) {
    const wallClock = Date.UTC(
      Number(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date(guess))
        .find((p) => p.type === 'year')!.value),
      Number(new Intl.DateTimeFormat('en-CA', { timeZone: tz, month: '2-digit' })
        .formatToParts(new Date(guess))
        .find((p) => p.type === 'month')!.value) - 1,
      Number(new Intl.DateTimeFormat('en-CA', { timeZone: tz, day: '2-digit' })
        .formatToParts(new Date(guess))
        .find((p) => p.type === 'day')!.value),
      Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false })
        .formatToParts(new Date(guess))
        .find((p) => p.type === 'hour')!.value) % 24,
      Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, minute: '2-digit' })
        .formatToParts(new Date(guess))
        .find((p) => p.type === 'minute')!.value),
      Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, second: '2-digit' })
        .formatToParts(new Date(guess))
        .find((p) => p.type === 'second')!.value),
    );
    const delta = asUtcMs - wallClock;
    if (delta === 0) break;
    guess += delta;
  }
  return new Date(guess).toISOString();
}
