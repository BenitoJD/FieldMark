/**
 * Overtime policy and calculation.
 *
 * The app already records a check-in and check-out for every duty session and
 * every employee is attached to a shift. Overtime therefore does not need a
 * second timesheet: it is the time worked in a session beyond the scheduled
 * length of that employee's shift.
 *
 *   worked minutes = check_out - check_in
 *   raw overtime   = worked minutes - shift length
 *
 * The raw value is then shaped by the organisation's policy:
 *   - grace:    ignore the first N minutes of extra time
 *   - minimum:  do not record overtime shorter than N minutes
 *   - rounding: round DOWN to the nearest N minutes
 *   - maximum:  cap a single day at N minutes (0 = no cap)
 *
 * Auto-closed sessions are excluded: when the nightly cron closes a forgotten
 * check-out at the shift's auto-close time, the extra hours are an artifact of
 * the close, not overtime the employee worked.
 *
 * This module is deliberately dependency-free so it can be unit-tested and
 * imported from the API without pulling in the database or Express.
 */

export interface OvertimePolicy {
  /** Master switch. Overtime is computed for every row when false. */
  enabled: boolean;
  /** Extra time below this many minutes is not counted. */
  minimumMinutes: number;
  /** Minutes after the shift length that are ignored before overtime starts. */
  graceMinutes: number;
  /** Round counted overtime DOWN to a multiple of this many minutes (0/1 = no rounding). */
  roundingMinutes: number;
  /** Hard cap per attendance record. 0 means no cap. */
  maxMinutesPerDay: number;
}

export const DEFAULT_OVERTIME_POLICY: OvertimePolicy = {
  enabled: true,
  minimumMinutes: 30,
  graceMinutes: 0,
  roundingMinutes: 15,
  maxMinutesPerDay: 240,
};

/**
 * Remarks appended to sessions that were closed on the employee's behalf.
 * Includes the CLIENT fallback marker from workdaySessionManager
 * (' [System: Auto-closed — no check-out recorded]'): case and wording differ
 * from the cron marker, and an unrecognised auto-close counts as real work —
 * a 23:59 auto-close produced hours of phantom overtime awaiting approval.
 */
export const AUTO_CLOSE_MARKERS = [
  '[System: Auto-Closed]',
  '[System: Max Time Reached]',
  '[System: Auto-closed',
] as const;

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};

/**
 * Read the overtime keys out of the organisation's app_config JSON. Unknown or
 * malformed values fall back to the defaults, so an older org that has never
 * opened the settings screen still gets sensible behaviour.
 */
export function resolveOvertimePolicy(config: unknown): OvertimePolicy {
  let cfg: any = config;
  if (typeof cfg === 'string') {
    try {
      cfg = JSON.parse(cfg);
    } catch {
      cfg = {};
    }
  }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) cfg = {};

  return {
    enabled: cfg.overtimeEnabled !== false,
    minimumMinutes: clampInt(cfg.overtimeMinimumMinutes, DEFAULT_OVERTIME_POLICY.minimumMinutes, 0, 1440),
    graceMinutes: clampInt(cfg.overtimeGraceMinutes, DEFAULT_OVERTIME_POLICY.graceMinutes, 0, 1440),
    roundingMinutes: clampInt(cfg.overtimeRoundingMinutes, DEFAULT_OVERTIME_POLICY.roundingMinutes, 0, 1440),
    maxMinutesPerDay: clampInt(cfg.overtimeMaxMinutesPerDay, DEFAULT_OVERTIME_POLICY.maxMinutesPerDay, 0, 1440),
  };
}

/**
 * Human-readable duration for notifications and messages: "1h 30m", "45m",
 * "2h", "0m". Kept here so the API uses one consistent format.
 */
export function formatOvertimeMinutes(minutes: number): string {
  const total = Number.isFinite(minutes) ? Math.max(0, Math.trunc(minutes)) : 0;
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${mins}m`;
}

/** True when the session was closed by the system instead of the employee. */
export function isAutoClosedRemarks(remarks?: string | null): boolean {
  if (!remarks) return false;
  return AUTO_CLOSE_MARKERS.some((marker) => remarks.includes(marker));
}

const toMillis = (value: Date | string | null | undefined): number | null => {
  if (value == null || value === '') return null;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
};

export interface OvertimeInput {
  checkIn: Date | string | null | undefined;
  checkOut: Date | string | null | undefined;
  /** Scheduled shift length in minutes (handles overnight shifts). */
  shiftMinutes: number | string | null | undefined;
  remarks?: string | null;
  policy?: OvertimePolicy;
}

/**
 * Counted overtime minutes for one attendance session. Always a non-negative
 * integer; 0 when the policy is off, the session is incomplete, it was
 * auto-closed, or the extra time does not clear the policy thresholds.
 */
export function computeOvertimeMinutes(input: OvertimeInput): number {
  const policy = input.policy ?? DEFAULT_OVERTIME_POLICY;
  if (!policy.enabled) return 0;
  if (isAutoClosedRemarks(input.remarks)) return 0;

  const checkInMs = toMillis(input.checkIn);
  const checkOutMs = toMillis(input.checkOut);
  if (checkInMs == null || checkOutMs == null || checkOutMs <= checkInMs) return 0;

  const shiftMinutes = Number(input.shiftMinutes);
  if (!Number.isFinite(shiftMinutes) || shiftMinutes <= 0) return 0;

  const workedMinutes = Math.floor((checkOutMs - checkInMs) / 60000);
  let overtime = workedMinutes - shiftMinutes - policy.graceMinutes;

  if (overtime < policy.minimumMinutes) return 0;

  if (policy.roundingMinutes > 1) {
    overtime = Math.floor(overtime / policy.roundingMinutes) * policy.roundingMinutes;
  }
  if (policy.maxMinutesPerDay > 0) {
    overtime = Math.min(overtime, policy.maxMinutesPerDay);
  }

  return Math.max(0, Math.trunc(overtime));
}
