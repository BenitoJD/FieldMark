import React, { useEffect, useMemo, useState } from 'react';
import {
  Timer, CalendarDays, Download, RefreshCw, Clock, ShieldCheck, ClipboardCheck, X,
  RotateCcw, Info, FileSpreadsheet,
} from 'lucide-react';
import { hrService } from '../services/hrService';
import { attendanceService } from '../services/attendance.service';
import { Attendance, AppConfig, OvertimeStatus, User } from '../types';
import { getDateRangeFromPreset, toLocalYMD } from '../utils/attendanceUtils';
import { ymdToDate } from '../utils/date';
import {
  OVERTIME_DEFAULTS, OVERTIME_STATUS_LABELS, approvedOvertimeMinutesOf, formatOvertime,
  isOvertimeEnabled, overtimeHours, overtimeMinutesOf, overtimeStatusOf,
} from '../utils/overtime';
import { csvCell } from '../utils/csv';
import { downloadFile } from '../utils/downloadFile';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useToast } from '../context/ToastContext';

interface OvertimeProps {
  user: User;
}

type StatusFilter = 'ALL' | OvertimeStatus;

const PRESETS = [
  { id: 'THIS_WEEK', label: 'This week' },
  { id: 'THIS_MONTH', label: 'This month' },
  { id: 'LAST_MONTH', label: 'Last month' },
  { id: 'THIS_YEAR', label: 'This year' },
];

const STATUS_FILTERS: { id: StatusFilter; label: string }[] = [
  { id: 'ALL', label: 'All' },
  { id: 'PENDING', label: 'Pending' },
  { id: 'APPROVED', label: 'Approved' },
  { id: 'REJECTED', label: 'Rejected' },
];

const STATUS_STYLES: Record<OvertimeStatus, string> = {
  PENDING: 'bg-amber-50 text-amber-700',
  APPROVED: 'bg-emerald-50 text-emerald-700',
  REJECTED: 'bg-rose-50 text-rose-700',
};

const STATUS_PILL = 'inline-flex w-fit items-center rounded-lg px-2.5 py-1 text-[9px] font-semibold uppercase tracking-widest';

/** Approval badge plus the approved amount / decision note shown under it. */
const OvertimeStatusCell: React.FC<{
  record: Attendance;
  status: OvertimeStatus;
  calculated: number;
  approved: number;
}> = ({ record, status, calculated, approved }) => (
  <div className="flex flex-col items-start gap-1">
    <span className={`${STATUS_PILL} whitespace-nowrap ${STATUS_STYLES[status]}`}>
      {OVERTIME_STATUS_LABELS[status]}
    </span>
    {status === 'APPROVED' && approved !== calculated && (
      <span className="text-[10px] font-semibold text-emerald-700">
        Approved {formatOvertime(approved)}
      </span>
    )}
    {status !== 'PENDING' && record.overtimeDecidedByName && (
      <span className="text-[10px] text-slate-400">by {record.overtimeDecidedByName}</span>
    )}
  </div>
);

const personKey = (record: Attendance): string =>
  record.profileId || record.employeeId || record.id;

