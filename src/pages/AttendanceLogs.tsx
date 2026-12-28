
import { todayYMD, toYMD, ymdToDate } from '../utils/date';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { appConfirm } from '../utils/appConfirm';
import {
  Clock, MapPin, History, Search, RefreshCw, ChevronRight, ExternalLink,
  Camera, X, SortAsc, SortDesc, Users, Building, Trash2, Save,
  Calculator, UserX, FileSpreadsheet, FileDown
} from 'lucide-react';
import { hrService } from '../services/hrService';
import { Attendance, Employee, AppConfig } from '../types';
import { consolidateAttendance, calculatePunctuality, calculateDuration, isNoLocationRecord } from '../utils/attendanceUtils';
import { downloadFile } from '../utils/downloadFile';
import { csvCell } from '../utils/csv';
import {
  OVERTIME_STATUS_LABELS, approvedOvertimeMinutesOf, formatOvertime, overtimeHours,
  overtimeMinutesOf, overtimeStatusOf,
} from '../utils/overtime';
import HelpButton from '../components/onboarding/HelpButton';
import LocationTrail from '../components/attendance/LocationTrail';
import { CaptureProofGallery } from '../components/attendance/CaptureProofGallery';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { useToast } from '../context/ToastContext';

interface AttendanceLogsProps {
  user: any;
  viewMode?: 'MY' | 'AUDIT';
  /** When provided, pre-filters attendance to this employee ID (deep link) */
  filterEmployeeId?: string;
}

const LogSkeleton = () => (
  <div className="flex animate-pulse flex-col gap-3 rounded-xl border border-slate-50 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-6">
    <div className="flex items-center gap-3 sm:gap-5">
      <div className="h-11 w-11 flex-shrink-0 rounded-xl bg-slate-100 sm:h-16 sm:w-16"></div>
      <div className="space-y-2">
        <div className="h-4 w-24 rounded bg-slate-100"></div>
        <div className="h-3 w-32 rounded bg-slate-50"></div>
      </div>
    </div>
    <div className="hidden h-8 w-20 rounded-full bg-slate-50 sm:block"></div>
  </div>
);

