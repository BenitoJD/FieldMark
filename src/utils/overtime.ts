import type { Attendance, AppConfig, OvertimeStatus } from '../types';

/**
 * Client-side defaults for the overtime policy. The server applies the same
 * defaults when app_config has no overtime keys yet, so these values are only
 * used for form placeholders and explanatory copy.
 */
export const OVERTIME_DEFAULTS = {
  minimumMinutes: 30,
  graceMinutes: 0,
  roundingMinutes: 15,
  maxMinutesPerDay: 240,
} as const;

/** Counted overtime on a record, normalised to a non-negative integer. */
export const overtimeMinutesOf = (
  record: Pick<Attendance, 'overtimeMinutes'> | null | undefined,
): number => {
  const n = Number(record?.overtimeMinutes);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
};

export const OVERTIME_STATUS_LABELS: Record<OvertimeStatus, string> = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
};

/** Approval state, treating legacy/absent rows as pending. */
export const overtimeStatusOf = (
  record: Pick<Attendance, 'overtimeStatus'> | null | undefined,
): OvertimeStatus => record?.overtimeStatus || 'PENDING';

/**
 * Payable minutes for a record. Only approved overtime counts; the frozen
 * approved amount is authoritative, falling back to the calculated amount for
 * approvals made before the freeze column existed.
 */
export const approvedOvertimeMinutesOf = (
  record: Pick<Attendance, 'overtimeMinutes' | 'overtimeStatus' | 'overtimeApprovedMinutes'> | null | undefined,
): number => {
  if (overtimeStatusOf(record) !== 'APPROVED') return 0;
  const approved = Number(record?.overtimeApprovedMinutes);
  if (Number.isFinite(approved) && approved > 0) return Math.trunc(approved);
  return overtimeMinutesOf(record);
};

/** "1h 30m" / "45m" / "0m" — safe for tables, badges and exports. */
export const formatOvertime = (minutes: number | null | undefined): string => {
  const n = Number(minutes);
  const total = Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${mins}m`;
};

/** Decimal hours (2 dp) for report/CSV columns. */
export const overtimeHours = (minutes: number | null | undefined): number => {
  const n = Number(minutes);
  const total = Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
  return Math.round((total / 60) * 100) / 100;
};

/** Overtime tracking is on unless the organisation explicitly turned it off. */
export const isOvertimeEnabled = (config: AppConfig | null | undefined): boolean =>
  config?.overtimeEnabled !== false;

export interface OvertimeTotals {
  totalMinutes: number;
  /** Distinct employee-day pairs that carry overtime. */
  daysWithOvertime: number;
  employeesWithOvertime: number;
}

/** Aggregate a set of attendance records (already filtered to a period). */
export const summarizeOvertime = (records: Attendance[]): OvertimeTotals => {
  let totalMinutes = 0;
  const days = new Set<string>();
  const people = new Set<string>();

  for (const record of records) {
    const minutes = overtimeMinutesOf(record);
    if (minutes <= 0) continue;
    const person = record.profileId || record.employeeId || record.id;
    totalMinutes += minutes;
    days.add(`${person}_${record.date}`);
    people.add(person);
  }

  return {
    totalMinutes,
    daysWithOvertime: days.size,
    employeesWithOvertime: people.size,
  };
};