const formatRecordDate = (value: string): string =>
  // Date-only strings parse as UTC midnight; format from the calendar parts so
  // an organization west of UTC never shows the previous day.
  ymdToDate(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * Overtime is derived from the attendance records the app already stores:
 * time worked beyond the employee's scheduled shift length, shaped by the
 * organisation's grace / minimum / rounding / cap policy. There is no separate
 * overtime timesheet to maintain. ADMIN/HR approve or reject each calculated
 * entry; the approved amount is frozen so later edits cannot silently change it.
 */
const Overtime: React.FC<OvertimeProps> = ({ user }) => {
  const { showToast } = useToast();
  const initialRange = getDateRangeFromPreset('THIS_MONTH');
  const isApprover = user.role === 'ADMIN' || user.role === 'HR';
  // 768px is the breakpoint where the entries table starts to fit comfortably.
  const isTabletUp = useMediaQuery('(min-width: 768px)', true);

  const [preset, setPreset] = useState('THIS_MONTH');
  const [startDate, setStartDate] = useState(initialRange.startDate);
  const [endDate, setEndDate] = useState(initialRange.endDate);
  const [personFilter, setPersonFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [attendance, setAttendance] = useState<Attendance[]>([]);
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isExporting, setIsExporting] = useState(false);

  // Approval dialog state.
  const [reviewing, setReviewing] = useState<Attendance | null>(null);
  const [reviewMinutes, setReviewMinutes] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [isReviewSaving, setIsReviewSaving] = useState(false);

  const closeReview = () => {
    if (!isReviewSaving) setReviewing(null);
  };
  const reviewDialog = useDialogA11y({ open: Boolean(reviewing), onClose: closeReview });

  const load = async () => {
    setIsLoading(true);
    // Overtime and its approval state are computed at read time, so never
    // serve this report from the shared attendance cache after an approval or
    // a settings change.
    attendanceService.clearCache();
    try {
      // One fetch covers every preset; the page filters in memory like the
      // reports screen so switching periods is instant.
      const yearAgo = new Date();
      yearAgo.setDate(yearAgo.getDate() - 365);
      const yearAgoKey = toLocalYMD(yearAgo);
      const startOfYear = `${new Date().getFullYear()}-01-01`;
      const since = startOfYear < yearAgoKey ? startOfYear : yearAgoKey;

      const [records, config] = await Promise.all([
        hrService.getAttendance({ since, maxRows: 10000, skipSelfieUrls: true }),
        hrService.getConfig().catch(() => null),
      ]);
      setAttendance(records);
      setAppConfig(config);
    } catch (err: any) {
      if (err?.status !== 403) console.error('Overtime load failed', err);
      showToast('Could not load overtime records.', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // The bound service is stable; reload only when the signed-in user changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id]);

  const refresh = () => {
    void load();
  };

  const handlePreset = (id: string) => {
    setPreset(id);
    if (id === 'CUSTOM') return;
    const range = getDateRangeFromPreset(id);
    setStartDate(range.startDate);
    setEndDate(range.endDate);
  };

  const hasInvalidRange = Boolean(startDate && endDate && startDate > endDate);
  const overtimeEnabled = isOvertimeEnabled(appConfig);

  const inRange = useMemo(
    () => attendance.filter((record) => record.date >= startDate && record.date <= endDate),
    [attendance, startDate, endDate],
  );

  const people = useMemo(() => {
    const map = new Map<string, string>();
    for (const record of inRange) {
      const key = personKey(record);
      if (!map.has(key)) map.set(key, record.employeeName || 'Unknown employee');
    }
    return [...map.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [inRange]);

  // A person filter should not survive a period where that person has no
  // records at all (otherwise the select disappears and the page looks empty).
  useEffect(() => {
    if (personFilter !== 'ALL' && !people.some((person) => person.id === personFilter)) {
      setPersonFilter('ALL');
    }
  }, [people, personFilter]);

  const periodRecords = useMemo(() => {
    return inRange
      .filter((record) => personFilter === 'ALL' || personKey(record) === personFilter)
      // Keep approved history visible even if a later policy change recalculates
      // the session to zero.
      .filter((record) => overtimeMinutesOf(record) > 0 || approvedOvertimeMinutesOf(record) > 0)
      .sort((a, b) => {
        const byDate = b.date.localeCompare(a.date);
        return byDate !== 0 ? byDate : (a.checkIn || '').localeCompare(b.checkIn || '');
      });
  }, [inRange, personFilter]);

  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = {
      ALL: periodRecords.length,
      PENDING: 0,
      APPROVED: 0,
      REJECTED: 0,
    };
    for (const record of periodRecords) counts[overtimeStatusOf(record)] += 1;
    return counts;
  }, [periodRecords]);

  const visibleRecords = useMemo(
    () => statusFilter === 'ALL'
      ? periodRecords
      : periodRecords.filter((record) => overtimeStatusOf(record) === statusFilter),
    [periodRecords, statusFilter],
  );

  const totals = useMemo(() => {
    let calculated = 0;
    let approved = 0;
    let pending = 0;
    const days = new Set<string>();

    for (const record of periodRecords) {
      calculated += overtimeMinutesOf(record);
      approved += approvedOvertimeMinutesOf(record);
      if (overtimeStatusOf(record) === 'PENDING') pending += 1;
      days.add(`${personKey(record)}_${record.date}`);
    }

    return { calculated, approved, pending, days: days.size };
  }, [periodRecords]);

  const byEmployee = useMemo(() => {
    const map = new Map<string, {
      id: string; name: string; days: Set<string>; calculated: number; approved: number; pending: number;
    }>();

    for (const record of periodRecords) {
      const key = personKey(record);
      const entry = map.get(key) || {
        id: key,
        name: record.employeeName || people.find((person) => person.id === key)?.name || 'Unknown employee',
        days: new Set<string>(),
        calculated: 0,
        approved: 0,
        pending: 0,
      };
      entry.days.add(record.date);
      entry.calculated += overtimeMinutesOf(record);
      entry.approved += approvedOvertimeMinutesOf(record);
      if (overtimeStatusOf(record) === 'PENDING') entry.pending += 1;
      map.set(key, entry);
    }

    return [...map.values()].sort((a, b) => b.calculated - a.calculated);
  }, [periodRecords, people]);

  const policy = {
    minimumMinutes: appConfig?.overtimeMinimumMinutes ?? OVERTIME_DEFAULTS.minimumMinutes,
    graceMinutes: appConfig?.overtimeGraceMinutes ?? OVERTIME_DEFAULTS.graceMinutes,
    roundingMinutes: appConfig?.overtimeRoundingMinutes ?? OVERTIME_DEFAULTS.roundingMinutes,
    maxMinutesPerDay: appConfig?.overtimeMaxMinutesPerDay ?? OVERTIME_DEFAULTS.maxMinutesPerDay,
  };

  const openReview = (record: Attendance) => {
    const calculated = overtimeMinutesOf(record);
    const approved = approvedOvertimeMinutesOf(record);
    const start = overtimeStatusOf(record) === 'APPROVED' && approved > 0
      ? Math.min(approved, calculated || approved)
      : calculated;
    setReviewMinutes(String(start));
    setReviewNote(record.overtimeNote || '');
    setReviewing(record);
  };

  const submitDecision = async (status: OvertimeStatus) => {
    if (!reviewing) return;
    const calculated = overtimeMinutesOf(reviewing);
    const value = Math.trunc(Number(reviewMinutes));

    if (status === 'APPROVED' && (!Number.isFinite(value) || value < 1 || value > calculated)) {
      showToast(`Approved minutes must be between 1 and ${calculated}.`, 'warning');
      return;
    }

    setIsReviewSaving(true);
    try {
      await hrService.updateOvertimeApproval(reviewing.id, {
        status,
        approvedMinutes: status === 'APPROVED' ? value : undefined,
        note: reviewNote.trim() || undefined,
      });
      showToast(
        status === 'APPROVED'
          ? 'Overtime approved.'
          : status === 'REJECTED'
            ? 'Overtime rejected.'
            : 'Overtime reopened for approval.',
        'success',
      );
      setReviewing(null);
      await load();
    } catch (err: any) {
      showToast(err?.message || 'Could not update overtime approval.', 'error');
    } finally {
      setIsReviewSaving(false);
    }
  };

  const handleExport = async () => {
    if (hasInvalidRange) {
      showToast("Invalid date range — the 'From' date must be on or before the 'To' date.", 'error');
      return;
    }
    if (visibleRecords.length === 0) {
      showToast('No overtime records to export.', 'warning');
      return;
    }
    setIsExporting(true);
    try {
      const header = [
        'Date', 'Employee', 'Check In', 'Check Out', 'Calculated OT (hrs)',
        'Approved OT (hrs)', 'Status', 'Decided By', 'Note',
      ];
      const rows = visibleRecords.map((record) => {
        const status = overtimeStatusOf(record);
        return [
          record.date,
          record.employeeName || 'Unknown employee',
          record.checkIn || '',
          record.checkOut || '',
          overtimeHours(overtimeMinutesOf(record)).toFixed(2),
          status === 'APPROVED' ? overtimeHours(approvedOvertimeMinutesOf(record)).toFixed(2) : '',
          OVERTIME_STATUS_LABELS[status],
          record.overtimeDecidedByName || '',
          record.overtimeNote || '',
        ];
      });
      const csv = '\uFEFF' + [header, ...rows]
        .map((row) => row.map(csvCell).join(','))
        .join('\n');
      const filename = `Grace Wood Industry_Overtime_${startDate}_to_${endDate}.csv`;
      const savedPath = await downloadFile(
        filename,
        new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
        'text/csv;charset=utf-8;',
      );
      showToast(savedPath ? `Saved to ${savedPath}` : 'CSV downloaded', 'success');
    } catch (err) {
      console.error('Overtime CSV export failed:', err);
      showToast('Failed to export overtime CSV.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const statCards = [
    {
      label: 'Calculated overtime',
      value: isLoading ? '—' : formatOvertime(totals.calculated),
      hint: 'All sessions in this period',
      icon: Timer,
      tone: 'bg-primary-light text-primary',
    },
    {
      label: 'Approved overtime',
      value: isLoading ? '—' : formatOvertime(totals.approved),
      hint: 'Payable, frozen at approval',
      icon: ShieldCheck,
      tone: 'bg-emerald-50 text-emerald-600',
    },
    {
      label: 'Pending approval',
      value: isLoading ? '—' : String(totals.pending),
      hint: 'Entries awaiting ADMIN/HR',
      icon: ClipboardCheck,
      tone: 'bg-amber-50 text-amber-600',
    },
    {
      label: 'Days with overtime',
      value: isLoading ? '—' : String(totals.days),
      hint: 'Employee-days in this period',
      icon: CalendarDays,
      tone: 'bg-sky-50 text-sky-600',
    },
  ];

  const reviewingStatus = reviewing ? overtimeStatusOf(reviewing) : 'PENDING';
  const reviewingCalculated = reviewing ? overtimeMinutesOf(reviewing) : 0;
  const reviewingApproved = reviewing ? approvedOvertimeMinutesOf(reviewing) : 0;
  const emptyLabel = statusFilter === 'ALL'
    ? 'No overtime in this period'
    : `No ${OVERTIME_STATUS_LABELS[statusFilter].toLowerCase()} overtime`;

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-4">
      <header className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">Overtime</h1>
          </div>
          <p className="text-sm font-medium text-slate-500">
            Extra hours derived from attendance, approved by ADMIN/HR.
          </p>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <button
            type="button"
            onClick={refresh}
            aria-label="Refresh overtime records"
            title="Refresh"
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl border border-slate-100 bg-white text-slate-500 transition-all hover:border-primary-light hover:text-primary"
          >
            <RefreshCw size={18} className={isLoading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={handleExport}
            disabled={isExporting || isLoading || visibleRecords.length === 0}
            className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-[10px] font-semibold uppercase tracking-widest text-white transition-all hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none sm:px-5 sm:py-3"
          >
            {isExporting ? <RefreshCw size={16} className="animate-spin" /> : <FileSpreadsheet size={16} />}
            Export CSV
          </button>
        </div>
      </header>

      {!overtimeEnabled && (
        <div role="status" className="flex items-start gap-3 p-5 bg-amber-50 border border-amber-100 rounded-2xl text-amber-800">
          <Info size={18} className="mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-semibold">Overtime tracking is turned off.</p>
            <p className="text-xs font-medium mt-1">
              An administrator can enable it in Organization → System → Overtime Tracking.
            </p>
          </div>
        </div>
      )}

      {isApprover && totals.pending > 0 && statusFilter !== 'PENDING' && (
        <div role="status" className="flex flex-col gap-3 rounded-2xl border border-amber-100 bg-amber-50 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:p-5">
          <div className="flex min-w-0 items-start gap-3">
            <Clock size={18} className="mt-0.5 flex-shrink-0 text-amber-600" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-amber-900">
                {totals.pending} overtime {totals.pending === 1 ? 'entry needs' : 'entries need'} approval.
              </p>
              <p className="mt-0.5 text-[11px] font-medium leading-snug text-amber-700">
                Check the calculated hours, then approve or reject them.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStatusFilter('PENDING')}
            className="inline-flex min-h-10 w-full items-center justify-center whitespace-nowrap rounded-xl bg-amber-600 px-4 py-2.5 text-[10px] font-semibold uppercase tracking-widest text-white transition-all hover:bg-amber-700 sm:w-auto"
          >
            Review pending
          </button>
        </div>
      )}

      {/* Filters */}
      <div className="space-y-4 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm sm:p-5 lg:p-6">
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          {PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handlePreset(item.id)}
              aria-pressed={preset === item.id}
              className={`inline-flex min-h-9 items-center justify-center rounded-xl px-3 py-2 text-[10px] font-semibold uppercase tracking-widest transition-all sm:px-4 ${
                preset === item.id
                  ? 'bg-primary text-white shadow-sm'
                  : 'bg-slate-50 text-slate-500 hover:bg-slate-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-col gap-4 sm:flex-row">
          <div className="min-w-0 flex-1 space-y-1">
            <label htmlFor="overtime-from" className="px-1 text-[9px] font-semibold uppercase tracking-widest text-slate-400">
              From
            </label>
            <input
              id="overtime-from"
              type="date"
              className="w-full rounded-xl border border-slate-100 bg-slate-50 px-3 py-3 text-sm font-semibold outline-none focus:ring-4 focus:ring-primary-light sm:px-4"
              value={startDate}
              onChange={(event) => { setStartDate(event.target.value); setPreset('CUSTOM'); }}
            />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <label htmlFor="overtime-to" className="px-1 text-[9px] font-semibold uppercase tracking-widest text-slate-400">
              To
            </label>
            <input
              id="overtime-to"
              type="date"
              className="w-full rounded-xl border border-slate-100 bg-slate-50 px-3 py-3 text-sm font-semibold outline-none focus:ring-4 focus:ring-primary-light sm:px-4"
              value={endDate}
              onChange={(event) => { setEndDate(event.target.value); setPreset('CUSTOM'); }}
            />
          </div>
          {people.length > 1 && (
            <div className="min-w-0 flex-1 space-y-1">
              <label htmlFor="overtime-person" className="px-1 text-[9px] font-semibold uppercase tracking-widest text-slate-400">
                Employee
              </label>
              <select
                id="overtime-person"
                className="w-full rounded-xl border border-slate-100 bg-slate-50 px-3 py-3 text-sm font-semibold outline-none focus:ring-4 focus:ring-primary-light sm:px-4"
                value={personFilter}
                onChange={(event) => setPersonFilter(event.target.value)}
              >
                <option value="ALL">All employees</option>
                {people.map((person) => (
                  <option key={person.id} value={person.id}>{person.name}</option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-slate-50 pt-4">
          <span className="mr-1 w-full text-[9px] font-semibold uppercase tracking-widest text-slate-400 sm:w-auto">Approval</span>
          {STATUS_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setStatusFilter(item.id)}
              aria-pressed={statusFilter === item.id}
              className={`inline-flex min-h-9 items-center rounded-xl px-3 py-2 text-[10px] font-semibold uppercase tracking-widest transition-all ${
                statusFilter === item.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-50 text-slate-500 hover:bg-slate-100'
              }`}
            >
              {item.label} <span className="ml-1 opacity-60">{statusCounts[item.id]}</span>
            </button>
          ))}
        </div>

        {hasInvalidRange && (
          <p className="text-xs font-semibold text-rose-600">
            Invalid range — the "From" date must be on or before the "To" date.
          </p>
        )}

        <p className="flex items-start gap-2 text-[10px] font-medium leading-relaxed text-slate-400">
          <Info size={13} className="mt-0.5 flex-shrink-0" />
          <span>
            Overtime = time worked beyond the scheduled shift length.
            {policy.minimumMinutes > 0 ? ` Minimum ${policy.minimumMinutes} min.` : ' No minimum.'}
            {policy.graceMinutes > 0 ? ` Grace ${policy.graceMinutes} min.` : ''}
            {policy.roundingMinutes > 1 ? ` Rounded down to ${policy.roundingMinutes} min.` : ' No rounding.'}
            {policy.maxMinutesPerDay > 0 ? ` Capped at ${policy.maxMinutesPerDay} min/session.` : ' No cap.'}
            {' '}Sessions closed automatically by the system are excluded.
          </span>
        </p>
      </div>

      {/* Summary — covers the selected period; the table follows the approval filter. */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {statCards.map((card) => (
          <div key={card.label} className="space-y-2 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm sm:p-5">
            <div className={`flex h-9 w-9 items-center justify-center rounded-xl ${card.tone}`}>
              <card.icon size={17} aria-hidden="true" />
            </div>
            <p className="text-[9px] font-semibold uppercase tracking-widest text-slate-400">{card.label}</p>
            <p className="text-lg font-bold leading-none text-slate-900 sm:text-xl">{card.value}</p>
            <p className="text-[10px] font-medium leading-snug text-slate-400">{card.hint}</p>
          </div>
        ))}
      </div>

      {isLoading ? (
        <div className="space-y-3 animate-pulse">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-16 rounded-xl border border-slate-100 bg-white" />
          ))}
        </div>
      ) : visibleRecords.length === 0 ? (
        <div className="space-y-3 rounded-2xl border border-slate-100 bg-white py-16 text-center shadow-sm">
          <Timer size={44} className="mx-auto text-slate-100" aria-hidden="true" />
          <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">
            {emptyLabel}
          </p>
          <p className="px-6 text-[10px] font-medium text-slate-400">
            {!overtimeEnabled
              ? 'Enable overtime tracking to start counting extra hours.'
              : statusFilter === 'PENDING'
                ? 'Everything in this period has been decided.'
                : 'Extra time below the minimum threshold is not counted.'}
          </p>
        </div>
      ) : (
        <>
          {byEmployee.length > 1 && (
            <section className="overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-sm">
              <div className="flex items-center justify-between gap-3 border-b border-slate-50 px-4 py-4 sm:px-6">
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">By employee</h2>
                <span className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">
                  {byEmployee.length} {byEmployee.length === 1 ? 'person' : 'people'}
                </span>
              </div>
              {isTabletUp ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] table-fixed text-left">
                    <thead>
                      <tr className="text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                        <th scope="col" className="w-[40%] px-4 py-3 lg:px-6">Employee</th>
                        <th scope="col" className="w-[12%] px-4 py-3 text-center lg:px-6">Days</th>
                        <th scope="col" className="w-[12%] px-4 py-3 text-center lg:px-6">Pending</th>
                        <th scope="col" className="w-[18%] px-4 py-3 text-right lg:px-6">Calculated</th>
                        <th scope="col" className="w-[18%] px-4 py-3 text-right lg:px-6">Approved</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-50">
                      {byEmployee.map((person) => (
                        <tr key={person.id} className="text-sm">
                          <td className="px-4 py-3.5 font-semibold text-slate-800 lg:px-6">{person.name}</td>
                          <td className="px-4 py-3.5 text-center font-medium text-slate-500 lg:px-6">{person.days.size}</td>
                          <td className="px-4 py-3.5 text-center lg:px-6">
                            <span className={`text-xs font-semibold ${person.pending > 0 ? 'text-amber-600' : 'text-slate-300'}`}>
                              {person.pending}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right font-semibold text-slate-700 lg:px-6">
                            {formatOvertime(person.calculated)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right font-semibold text-emerald-700 lg:px-6">
                            {formatOvertime(person.approved)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <ul className="divide-y divide-slate-50">
                  {byEmployee.map((person) => (
                    <li key={person.id} className="flex items-start justify-between gap-3 px-4 py-3">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-semibold text-slate-800">{person.name}</p>
                        <p className="mt-0.5 text-[10px] font-medium text-slate-400">
                          {person.days.size} {person.days.size === 1 ? 'day' : 'days'} · {person.pending} pending
                        </p>
                      </div>
                      <div className="flex-shrink-0 text-right">
                        <p className="text-sm font-bold text-slate-800">{formatOvertime(person.calculated)}</p>
                        <p className="text-[10px] font-semibold text-emerald-700">{formatOvertime(person.approved)} approved</p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <section className="overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-sm">
            <div className="flex items-center justify-between gap-3 border-b border-slate-50 px-4 py-4 sm:px-6">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">Overtime entries</h2>
              <span className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">
                {visibleRecords.length} {visibleRecords.length === 1 ? 'record' : 'records'}
              </span>
            </div>

            {isTabletUp ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] table-fixed text-left">
                  <thead>
                    <tr className="text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                      <th scope="col" className="w-[18%] px-3 py-3 lg:px-4">Date</th>
                      <th scope="col" className="w-[22%] px-3 py-3 lg:px-4">Employee</th>
                      {/* The cell is the punch range (check-in–check-out); the
                          attendance record has no shift name to show here. */}
                      <th scope="col" className="w-[15%] px-3 py-3 lg:px-4">In – Out</th>
                      <th scope="col" className="w-[14%] px-3 py-3 text-right lg:px-4">Calculated</th>
                      <th scope="col" className="w-[15%] px-3 py-3 lg:px-4">Status</th>
                      {isApprover && <th scope="col" className="w-[16%] px-3 py-3 text-right lg:px-4">Decision</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {visibleRecords.map((record) => {
                      const status = overtimeStatusOf(record);
                      const approved = approvedOvertimeMinutesOf(record);
                      const calculated = overtimeMinutesOf(record);
                      return (
                        <tr key={`${personKey(record)}-${record.date}-${record.id}`} className="text-sm">
                          <td className="px-3 py-3.5 font-semibold text-slate-800 lg:px-4">
                            {formatRecordDate(record.date)}
                          </td>
                          <td className="px-3 py-3.5 font-medium text-slate-600 lg:px-4">
                            {record.employeeName || 'Unknown employee'}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3.5 font-medium text-slate-500 lg:px-4">
                            {record.checkIn || '—'}–{record.checkOut || '—'}
                          </td>
                          <td className="px-3 py-3.5 text-right lg:px-4">
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-slate-50 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-700">
                              <Timer size={11} aria-hidden="true" />
                              {formatOvertime(calculated)}
                            </span>
                          </td>
                          <td className="px-3 py-3.5 lg:px-4">
                            <OvertimeStatusCell
                              record={record}
                              status={status}
                              calculated={calculated}
                              approved={approved}
                            />
                          </td>
                          {isApprover && (
                            <td className="px-3 py-3.5 text-right lg:px-4">
                              <button
                                type="button"
                                onClick={() => openReview(record)}
                                className="inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-[9px] font-semibold uppercase tracking-widest text-slate-600 transition-all hover:border-primary-light hover:text-primary"
                              >
                                <ClipboardCheck size={12} aria-hidden="true" />
                                {status === 'PENDING' ? 'Review' : 'Change'}
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <ul className="divide-y divide-slate-50">
                {visibleRecords.map((record) => {
                  const status = overtimeStatusOf(record);
                  const approved = approvedOvertimeMinutesOf(record);
                  const calculated = overtimeMinutesOf(record);
                  const decision = status !== 'PENDING' && record.overtimeDecidedByName
                    ? `by ${record.overtimeDecidedByName}`
                    : '';
                  return (
                    <li key={`${personKey(record)}-${record.date}-${record.id}`} className="px-4 py-3">
                      <div className="flex items-start justify-between gap-3">
                        <p className="min-w-0 break-words text-sm font-semibold text-slate-900">
                          {record.employeeName || 'Unknown employee'}
                        </p>
                        <span className={`${STATUS_PILL} flex-shrink-0 ${STATUS_STYLES[status]}`}>
                          {OVERTIME_STATUS_LABELS[status]}
                        </span>
                      </div>

                      <p className="mt-0.5 text-[11px] font-medium text-slate-500">
                        {formatRecordDate(record.date)}
                        <span className="text-slate-300"> · </span>
                        {record.checkIn || '—'}–{record.checkOut || '—'}
                        {decision && <span className="text-slate-400"> · {decision}</span>}
                      </p>

                      <div className="mt-2 flex items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
                          <p className="whitespace-nowrap text-[11px] font-medium text-slate-400">
                            Calc{' '}
                            <span className="text-sm font-bold text-slate-900">{formatOvertime(calculated)}</span>
                          </p>
                          <p className="whitespace-nowrap text-[11px] font-medium text-slate-400">
                            Approved{' '}
                            <span className={`text-sm font-bold ${status === 'APPROVED' ? 'text-emerald-700' : 'text-slate-400'}`}>
                              {status === 'APPROVED' ? formatOvertime(approved) : '—'}
                            </span>
                          </p>
                        </div>
                        {isApprover && (
                          <button
                            type="button"
                            onClick={() => openReview(record)}
                            className="inline-flex min-h-10 flex-shrink-0 items-center gap-1.5 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-[9px] font-semibold uppercase tracking-widest text-slate-600 transition-all hover:border-primary-light hover:text-primary"
                          >
                            <ClipboardCheck size={13} aria-hidden="true" />
                            {status === 'PENDING' ? 'Review' : 'Change'}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}

      <p className="text-[10px] text-slate-400 font-medium flex items-center gap-2">
        <Download size={12} aria-hidden="true" />
        CSV export follows the current period, employee and approval filters.
      </p>

      {/* Approval dialog */}
      {reviewing && (
        <div
          className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[120] flex items-center justify-center p-4"
          onClick={(event) => { if (event.target === event.currentTarget) closeReview(); }}
        >
          <div
            ref={reviewDialog.ref}
            {...reviewDialog.dialogProps}
            className="flex max-h-[min(90dvh,calc(100dvh-2rem))] w-[calc(100vw-2rem)] max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-xl animate-in zoom-in duration-300 sm:w-full"
          >
            <div className="flex flex-shrink-0 items-start justify-between gap-3 bg-primary p-4 text-white sm:p-6">
              <div className="min-w-0 space-y-1">
                <h2 id={reviewDialog.titleId} className="text-base font-semibold uppercase tracking-tight sm:text-lg">
                  Review overtime
                </h2>
                <p className="text-[10px] font-semibold uppercase tracking-widest text-white/70">
                  {reviewing.employeeName || 'Employee'} · {formatRecordDate(reviewing.date)}
                </p>
              </div>
              <button
                type="button"
                onClick={closeReview}
                aria-label="Close overtime review"
                title="Close"
                className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl transition-all hover:bg-white/10"
              >
                <X size={20} />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:space-y-5 sm:p-6">
              <div className="grid grid-cols-2 gap-2 sm:gap-3">
                <div className="p-3 bg-slate-50 rounded-xl sm:p-4">
                  <p className="text-[9px] font-semibold text-slate-400 uppercase tracking-widest">Calculated</p>
                  <p className="text-lg font-bold text-slate-900 mt-1">{formatOvertime(reviewingCalculated)}</p>
                </div>
                <div className="p-3 bg-slate-50 rounded-xl sm:p-4">
                  <p className="text-[9px] font-semibold text-slate-400 uppercase tracking-widest">Current status</p>
                  <p className={`inline-flex mt-1 px-2.5 py-1 rounded-lg text-[8px] font-semibold uppercase tracking-widest ${STATUS_STYLES[reviewingStatus]}`}>
                    {OVERTIME_STATUS_LABELS[reviewingStatus]}
                  </p>
                </div>
              </div>

              {reviewingStatus === 'APPROVED' && reviewingApproved !== reviewingCalculated && (
                <p className="text-[10px] font-semibold text-emerald-700">
                  Previously approved for {formatOvertime(reviewingApproved)}.
                </p>
              )}

              <div className="space-y-1.5">
                <label htmlFor="overtime-approved-minutes" className="text-[9px] font-semibold text-slate-400 uppercase tracking-widest px-1">
                  Approved minutes
                </label>
                <input
                  id="overtime-approved-minutes"
                  type="number"
                  min={1}
                  max={reviewingCalculated || undefined}
                  inputMode="numeric"
                  disabled={reviewingCalculated <= 0}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-100 rounded-xl text-sm font-semibold outline-none focus:ring-4 focus:ring-primary-light disabled:opacity-60"
                  value={reviewMinutes}
                  onChange={(event) => setReviewMinutes(event.target.value)}
                />
                <p className="text-[9px] font-medium text-slate-400 px-1">
                  {Number(reviewMinutes) > 0 ? `= ${formatOvertime(Number(reviewMinutes))} · ` : ''}
                  Approve less than calculated if needed — never more. The approved amount is frozen.
                </p>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="overtime-note" className="text-[9px] font-semibold text-slate-400 uppercase tracking-widest px-1">
                  Note (optional)
                </label>
                <textarea
                  id="overtime-note"
                  rows={3}
                  maxLength={500}
                  placeholder="Reason for the decision or a payroll note"
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-100 rounded-xl text-sm font-medium outline-none focus:ring-4 focus:ring-primary-light resize-none"
                  value={reviewNote}
                  onChange={(event) => setReviewNote(event.target.value)}
                />
              </div>

              {reviewing.overtimeDecidedByName && (
                <p className="text-[10px] text-slate-400">
                  Last decision by {reviewing.overtimeDecidedByName}
                  {reviewing.overtimeDecidedAt ? ` · ${formatRecordDate(reviewing.overtimeDecidedAt)}` : ''}.
                </p>
              )}
            </div>

            <div className="flex flex-shrink-0 flex-col gap-2 border-t border-slate-50 p-4 sm:flex-row sm:gap-3 sm:p-6">
              <button
                type="button"
                onClick={() => submitDecision('REJECTED')}
                disabled={isReviewSaving}
                className="min-h-11 flex-1 rounded-xl bg-rose-50 px-4 py-3 text-[10px] font-semibold uppercase tracking-widest text-rose-600 transition-all hover:bg-rose-100 disabled:opacity-50 sm:py-4"
              >
                Reject
              </button>
              {reviewingStatus !== 'PENDING' && (
                <button
                  type="button"
                  onClick={() => submitDecision('PENDING')}
                  disabled={isReviewSaving}
                  className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-slate-50 px-4 py-3 text-[10px] font-semibold uppercase tracking-widest text-slate-600 transition-all hover:bg-slate-100 disabled:opacity-50 sm:py-4"
                >
                  <RotateCcw size={14} /> Reopen
                </button>
              )}
              <button
                type="button"
                onClick={() => submitDecision('APPROVED')}
                disabled={isReviewSaving || reviewingCalculated <= 0}
                className="flex min-h-11 flex-[1.4] items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-[10px] font-semibold uppercase tracking-widest text-white shadow-xl transition-all hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50 sm:py-4"
              >
                {isReviewSaving ? <RefreshCw size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
                Approve
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Overtime;