const AttendanceLogs: React.FC<AttendanceLogsProps> = ({ user, viewMode = 'MY', filterEmployeeId }) => {
  const { showToast } = useToast();
  const isAdmin = user.role === 'ADMIN' || user.role === 'HR';
  const isManager = user.role === 'MANAGER';
  const isAuditMode = viewMode === 'AUDIT' && (isAdmin || isManager);
  
  const [logs, setLogs] = useState<Attendance[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [config, setConfig] = useState<AppConfig | null>(null);
  
  const [isLoading, setIsLoading] = useState(true);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isGeneratingCSV, setIsGeneratingCSV] = useState(false);
  const [isGeneratingPDF, setIsGeneratingPDF] = useState(false);
  
  const [searchTerm, setSearchTerm] = useState('');
  const [employeeFilter, setEmployeeFilter] = useState('ALL');
  const [deptFilter, setDeptFilter] = useState('ALL');
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  
  const [selectedLog, setSelectedLog] = useState<Attendance | null>(null);
  const [editState, setEditState] = useState<Partial<Attendance>>({});
  
  // Local Override State for Calculation (Not saved to DB, just for calculating status)
  const [tempShift, setTempShift] = useState({ start: '09:00', end: '18:00', grace: 0 });
  // Guards against a slow shift lookup for record A overwriting record B.
  const detailRequestRef = useRef(0);

  // Manual Absent State
  const [showAbsentModal, setShowAbsentModal] = useState(false);
  const [absentForm, setAbsentForm] = useState({ employeeId: '', date: todayYMD(), remarks: 'Absent / No Show' });

  // Dialog semantics / focus management for record-detail and manual-absent.
  const detailDialog = useDialogA11y({
    open: selectedLog !== null,
    onClose: () => setSelectedLog(null),
  });
  const absentDialog = useDialogA11y({
    open: showAbsentModal,
    onClose: () => setShowAbsentModal(false),
  });

  const fetchInitialData = async () => {
    setIsLoading(true);
    try {
      // Attendance Logs may show historical data (my logs + audit mode).
      // Default in service is 30d; explicitly widen to ~1 year here since
      // this page is not a dashboard and users expect to scroll back.
      const yearAgo = new Date();
      yearAgo.setDate(yearAgo.getDate() - 365);
      const sinceYearAgo = toYMD(yearAgo);
      const attendanceScope = isAuditMode
        ? { since: sinceYearAgo, maxRows: 10000 }
        : { since: sinceYearAgo, employeeId: user.id, maxRows: 2000 };

      // EMPLOYEE accounts cannot list the directory (403) — only the audit
      // view needs employee/department lookups, and only for audit roles.
      const canReadDirectory = isAuditMode && (isAdmin || isManager);

      const [allAttendance, fetchedEmployees, depts, appConfig] = await Promise.all([
        hrService.getAttendance(attendanceScope),
        canReadDirectory ? hrService.getEmployees() : Promise.resolve([] as Employee[]),
        isAdmin && isAuditMode ? hrService.getDepartments() : Promise.resolve([] as string[]),
        hrService.getConfig()
      ]);

      setConfig(appConfig);

      if (isAuditMode) {
        if (isAdmin) {
          setEmployees(fetchedEmployees);
          setDepartments(depts);
          setLogs(allAttendance);
        } else if (isManager) {
          const managedEmployees = fetchedEmployees.filter(e => 
            (user.teamId && e.teamId === user.teamId) || 
            (e.lineManagerId === user.id)
          );
          const managedIds = managedEmployees.map(e => e.id);
          setEmployees(managedEmployees);
          const relevantDepts = Array.from(new Set(managedEmployees.map(e => e.department).filter(Boolean) as string[]));
          setDepartments(relevantDepts);
          setLogs(allAttendance.filter(a => managedIds.includes(a.employeeId)));
        }
      } else {
        setLogs(allAttendance.filter(a => a.employeeId === user.id));
      }
    } catch (err: any) {
      // 403 = expected authorization outcome for a lower role — stay quiet.
      if (err?.status !== 403) console.error("Failed to fetch logs", err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchInitialData();
  }, [user.id, viewMode, user.role]);

  // Deep link: pre-filter to specific employee when filterEmployeeId is provided
  useEffect(() => {
    if (filterEmployeeId && employees.length > 0) {
      setEmployeeFilter(filterEmployeeId);
    }
  }, [filterEmployeeId, employees]);

  // Helper to force HH:mm format (required for input type="time")
  const ensureTimeFormat = (timeStr: string | undefined) => {
    if (!timeStr || timeStr === '-' || timeStr.trim() === '') return '';
    try {
      const parts = timeStr.trim().split(':');
      if (parts.length < 2) return ''; 
      const h = parts[0].padStart(2, '0');
      const m = parts[1].padStart(2, '0');
      return `${h}:${m}`;
    } catch (e) { return ''; }
  };

  const handleOpenDetail = async (log: Attendance) => {
    const requestId = ++detailRequestRef.current;
    setSelectedLog(log);

    // Initialize Edit State with proper formatting
    setEditState({
      status: log.status,
      checkIn: ensureTimeFormat(log.checkIn),
      checkOut: ensureTimeFormat(log.checkOut),
      remarks: log.remarks,
      date: log.date
    });

    // Resolve per-employee shift for this log's employee
    const emp = employees.find(e => e.id === log.employeeId);
    const shift = await hrService.resolveShiftForEmployee(log.employeeId, emp?.shiftId, log.date);
    if (detailRequestRef.current !== requestId) return;

    // Initialize Temp Shift: per-employee shift > global config
    const start = ensureTimeFormat(shift?.startTime || config?.officeStartTime || '09:00');
    const end = ensureTimeFormat(shift?.endTime || config?.officeEndTime || '18:00');
    const grace = shift?.lateGracePeriod ?? config?.lateGracePeriod ?? 0;
    setTempShift({ start, end, grace });

    // A saved PRESENT record used to keep showing Present until the admin
    // manually pressed Recalculate Status. Derive the shift-based status as
    // soon as the shift loads, so a late punch is visible immediately.
    // ABSENT / LEAVE / EARLY_OUT and manual edits made while the lookup was
    // running are deliberately left alone.
    const checkIn = ensureTimeFormat(log.checkIn);
    if (
      isAdmin &&
      log.status === 'PRESENT' &&
      checkIn &&
      start &&
      calculatePunctuality(checkIn, start, grace) === 'LATE'
    ) {
      setEditState(prev => (prev.status === 'PRESENT' ? { ...prev, status: 'LATE' } : prev));
    }
  };

  const handleManualAbsent = async () => {
    if (!absentForm.employeeId) return;
    setIsProcessing(true);
    try {
      const emp = employees.find(e => e.id === absentForm.employeeId);
      await hrService.saveAttendance({
        id: '',
        employeeId: absentForm.employeeId,
        employeeName: emp?.name,
        date: absentForm.date,
        checkIn: '-',
        checkOut: '-',
        status: 'ABSENT',
        remarks: `[Manual Entry] ${absentForm.remarks}`,
        location: { lat: 0, lng: 0, address: 'N/A' },
        dutyType: 'OFFICE'
      });
      setShowAbsentModal(false);
      await fetchInitialData();
    } catch (e) { showToast("Failed to save.", 'error'); }
    finally { setIsProcessing(false); }
  };

  const handleDelete = async (id: string) => {
    if (!isAdmin) return;
    if (!(await appConfirm({ title: 'Delete Record', message: 'Are you sure you want to permanently delete this attendance record? This action cannot be undone.', confirmText: 'Delete', danger: true }))) return;
    setIsProcessing(true);
    try {
      await hrService.deleteAttendance(id);
      setSelectedLog(null);
      await fetchInitialData();
    } catch (err) {
      showToast("Failed to delete record.", 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleUpdate = async () => {
    if (!isAdmin) return;
    if (!selectedLog) return;
    // A consolidated split-shift day must not be written onto one of its rows:
    // that row would claim the whole 09:00-21:00 span and fabricate overtime.
    if ((selectedLog.sessionCount ?? 1) > 1) {
      showToast('This day has multiple sessions — correct each session instead of the merged day.', 'warning');
      return;
    }
    setIsProcessing(true);
    try {
      // Restore '-' if empty string to maintain convention
      const finalState = {
        ...editState,
        checkIn: editState.checkIn || '-',
        checkOut: editState.checkOut || '-'
      };
      await hrService.updateAttendance(selectedLog.id, finalState);
      setSelectedLog(null);
      await fetchInitialData();
    } catch (err) {
      showToast("Failed to update record.", 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  // Helper to re-calc status based on times AND local shift overrides
  const autoCalculateStatus = () => {
    if (!editState.checkIn) return;
    // Use the temporary shift values for calculation
    const newStatus = calculatePunctuality(editState.checkIn, tempShift.start, tempShift.grace);
    setEditState(prev => ({ ...prev, status: newStatus }));
  };

  const filteredAndSortedLogs = useMemo(() => {
    let result = [...logs];
    
    if (searchTerm) {
      result = result.filter(log => 
        (log.date || '').includes(searchTerm) || 
        (log.status || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
        (log.employeeName || '').toLowerCase().includes(searchTerm.toLowerCase())
      );
    }

    if (isAuditMode) {
      if (employeeFilter !== 'ALL') {
        result = result.filter(log => log.employeeId === employeeFilter);
      }
      if (deptFilter !== 'ALL') {
        result = result.filter(log => {
          const emp = employees.find(e => e.id === log.employeeId);
          return emp?.department === deptFilter;
        });
      }
    }

    // Utilize the unified consolidation logic from utils
    const consolidated = consolidateAttendance(result);

    return consolidated.sort((a, b) => {
      const dateCompare = (a.date || '').localeCompare(b.date || '');
      if (dateCompare !== 0) {
        return sortOrder === 'desc' ? -dateCompare : dateCompare;
      }
      const timeA = a.checkIn || "";
      const timeB = b.checkIn || "";
      return sortOrder === 'desc' ? -timeA.localeCompare(timeB) : timeA.localeCompare(timeB);
    });
  }, [logs, searchTerm, employeeFilter, deptFilter, sortOrder, isAuditMode, employees]);

  // ── Audit exports (CSV / PDF) ─────────────────────────────────────────────
  // Deliberately excludes selfie images: the audit export is a textual record
  // and selfies are private, auth-token-served images (never inline them).
  const buildAuditExportRows = () =>
    filteredAndSortedLogs.map(log => {
      const emp = employees.find(e => e.id === log.employeeId);
      const hasLocation = !isNoLocationRecord(log);
      return {
        Date: log.date || '',
        Employee: log.employeeName || emp?.name || 'Unknown User',
        'Employee ID': emp?.employeeId || '',
        Department: emp?.department || '',
        Status: log.status || '',
        'Check In': log.checkIn || '',
        'Check Out': log.checkOut || '',
        Duration_Hrs: calculateDuration(log.checkIn || '', log.checkOut || ''),
        Overtime_Hrs: overtimeHours(overtimeMinutesOf(log)).toFixed(2),
        Location: log.location?.address || '',
        Latitude: hasLocation ? log.location?.lat ?? '' : '',
        Longitude: hasLocation ? log.location?.lng ?? '' : '',
        Remarks: log.remarks || '',
      };
    });

  const downloadAuditCSV = async () => {
    if (!isAuditMode) return;
    if (filteredAndSortedLogs.length === 0) {
      showToast('No records to export.', 'warning');
      return;
    }
    setIsGeneratingCSV(true);
    try {
      const rows = buildAuditExportRows();
      const headers = Object.keys(rows[0]);
      const csvContent = '\uFEFF' + [
        headers.map(csvCell).join(','),
        ...rows.map(row => headers.map(h => csvCell((row as any)[h])).join(',')),
      ].join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const filename = `Grace Wood Industry_Attendance_Audit_${todayYMD()}.csv`;
      const savedPath = await downloadFile(filename, blob, 'text/csv;charset=utf-8;');
      showToast(savedPath ? `Saved to ${savedPath}` : 'CSV downloaded', 'success');
    } catch (err) {
      console.error('Attendance audit CSV export failed:', err);
      showToast('Failed to export CSV.', 'error');
    } finally {
      setIsGeneratingCSV(false);
    }
  };

  const downloadAuditPDF = async () => {
    if (!isAuditMode) return;
    if (filteredAndSortedLogs.length === 0) {
      showToast('No records to export.', 'warning');
      return;
    }
    setIsGeneratingPDF(true);
    try {
      const jsPDFModule = await import('jspdf');
      const autoTableModule = await import('jspdf-autotable');
      const jsPDF = jsPDFModule.default || jsPDFModule.jsPDF;
      if (autoTableModule.applyPlugin) autoTableModule.applyPlugin(jsPDF);

      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();
      const orgName = config?.companyName || 'Grace Wood Industry';
      const exportedAt = new Date().toLocaleString();
      const rows = buildAuditExportRows();
      const headers = Object.keys(rows[0]);
      const body = rows.map(row => headers.map(h => String((row as any)[h] ?? '')));

      // --- Header ---
      doc.setFontSize(16);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(30, 41, 59);
      doc.text(orgName, 14, 18);
      doc.setFontSize(12);
      doc.text('Attendance Audit Records', 14, 26);
      doc.setFontSize(8);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100, 116, 139);
      doc.text(
        `Records: ${rows.length}   •   Exported: ${exportedAt}${isAdmin ? '' : '   •   Team scope'}`,
        14, 32,
      );

      (doc as any).autoTable({
        startY: 38,
        head: [headers],
        body,
        theme: 'grid',
        headStyles: { fillColor: [79, 70, 229], textColor: 255, fontStyle: 'bold', fontSize: 7 },
        bodyStyles: { fontSize: 7, textColor: [30, 41, 59] },
        alternateRowStyles: { fillColor: [248, 250, 252] },
        margin: { left: 14, right: 14 },
        styles: { cellPadding: 2, overflow: 'linebreak' },
      });

      // --- Footer on each page ---
      const totalPages = (doc as any).internal.getNumberOfPages();
      for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        const pageHeight = doc.internal.pageSize.getHeight();
        doc.setFontSize(7);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(148, 163, 184);
        doc.text(`Generated by ${orgName} on ${exportedAt}`, 14, pageHeight - 8);
        doc.text(`Page ${i} of ${totalPages}`, pageWidth - 14, pageHeight - 8, { align: 'right' });
      }

      const filename = `Grace Wood Industry_Attendance_Audit_${todayYMD()}.pdf`;
      const savedPath = await downloadFile(filename, doc.output('blob'), 'application/pdf');
      showToast(savedPath ? `Saved to ${savedPath}` : 'PDF downloaded', 'success');
    } catch (err: any) {
      console.error('Attendance audit PDF generation failed:', err);
      showToast('Failed to generate PDF: ' + (err?.message || err), 'error');
    } finally {
      setIsGeneratingPDF(false);
    }
  };

  // Approval context for the open attendance record.
  const selectedOvertimeStatus = selectedLog ? overtimeStatusOf(selectedLog) : 'PENDING';
  const selectedOvertimeMinutes = selectedLog ? overtimeMinutesOf(selectedLog) : 0;
  const selectedOvertimeApproved = selectedLog ? approvedOvertimeMinutesOf(selectedLog) : 0;

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-20">
      <header className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <div className="min-w-0">
          <div className="flex items-start gap-2">
            <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-slate-900 break-words sm:text-3xl">
              {isAuditMode ? (isAdmin ? 'Attendance Audit' : 'Team Attendance') : 'My Attendance History'}
            </h1>
            <HelpButton helpPointId={isAuditMode ? 'attendance.audit' : 'attendance.logs'} />
          </div>
          <p className="mt-1 text-sm font-medium text-slate-500">
            {isAuditMode ? 'Consolidated organization tracking (First-In / Last-Out)' : 'Your consolidated workday records'}
          </p>
        </div>
        <div className={`grid gap-2 sm:flex sm:flex-wrap sm:items-center ${isAuditMode ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {isAuditMode && (
            <>
              <button
                onClick={downloadAuditCSV}
                disabled={isGeneratingCSV || filteredAndSortedLogs.length === 0}
                aria-label="Export attendance audit as CSV"
                title="Export attendance audit as CSV (selfies excluded)"
                className="flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-100 bg-white px-3 text-slate-500 shadow-sm transition-all hover:border-primary/20 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50 sm:px-4"
              >
                {isGeneratingCSV ? <RefreshCw size={18} className="animate-spin" /> : <FileSpreadsheet size={18} />}
                <span className="text-[10px] font-bold uppercase tracking-wide">CSV</span>
              </button>
              <button
                onClick={downloadAuditPDF}
                disabled={isGeneratingPDF || filteredAndSortedLogs.length === 0}
                aria-label="Export attendance audit as PDF"
                title="Export attendance audit as PDF (selfies excluded)"
                className="flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-100 bg-white px-3 text-slate-500 shadow-sm transition-all hover:border-primary/20 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50 sm:px-4"
              >
                {isGeneratingPDF ? <RefreshCw size={18} className="animate-spin" /> : <FileDown size={18} />}
                <span className="text-[10px] font-bold uppercase tracking-wide">PDF</span>
              </button>
            </>
          )}
          {isAdmin && isAuditMode && (
            <button
              onClick={() => setShowAbsentModal(true)}
              aria-label="Mark absent"
              title="Mark absent"
              className="flex h-11 items-center justify-center gap-2 rounded-xl border border-rose-100 bg-rose-50 px-3 text-rose-600 shadow-sm transition-all hover:bg-rose-100 sm:px-4"
            >
              <UserX size={18} aria-hidden="true" />
              <span className="text-[10px] font-bold uppercase tracking-wide">Mark Absent</span>
            </button>
          )}
          <button
            onClick={fetchInitialData}
            aria-label="Refresh attendance records"
            title="Refresh attendance records"
            className="flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-100 bg-white px-3 text-slate-400 shadow-sm transition-all hover:text-primary sm:px-4"
          >
            <RefreshCw size={18} className={isLoading ? 'animate-spin' : ''} />
            <span className="text-[10px] font-bold uppercase tracking-wide">Refresh</span>
          </button>
        </div>
      </header>

      {/* Filter Bar */}
      <div className="rounded-xl border border-slate-50 bg-white p-4 shadow-sm sm:p-6">
        <div className="flex flex-col gap-3 sm:gap-4">
          <div className="flex items-stretch gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={18} />
              <input
                type="text"
                placeholder="Search records…"
                aria-label="Search attendance records by name, date or status"
                className="h-12 w-full rounded-2xl border border-slate-100 bg-slate-50 pl-12 pr-4 text-sm font-bold outline-none focus:ring-4 focus:ring-primary-light"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            <button
              onClick={() => setSortOrder(prev => prev === 'desc' ? 'asc' : 'desc')}
              aria-label={sortOrder === 'desc' ? 'Showing latest first — switch to oldest first' : 'Showing oldest first — switch to latest first'}
              title={sortOrder === 'desc' ? 'Showing latest first' : 'Showing oldest first'}
              className="flex h-12 shrink-0 items-center justify-center gap-2 rounded-2xl border border-slate-100 bg-slate-50 px-3 text-slate-500 transition-all hover:bg-white hover:text-primary sm:px-5"
            >
              {sortOrder === 'desc' ? <SortDesc size={18} /> : <SortAsc size={18} />}
              <span className="hidden text-[10px] font-semibold uppercase tracking-widest sm:inline">{sortOrder === 'desc' ? 'Latest' : 'Oldest'}</span>
            </button>
          </div>

          {isAuditMode && (
            <div className={`grid gap-3 sm:gap-4 ${isAdmin ? 'sm:grid-cols-2' : ''}`}>
              <div className="relative min-w-0">
                <Users className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={18} />
                <select
                  aria-label={isAdmin ? 'Filter by employee' : 'Filter by managed staff member'}
                  className="h-12 w-full appearance-none truncate rounded-2xl border border-slate-100 bg-slate-50 pl-12 pr-4 text-sm font-bold outline-none transition-all focus-visible:border-primary focus-visible:ring-4 focus-visible:ring-primary-light"
                  value={employeeFilter}
                  onChange={(e) => setEmployeeFilter(e.target.value)}
                >
                  <option value="ALL">{isAdmin ? 'All Organization' : 'All Managed Staff'}</option>
                  {employees.map(emp => (
                    <option key={emp.id} value={emp.id}>{emp.name}</option>
                  ))}
                </select>
              </div>
              {isAdmin && (
                <div className="relative min-w-0">
                  <Building className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={18} />
                  <select
                    aria-label="Filter by department"
                    className="h-12 w-full appearance-none truncate rounded-2xl border border-slate-100 bg-slate-50 pl-12 pr-4 text-sm font-bold outline-none transition-all focus-visible:border-primary focus-visible:ring-4 focus-visible:ring-primary-light"
                    value={deptFilter}
                    onChange={(e) => setDeptFilter(e.target.value)}
                  >
                    <option value="ALL">All Departments</option>
                    {departments.map(d => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="space-y-4">
        {isLoading ? (
          <>
            <LogSkeleton />
            <LogSkeleton />
            <LogSkeleton />
          </>
        ) : filteredAndSortedLogs.map((log) => {
          const emp = employees.find(e => e.id === log.employeeId);
          return (
            <div 
              key={`${log.employeeId}-${log.date}`} 
              role="button"
              tabIndex={0}
              aria-label={'Open attendance record for ' + ymdToDate(log.date).toLocaleDateString('en-GB') + (log.status ? ', status ' + log.status : '')}
              onClick={() => handleOpenDetail(log)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
                  e.preventDefault();
                  handleOpenDetail(log);
                }
              }}
              className="group flex cursor-pointer flex-col gap-3 rounded-xl border border-slate-50 bg-white p-4 shadow-sm transition-all hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-6"
            >
              <div className="flex w-full min-w-0 items-start gap-3 sm:w-auto sm:items-center sm:gap-5">
                <div className="h-11 w-11 flex-shrink-0 overflow-hidden rounded-xl border border-slate-100 bg-slate-50 sm:h-16 sm:w-16">
                  {log.selfie ? (
                    <img src={log.selfie} loading="lazy" alt={`Selfie for the attendance record of ${ymdToDate(log.date).toLocaleDateString('en-GB')}`} className="w-full h-full object-cover scale-x-[-1]" />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-200"><Camera size={20} /></div>
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h2 className="whitespace-nowrap text-sm font-semibold text-slate-900 sm:text-base">
                      {ymdToDate(log.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                    </h2>
                    <span className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest ${
                      log.status === 'LATE' ? 'bg-amber-50 text-amber-600' : 
                      log.status === 'ABSENT' ? 'bg-rose-50 text-rose-600' :
                      log.status === 'LEAVE' ? 'bg-sky-50 text-sky-600' :
                      log.status === 'EARLY_OUT' ? 'bg-orange-50 text-orange-600' :
                      'bg-emerald-50 text-emerald-600'
                    }`}>
                      {log.status}
                    </span>
                    {isNoLocationRecord(log) && (
                      <span className="rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest bg-amber-50 text-amber-600">
                        No location
                      </span>
                    )}
                    {overtimeMinutesOf(log) > 0 && (
                      <span
                        className="rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest bg-indigo-50 text-indigo-600"
                        title="Time worked beyond the scheduled shift length"
                      >
                        OT {formatOvertime(overtimeMinutesOf(log))}
                      </span>
                    )}
                    {(log.contextPhoto || log.checkoutContextPhoto) && (
                      <span
                        className="rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest bg-emerald-50 text-emerald-600"
                        title="Front and rear photos were captured with this punch"
                      >
                        Dual proof
                      </span>
                    )}
                  </div>
                  <div className="flex flex-col gap-1">
                    {isAuditMode && (
                      <p className="text-[11px] font-semibold uppercase leading-snug tracking-tight text-primary">
                        <span className="break-words">{log.employeeName || emp?.name || 'Unknown User'}</span>{' '}
                        <span className="whitespace-nowrap text-slate-300">({emp?.employeeId || 'N/A'})</span>{' '}
                        <span className="whitespace-nowrap text-slate-300">
                          <span className="hidden sm:inline">• </span>
                          <span className="text-slate-500">{emp?.department || 'Staff'}</span>
                        </span>
                      </p>
                    )}
                    <div className="flex items-center gap-1.5 text-slate-400">
                      <Clock size={13} className="shrink-0 text-primary" />
                      <span className="text-[11px] font-semibold uppercase tracking-tight tabular-nums text-slate-500">{log.checkIn || '--:--'} — {log.checkOut || 'Active'}</span>
                    </div>
                    <div className="flex items-start gap-1.5">
                      <MapPin size={13} className="mt-0.5 shrink-0 text-rose-500" />
                      <span
                        className="break-words text-[11px] font-medium leading-snug text-slate-500"
                        title={log.location?.address || 'Unknown'}
                      >
                        {log.location?.address || 'Unknown'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
              <ChevronRight className="hidden shrink-0 text-slate-200 transition-all group-hover:translate-x-1 group-hover:text-primary sm:block" size={24} />
            </div>
          );
        })}
        {!isLoading && filteredAndSortedLogs.length === 0 && (
          <div className="py-20 text-center space-y-4">
             <History size={48} className="mx-auto text-slate-100" />
             <p className="text-slate-400 font-semibold uppercase text-xs tracking-widest">No matching logs found.</p>
          </div>
        )}
      </div>

      {/* Log Detail & Admin Edit Modal */}
      {selectedLog && (
        <div className="fixed inset-0 z-[110] flex items-end justify-center bg-slate-900/60 backdrop-blur-sm sm:items-center sm:p-4">
          <div ref={detailDialog.ref} {...detailDialog.dialogProps} className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl animate-in zoom-in duration-300 sm:max-h-[min(90dvh,calc(100dvh-2rem))] sm:rounded-2xl">
            <div className="flex shrink-0 items-start justify-between gap-3 bg-primary p-5 text-white sm:items-center sm:p-8">
              <div className="min-w-0 space-y-1">
                <h2 id={detailDialog.titleId} className="text-lg font-semibold uppercase leading-tight tracking-tight break-words sm:text-xl">
                  {isAuditMode ? (isAdmin ? 'Modify Audit Record' : 'Team Member Activity') : 'Log Details'}
                </h2>
                {isAuditMode && isAdmin && <p className="text-[10px] font-semibold uppercase tracking-widest text-white/80">Manual Correction Mode</p>}
              </div>
              <button onClick={() => setSelectedLog(null)} aria-label="Close record details" title="Close" className="-mr-1 -mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-all hover:bg-white/10 sm:m-0"><X size={24} /></button>
            </div>
            
            {/* Flex column + order so phones show the employee and the duty-trail
                map first: the 2-column proof-photo grid is taller than a whole
                phone screen and used to push the map below the fold. Desktop
                keeps the original order (proof photos first). */}
            <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:gap-8 sm:p-8 md:p-10">
              <div className="order-2 sm:order-1">
                <CaptureProofGallery record={selectedLog} />
              </div>

              <div className="order-1 flex flex-col gap-6 sm:order-2">
                <div className="flex-1 w-full space-y-6">
                  <div className="space-y-1">
                    <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest">Employee Profile</p>
                    <p className="text-lg font-semibold leading-tight text-slate-900 break-words sm:text-xl">
                      {selectedLog.employeeName || (isAdmin || isManager ? employees.find(e => e.id === selectedLog.employeeId)?.name : user.name)}
                    </p>
                    <p className="text-[10px] font-bold text-slate-500">
                      ID: {selectedLog.employeeId === user.id ? user.employeeId : (employees.find(e => e.id === selectedLog.employeeId)?.employeeId || selectedLog.employeeId)}
                    </p>
                  </div>

                  <LocationTrail employeeId={selectedLog.employeeId} date={selectedLog.date} />

                  {/* Enhanced Policy Context: Now Editable for Ad-Hoc Calculation */}
                  {isAdmin && (
                    <div className="p-4 bg-primary-light/20 border border-primary-light rounded-2xl space-y-3">
                       <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                          <p className="text-[10px] font-semibold text-primary uppercase tracking-widest flex items-center gap-2">
                            <Calculator size={10} /> Calculation Parameters
                          </p>
                          <span className="text-[10px] font-bold text-primary-hover uppercase tracking-widest">Does not save to DB</span>
                       </div>
                       
                       <div className="grid grid-cols-2 gap-2.5">
                          <div className="min-w-0 space-y-1">
                             <label className="text-[10px] font-semibold text-primary uppercase tracking-widest">Shift Start</label>
                             <input
                               type="time"
                               aria-label="Calculation shift start time"
                               className="h-10 w-full min-w-0 rounded-lg border border-primary-light bg-white px-2 text-xs font-bold text-slate-900"
                               value={tempShift.start}
                               onChange={e => setTempShift({...tempShift, start: e.target.value})}
                             />
                          </div>
                          <div className="min-w-0 space-y-1">
                             <label className="text-[10px] font-semibold text-primary uppercase tracking-widest">Shift End</label>
                             <input
                               type="time"
                               aria-label="Calculation shift end time"
                               className="h-10 w-full min-w-0 rounded-lg border border-primary-light bg-white px-2 text-xs font-bold text-slate-900"
                               value={tempShift.end}
                               onChange={e => setTempShift({...tempShift, end: e.target.value})}
                             />
                          </div>
                          <div className="col-span-2 space-y-1">
                             <label className="text-[10px] font-semibold text-primary uppercase tracking-widest">Grace period (minutes)</label>
                             <input
                               type="number"
                               aria-label="Calculation late grace period in minutes"
                               className="h-10 w-full rounded-lg border border-primary-light bg-white px-2 text-xs font-bold text-slate-900"
                               value={tempShift.grace}
                               onChange={e => setTempShift({...tempShift, grace: parseInt(e.target.value) || 0})}
                             />
                          </div>
                       </div>

                       <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <p className="text-[10px] font-medium text-primary">
                             Duration: {calculateDuration(editState.checkIn || '', editState.checkOut || '')} Hrs
                          </p>
                          <button onClick={autoCalculateStatus} className="inline-flex min-h-9 shrink-0 items-center whitespace-nowrap rounded-lg bg-primary px-3 text-[10px] font-semibold uppercase tracking-widest text-white transition-colors hover:bg-primary-hover">
                             Recalculate Status
                          </button>
                       </div>
                       <p className="text-[10px] font-medium text-primary/75 leading-relaxed">
                          Status is calculated from the shift and check-in when the record opens. Use Recalculate after changing the parameters; Save Corrections to persist it.
                       </p>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Log Date</label>
                      <input 
                        type="date" 
                        aria-label="Log date"
                        readOnly={!isAdmin}
                        className={`w-full px-4 py-3 bg-slate-50 border border-slate-100 rounded-xl text-xs font-semibold ${!isAdmin && 'opacity-70 cursor-not-allowed'}`}
                        value={editState.date}
                        onChange={e => setEditState({...editState, date: e.target.value})}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Status</label>
                      {isAdmin ? (
                        <select 
                          aria-label="Attendance status"
                          className="w-full px-4 py-3 bg-slate-50 border border-slate-100 rounded-xl text-xs font-semibold"
                          value={editState.status}
                          onChange={e => setEditState({...editState, status: e.target.value as any})}
                        >
                          <option value="PRESENT">Present</option>
                          <option value="LATE">Late</option>
                          <option value="ABSENT">Absent</option>
                          <option value="EARLY_OUT">Early Out</option>
                          <option value="LEAVE">Leave</option>
                        </select>
                      ) : (
                        <div className="px-4 py-3 bg-slate-50 border border-slate-100 rounded-xl text-xs font-semibold text-primary uppercase">
                          {selectedLog.status}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="order-3 grid grid-cols-1 md:grid-cols-2 gap-6">
                 {selectedLog.sessionCount && selectedLog.sessionCount > 1 && (
                   <p className="md:col-span-2 text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-4 py-3">
                     This day has {selectedLog.sessionCount} separate sessions (split shift). Times are
                     merged for display only and cannot be corrected here — edit each session from the
                     employee's attendance record so one session is not overwritten.
                   </p>
                 )}
                 <div className="space-y-1.5">
                    <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Actual Check-In</label>
                    <input 
                      type="time" 
                      step="1"
                      aria-label="Actual check-in time"
                      readOnly={!isAdmin || (selectedLog.sessionCount ?? 1) > 1}
                      className={`w-full px-5 py-4 bg-slate-50 border border-slate-100 rounded-2xl font-semibold text-sm ${!isAdmin ? 'opacity-70 cursor-not-allowed' : 'focus:ring-4 focus:ring-primary-light transition-all'}`}
                      value={editState.checkIn || ''} 
                      onChange={e => setEditState({...editState, checkIn: e.target.value})}
                    />
                 </div>
                 <div className="space-y-1.5">
                    <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Actual Check-Out</label>
                    <input 
                      type="time" 
                      step="1"
                      aria-label="Actual check-out time"
                      readOnly={!isAdmin || (selectedLog.sessionCount ?? 1) > 1}
                      className={`w-full px-5 py-4 bg-slate-50 border border-slate-100 rounded-2xl font-semibold text-sm ${!isAdmin ? 'opacity-70 cursor-not-allowed' : 'focus:ring-4 focus:ring-primary-light transition-all'}`}
                      value={editState.checkOut || ''}
                      onChange={e => setEditState({...editState, checkOut: e.target.value})}
                    />
                 </div>
              </div>

              <div className="order-4 p-5 bg-emerald-50 border border-emerald-100 rounded-2xl space-y-2">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-[10px] font-semibold text-emerald-700 uppercase tracking-widest">Recorded Overtime</p>
                    <p className="text-[10px] font-medium text-emerald-600 mt-0.5">
                      Time worked beyond the scheduled shift length. Auto-closed sessions are excluded.
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-lg font-bold text-emerald-700 whitespace-nowrap">
                      {formatOvertime(selectedOvertimeMinutes)}
                    </p>
                    {selectedOvertimeStatus === 'APPROVED' && selectedOvertimeApproved !== selectedOvertimeMinutes && (
                      <p className="text-[10px] font-semibold text-emerald-700">
                        Approved {formatOvertime(selectedOvertimeApproved)}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest ${
                      selectedOvertimeStatus === 'APPROVED'
                        ? 'bg-emerald-100 text-emerald-700'
                        : selectedOvertimeStatus === 'REJECTED'
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-amber-100 text-amber-700'
                    }`}
                  >
                    {OVERTIME_STATUS_LABELS[selectedOvertimeStatus]}
                  </span>
                  <span className="text-[10px] font-medium text-emerald-700">
                    {selectedOvertimeStatus === 'APPROVED'
                      ? `Approved by ${selectedLog.overtimeDecidedByName || 'ADMIN/HR'}`
                      : selectedOvertimeStatus === 'REJECTED'
                        ? `Rejected${selectedLog.overtimeDecidedByName ? ' by ' + selectedLog.overtimeDecidedByName : ''}`
                        : selectedOvertimeMinutes > 0
                          ? 'Awaiting ADMIN/HR approval'
                          : 'No approvable overtime'}
                  </span>
                </div>
                {selectedLog.overtimeNote && (
                  <p className="text-[10px] font-medium text-emerald-700 italic">Note: {selectedLog.overtimeNote}</p>
                )}
              </div>

              <div className="order-5 space-y-1.5">
                <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1 flex items-center gap-2">
                  <MapPin size={12} className="text-rose-500" /> GPS Validation (Initial)
                </label>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-slate-50 p-5">
                   <div className="min-w-0 flex-1 pr-4">
                      <p className="text-xs font-bold text-slate-700">{selectedLog.location?.address}</p>
                      {!isNoLocationRecord(selectedLog) && (
                        <p className="text-[10px] font-mono text-slate-400 mt-1">{selectedLog.location?.lat.toFixed(6)}, {selectedLog.location?.lng.toFixed(6)}</p>
                      )}
                   </div>
                   {!isNoLocationRecord(selectedLog) && (
                     <a href={`https://www.google.com/maps?q=${selectedLog.location?.lat},${selectedLog.location?.lng}`} target="_blank" rel="noreferrer" aria-label="Open check-in location in Google Maps" title="Open in Google Maps" className="p-3 bg-white text-primary rounded-xl shadow-sm border border-slate-50 hover:bg-primary hover:text-white transition-all"><ExternalLink size={18} /></a>
                   )}
                </div>
              </div>

              <div className="order-6 space-y-1.5">
                <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Workday Activity Audit Trail</label>
                <textarea 
                  readOnly={!isAdmin}
                  aria-label="Workday activity audit trail remarks"
                  placeholder="Notes for this workday..."
                  className={`w-full p-5 bg-slate-50 border border-slate-100 rounded-xl text-sm font-medium min-h-[100px] outline-none ${!isAdmin && 'opacity-70 cursor-not-allowed italic text-slate-500'}`}
                  value={editState.remarks}
                  onChange={e => setEditState({...editState, remarks: e.target.value})}
                />
              </div>
              
              <div className="order-7 flex flex-col gap-3 border-t border-slate-50 pt-4 sm:flex-row sm:gap-4">
                {isAdmin ? (
                  <>
                    <button onClick={() => handleDelete(selectedLog.id)} disabled={isProcessing} className="flex min-h-[52px] flex-1 items-center justify-center gap-2 rounded-xl bg-rose-50 px-4 text-[10px] font-semibold uppercase tracking-widest text-rose-600 transition-all hover:bg-rose-100"><Trash2 size={16} /> Delete Record</button>
                    <button onClick={handleUpdate} disabled={isProcessing} className="flex min-h-[52px] flex-[1.5] items-center justify-center gap-2 rounded-xl bg-primary px-4 text-[10px] font-semibold uppercase tracking-widest text-white shadow-xl transition-all hover:bg-primary-hover">{isProcessing ? <RefreshCw className="animate-spin" size={16} /> : <Save size={16} />} Save Corrections</button>
                  </>
                ) : (
                  <button onClick={() => setSelectedLog(null)} className="min-h-[52px] w-full rounded-xl bg-slate-900 px-4 text-[10px] font-semibold uppercase tracking-widest text-white shadow-xl">Close Log View</button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manual Absent Modal */}
      {showAbsentModal && (
        <div className="fixed inset-0 z-[110] flex items-end justify-center bg-slate-900/60 backdrop-blur-sm sm:items-center sm:p-4">
          <div ref={absentDialog.ref} {...absentDialog.dialogProps} className="flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl animate-in zoom-in sm:max-h-[min(90dvh,calc(100dvh-2rem))] sm:rounded-xl">
             <div className="flex shrink-0 items-center justify-between gap-3 bg-slate-900 p-5 text-white sm:p-6">
               <h2 id={absentDialog.titleId} className="text-sm font-semibold uppercase tracking-widest">Manual Absent Entry</h2>
               <button onClick={() => setShowAbsentModal(false)} aria-label="Close manual absent entry" title="Close" className="-mr-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors hover:bg-white/10"><X size={20}/></button>
             </div>
             <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:space-y-6 sm:p-8">
               <div className="space-y-1">
                 <label className="text-[10px] font-semibold text-slate-400 uppercase">Employee</label>
                 <select aria-label="Employee for manual absent record" className="w-full px-4 py-3 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold" value={absentForm.employeeId} onChange={e => setAbsentForm({...absentForm, employeeId: e.target.value})}>
                   <option value="">Select Employee</option>
                   {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                 </select>
               </div>
               <div className="space-y-1">
                 <label className="text-[10px] font-semibold text-slate-400 uppercase">Date of Absence</label>
                 <input type="date" aria-label="Date of absence" className="w-full px-4 py-3 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold" value={absentForm.date} onChange={e => setAbsentForm({...absentForm, date: e.target.value})} />
               </div>
               <div className="space-y-1">
                 <label className="text-[10px] font-semibold text-slate-400 uppercase">Reason / Remarks</label>
                 <input type="text" aria-label="Absence reason or remarks" className="w-full px-4 py-3 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold" value={absentForm.remarks} onChange={e => setAbsentForm({...absentForm, remarks: e.target.value})} />
               </div>
               <button onClick={handleManualAbsent} disabled={isProcessing} className="w-full py-4 bg-rose-600 text-white rounded-xl font-semibold uppercase text-xs tracking-widest shadow-lg hover:bg-rose-700 transition-all">Confirm Absent Record</button>
             </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AttendanceLogs;
