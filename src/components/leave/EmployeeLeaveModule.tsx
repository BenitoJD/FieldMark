
import { toYMD, todayYMD, ymdToDate } from '../../utils/date';
import React, { useState, useEffect } from 'react';
import { Plus, Send, RefreshCw, X, XCircle, AlertCircle, Info, Download } from 'lucide-react';
import { employeeService } from '../../services/employeeService';
import { hrService } from '../../services/hrService';
import { organizationService } from '../../services/organization.service';
import { LeaveBalance, LeaveRequest, Holiday, AppConfig, Shift, CustomLeaveType } from '../../types';
import { DEFAULT_LEAVE_TYPES } from '../../constants';
import { leaveDecisionDetail, leaveDecisionLabel } from '../../utils/leaveApprovers';
import { downloadFile } from '../../utils/downloadFile';
import { api } from '../../services/api';
import { leaveService } from '../../services/leave.service';
import { appConfirm } from '../../utils/appConfirm';
import { useToast } from '../../context/ToastContext';
import { useDialogA11y } from '../../hooks/useDialogA11y';


const getScaledLogoDims = (dataUrl: string, maxSize: number): Promise<{ w: number; h: number }> =>
  new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const ratio = Math.min(maxSize / img.naturalWidth, maxSize / img.naturalHeight);
      resolve({ w: img.naturalWidth * ratio, h: img.naturalHeight * ratio });
    };
    img.onerror = () => resolve({ w: maxSize, h: maxSize });
    img.src = dataUrl;
  });

interface Props {
  user: any;
  balance: LeaveBalance | null;
  history: LeaveRequest[];
  onRefresh: () => void;
  initialOpen?: boolean;
  /** When provided, scrolls to the leave request card with this ID */
  openLeaveId?: string;
  readOnly?: boolean;
}

const DAY_NAME_MAP: Record<string, string> = {
  MON: 'Monday', TUE: 'Tuesday', WED: 'Wednesday', THU: 'Thursday',
  FRI: 'Friday', SAT: 'Saturday', SUN: 'Sunday',
};

const normalizeWorkingDays = (days: string[]): string[] =>
  days.map(d => DAY_NAME_MAP[d.toUpperCase()] || d);

const resolveWorkingDays = (config: AppConfig, employeeShift: Shift | null): string[] => {
  const raw = employeeShift ? employeeShift.workingDays : (config.workingDays || []);
  return normalizeWorkingDays(raw);
};

const EmployeeLeaveModule: React.FC<Props> = ({ user, balance, history, onRefresh, initialOpen, openLeaveId, readOnly = false }) => {
  const { showToast } = useToast();
  const [showForm, setShowForm] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formData, setFormData] = useState({ type: 'ANNUAL', start: '', end: '', reason: '' });

  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [employeeShift, setEmployeeShift] = useState<Shift | null>(null);
  const [calculatedDays, setCalculatedDays] = useState(0);
  const [calculationDetails, setCalculationDetails] = useState<string>('');
  const [leaveTypes, setLeaveTypes] = useState<CustomLeaveType[]>(DEFAULT_LEAVE_TYPES);
  const [generatingPdfId, setGeneratingPdfId] = useState<string | null>(null);

  const dialog = useDialogA11y({ open: showForm, onClose: () => setShowForm(false) });

  useEffect(() => {
    if (initialOpen) setShowForm(true);
    const loadMeta = async () => {
      const [hols, cfg, lt] = await Promise.all([
        hrService.getHolidays(),
        hrService.getConfig(),
        hrService.getLeaveTypes(),
      ]);
      setHolidays(hols);
      setConfig(cfg);
      setLeaveTypes(lt);
      const shift = await hrService.resolveShiftForEmployee(user.id, user.shiftId);
      setEmployeeShift(shift);
    };
    loadMeta();
  }, [initialOpen]);

  // Deep link: scroll to a specific leave request when openLeaveId is provided
  useEffect(() => {
    if (openLeaveId && history.length > 0) {
      // Small delay to allow the list to render
      const timer = setTimeout(() => {
        const el = document.getElementById(`leave-req-${openLeaveId}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          // Highlight briefly
          el.classList.add('ring-2', 'ring-primary', 'ring-offset-2');
          setTimeout(() => {
            el.classList.remove('ring-2', 'ring-primary', 'ring-offset-2');
          }, 2000);
        }
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [openLeaveId, history]);

  useEffect(() => {
    if (formData.start && formData.end && config) {
      const { days, details } = calculateNetDays(formData.start, formData.end);
      setCalculatedDays(days);
      setCalculationDetails(details);
    } else {
      setCalculatedDays(0);
      setCalculationDetails('');
    }
  }, [formData.start, formData.end, config, holidays, employeeShift]);

  const calculateNetDays = (startStr: string, endStr: string) => {
    if (!config) return { days: 0, details: '' };
    const workingDays = resolveWorkingDays(config, employeeShift);
    let count = 0;
    let weekendsFound = 0;
    let holidaysFound = 0;
    const cur = new Date(startStr);
    const stop = new Date(endStr);

    if (cur > stop) return { days: 0, details: 'Invalid Date Range' };

    // Iterate calendar days and take BOTH the weekday and the date key from the
    // same organization-timezone date. Parsing 'YYYY-MM-DD' as UTC midnight and
    // then reading the weekday in the device zone labelled Friday as Thursday
    // for any device west of the org zone, so weekends/holidays were excluded
    // on the wrong days and the deducted day count was wrong.
    const iterator = ymdToDate(toYMD(cur));
    const stopDate = ymdToDate(toYMD(stop));
    while (iterator <= stopDate) {
      const dateStr = toYMD(iterator);
      const dayName = ymdToDate(dateStr).toLocaleDateString('en-US', { weekday: 'long' });
      const isWorkDay = workingDays.includes(dayName);
      const isPublicHoliday = holidays.some(h => h.date === dateStr);

      if (!isWorkDay) weekendsFound++;
      else if (isPublicHoliday) holidaysFound++;
      else count++;
      iterator.setDate(iterator.getDate() + 1);
    }

    let detailStr = '';
    if (weekendsFound > 0) detailStr += `${weekendsFound} Weekend(s) excluded. `;
    if (holidaysFound > 0) detailStr += `${holidaysFound} Holiday(s) excluded.`;
    return { days: count, details: detailStr.trim() };
  };

  const getAvailableBalance = (type: string) => {
    if (!balance) return 0;
    return (balance[type] as number) || 0;
  };

  const generateLeavePdf = async (req: LeaveRequest) => {
    setGeneratingPdfId(req.id);
    try {
      // Fetch org info
      let orgName = '', orgAddress = '', logoDataUrl: string | null = null;
      try {
        const branding = await organizationService.getOrgBranding();
        orgName = branding.name;
        orgAddress = branding.address;
        logoDataUrl = branding.logoDataUrl;
      } catch { /* proceed without org info */ }

      // Fetch manager name
      let managerName = 'N/A';
      try {
        if (req.lineManagerId) {
          const employees = await hrService.getEmployees();
          const mgr = employees.find(e => e.id === req.lineManagerId);
          managerName = mgr?.name || 'N/A';
        }
      } catch { /* proceed with N/A */ }

      const jsPDFModule = await import('jspdf');
      const autoTableModule = await import('jspdf-autotable');
      const jsPDF = jsPDFModule.default || jsPDFModule.jsPDF;
      if (autoTableModule.applyPlugin) autoTableModule.applyPlugin(jsPDF);

      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();
      let y = 15;

      // Header: logo + org name + address
      const logoSize = 18;
      let textStartX = 14;
      if (logoDataUrl) {
        try {
          const logoDims = await getScaledLogoDims(logoDataUrl, logoSize);
          doc.addImage(logoDataUrl, 'PNG', 14, y - 4, logoDims.w, logoDims.h);
          textStartX = 14 + logoDims.w + 5;
        } catch { /* skip logo */ }
      }
      if (orgName) {
        doc.setFontSize(16);
        doc.setFont('helvetica', 'bold');
        doc.text(orgName, textStartX, y + 2);
        if (orgAddress) {
          doc.setFontSize(9);
          doc.setFont('helvetica', 'normal');
          doc.text(orgAddress, textStartX, y + 8);
        }
      }
      y += 20;

      // HR line
      doc.setDrawColor(200);
      doc.setLineWidth(0.5);
      doc.line(14, y, pageWidth - 14, y);
      y += 12;

      // Title
      doc.setFontSize(18);
      doc.setFont('helvetica', 'bold');
      doc.text('Leave Application', pageWidth / 2, y, { align: 'center' });
      y += 14;

      // Helper for sections
      const drawSection = (title: string, rows: [string, string][]) => {
        doc.setFontSize(11);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(80, 80, 80);
        doc.text(title, 14, y);
        y += 2;
        doc.setDrawColor(220);
        doc.line(14, y, pageWidth - 14, y);
        y += 6;

        doc.setFontSize(10);
        doc.setTextColor(0, 0, 0);
        rows.forEach(([label, value]) => {
          doc.setFont('helvetica', 'bold');
          doc.text(label + ':', 18, y);
          doc.setFont('helvetica', 'normal');
          const lines = doc.splitTextToSize(value || 'N/A', pageWidth - 70);
          doc.text(lines, 65, y);
          y += lines.length * 5 + 2;
        });
        y += 4;
      };

      // Applicant Info
      drawSection('Applicant Information', [
        ['Name', user.name || ''],
        ['Employee ID', user.employeeId || ''],
        ['Department', user.department || ''],
        ['Designation', user.designation || ''],
      ]);

      // Leave Details
      drawSection('Leave Details', [
        ['Type', req.type],
        ['Start Date', req.startDate],
        ['End Date', req.endDate],
        ['Total Days', String(req.totalDays)],
        ['Reason', req.reason || ''],
      ]);

      // Approval Status
      const statusLabel = req.status.replace('_', ' ');
      const decision = req.decidedByName ? leaveDecisionDetail(req) : null;
      drawSection('Approval Status', [
        ['Status', statusLabel],
        ...(decision ? [['Decided By', decision] as [string, string]] : []),
        ['Manager', managerName],
        ['Manager Remarks', req.managerRemarks || 'N/A'],
        ['Approver Remarks', req.approverRemarks || 'N/A'],
        ['Applied Date', req.appliedDate || ''],
      ]);

      // Signature lines at bottom
      const sigY = Math.max(y + 20, 250);
      doc.setDrawColor(0);
      doc.setLineWidth(0.3);
      // Employee signature
      doc.line(25, sigY, 90, sigY);
      doc.setFontSize(9);
      doc.setFont('helvetica', 'normal');
      doc.text('Employee Signature', 35, sigY + 5);
      doc.setFont('helvetica', 'bold');
      doc.text(user.name || '', 40, sigY + 10);
      // Manager signature
      doc.line(pageWidth - 90, sigY, pageWidth - 25, sigY);
      doc.setFont('helvetica', 'normal');
      doc.text('Manager/Approver Signature', pageWidth - 85, sigY + 5);
      doc.setFont('helvetica', 'bold');
      doc.text(managerName, pageWidth - 70, sigY + 10);

      await downloadFile(`Leave_Application_${req.type}_${req.startDate}.pdf`, doc.output('blob'), 'application/pdf');
    } catch (err) {
      console.error('Failed to generate leave PDF', err);
    } finally {
      setGeneratingPdfId(null);
    }
  };

  const balanceTypes = leaveTypes.filter(t => t.hasBalance);

  // Calendar "today" in the organization timezone (utils/date handles the
  // configured Asia/Kolkata zone). Leave cannot be applied for a past date.
  const today = todayYMD();
  const startInPast = !!formData.start && formData.start < today;
  const endBeforeStart = !!formData.start && !!formData.end && formData.end < formData.start;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsProcessing(true);
    setError(null);

    if (startInPast) {
      const message = 'Start date cannot be in the past. Please choose today or a future date.';
      setError(message);
      showToast(message, 'error');
      setIsProcessing(false);
      return;
    }
    if (endBeforeStart) {
      const message = 'End date cannot be before the start date.';
      setError(message);
      showToast(message, 'error');
      setIsProcessing(false);
      return;
    }

    if (calculatedDays <= 0) {
      setError("Net leave duration is 0 days.");
      setIsProcessing(false);
      return;
    }
    const currentAvailable = getAvailableBalance(formData.type);
    if (calculatedDays > currentAvailable) {
      setError(`Insufficient Balance. Available: ${currentAvailable} days.`);
      setIsProcessing(false);
      return;
    }

    try {
      await employeeService.applyForLeave({
        type: formData.type as any,
        startDate: formData.start,
        endDate: formData.end,
        totalDays: calculatedDays,
        reason: formData.reason
      }, user);
      setShowForm(false);
      setFormData({ type: leaveTypes[0]?.id || 'ANNUAL', start: '', end: '', reason: '' });
      showToast('Leave request submitted for approval.', 'success');
      onRefresh();
    } catch (err: any) {
      setError(err.message || "Submission failed");
      showToast(err.message || 'Failed to submit leave request.', 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  /**
   * Self-withdraw: employees may cancel their own not-yet-decided request
   * (API: PATCH /api/leaves/:id { status: 'CANCELLED' }).
   */
  const handleCancelRequest = async (req: LeaveRequest) => {
    const ok = await appConfirm({
      title: 'Cancel Leave Request',
      message: `Withdraw your ${req.type} leave request for ${req.startDate} — ${req.endDate}? This cannot be undone.`,
      confirmText: 'Cancel Request',
      cancelText: 'Keep Request',
      danger: true,
    });
    if (!ok) return;
    setCancellingId(req.id);
    try {
      await api.patch(`/api/leaves/${req.id}`, { status: 'CANCELLED' });
      // Drop the cached list so onRefresh() actually re-reads the new status.
      leaveService.clearCache();
      showToast('Leave request cancelled.', 'success');
      onRefresh();
    } catch (err: any) {
      showToast(err?.message || 'Failed to cancel the leave request.', 'error');
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h3 className="text-lg sm:text-xl font-semibold text-slate-900">Personal Leave Dashboard</h3>
        <button
          onClick={() => {
            setShowForm(true);
          }}
          disabled={readOnly}
          className={`flex w-full sm:w-auto items-center justify-center gap-2 px-5 sm:px-6 py-3 rounded-2xl font-semibold uppercase tracking-widest text-[10px] shadow-xl transition-all ${
            readOnly
              ? 'bg-slate-300 text-slate-500 cursor-not-allowed'
              : 'bg-primary text-white hover:bg-primary-hover'
          }`}
        >
          <Plus size={18} /> Apply Leave
        </button>
      </div>


      <div className={`grid gap-3 sm:gap-6 ${balanceTypes.length === 3 ? 'grid-cols-3' : balanceTypes.length > 1 ? 'grid-cols-2' : 'grid-cols-1'} ${['','md:grid-cols-1','md:grid-cols-2','md:grid-cols-3','md:grid-cols-4'][Math.min(balanceTypes.length, 4)] || 'md:grid-cols-4'}`}>
        {balanceTypes.map(lt => (
          <div key={lt.id} className="bg-white p-4 sm:p-6 rounded-xl border border-slate-100 shadow-sm flex flex-col items-center justify-center text-center gap-1 sm:gap-2">
            <p className="text-[10px] sm:text-xs font-semibold text-slate-400 uppercase tracking-widest break-words">{lt.name.replace(' Leave', '')}</p>
            <p className="text-3xl sm:text-4xl font-semibold text-primary tabular-nums">{getAvailableBalance(lt.id)}</p>
            <p className="text-[10px] font-bold text-slate-300 uppercase">Days Remaining</p>
          </div>
        ))}
      </div>

      <div className="bg-white rounded-xl border border-slate-100 p-5 sm:p-8">
        <h4 className="font-semibold text-slate-900 mb-6 uppercase tracking-widest text-xs text-slate-400">My Application History</h4>
        <div className="space-y-3">
          {history.map(req => {
            const st = String(req.status).toUpperCase();
            const canCancel = !readOnly && (st === 'PENDING_MANAGER' || st === 'PENDING_HR');
            return (
            <div key={req.id} id={`leave-req-${req.id}`} className="p-4 sm:p-5 rounded-2xl sm:rounded-3xl bg-slate-50 border border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 hover:bg-white hover:shadow-md transition-all group">
              <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                 <div className={`w-2 h-10 sm:h-12 rounded-full flex-shrink-0 ${st === 'APPROVED' ? 'bg-emerald-500' : st === 'REJECTED' ? 'bg-rose-500' : st === 'CANCELLED' ? 'bg-slate-400' : 'bg-amber-500'}`}></div>
                 <div className="min-w-0">
                    <h4 className="font-semibold text-slate-800 text-sm uppercase leading-tight break-words">{req.type} Leave</h4>
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mt-0.5 break-words">{req.startDate} — {req.endDate}</p>
                    {req.decidedByName && leaveDecisionLabel(req) && <p className="text-[10px] font-bold text-slate-500 mt-0.5 break-words">{leaveDecisionLabel(req)}</p>}
                 </div>
              </div>
              <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end sm:gap-3">
                <div className="order-1 flex flex-col items-start gap-1 sm:order-none sm:items-end">
                  <span className={`px-2.5 sm:px-3 py-1 rounded-lg text-[10px] font-semibold uppercase whitespace-nowrap ${st === 'APPROVED' ? 'bg-emerald-100 text-emerald-700' : st === 'REJECTED' ? 'bg-rose-100 text-rose-700' : st === 'CANCELLED' ? 'bg-slate-200 text-slate-600' : 'bg-amber-100 text-amber-700'}`}>
                    {st.replace('_', ' ')}
                  </span>
                  <p className="text-[10px] font-bold text-slate-400">{req.totalDays} Day{Number(req.totalDays) !== 1 ? 's' : ''}</p>
                </div>
                <button
                  onClick={(e) => { e.stopPropagation(); generateLeavePdf(req); }}
                  disabled={generatingPdfId === req.id}
                  className="order-2 flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:text-primary hover:bg-primary/10 transition-all disabled:opacity-50 sm:order-none"
                  aria-label={`Download leave application PDF for ${req.startDate}`}
                  title="Download PDF"
                >
                  {generatingPdfId === req.id ? <RefreshCw size={14} className="animate-spin" /> : <Download size={14} />}
                </button>
                {canCancel && (
                  <button
                    onClick={(e) => { e.stopPropagation(); handleCancelRequest(req); }}
                    disabled={cancellingId === req.id}
                    className="order-3 flex w-full items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-[10px] font-semibold uppercase tracking-wider whitespace-nowrap text-rose-600 bg-rose-50 hover:bg-rose-100 transition-all disabled:opacity-50 sm:order-none sm:w-auto"
                    aria-label={`Cancel leave request for ${req.startDate}`}
                  >
                    {cancellingId === req.id ? <RefreshCw size={12} className="animate-spin" /> : <XCircle size={12} />}
                    Cancel Request
                  </button>
                )}
              </div>
            </div>
            );
          })}
          {history.length === 0 && <p className="text-center text-slate-400 text-xs font-semibold uppercase tracking-widest py-8">No applications found.</p>}
        </div>
      </div>

      {showForm && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center overflow-y-auto p-4">
          <div ref={dialog.ref} {...dialog.dialogProps} className="bg-white rounded-2xl w-full max-w-xl shadow-2xl animate-in zoom-in max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <div className="p-5 sm:p-8 bg-primary text-white flex justify-between items-center gap-3">
              <h2 id={dialog.titleId} className="text-base sm:text-lg font-semibold uppercase tracking-tight">New Leave Request</h2>
              <button onClick={() => setShowForm(false)} aria-label="Close leave request form" title="Close" className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg hover:bg-white/10"><X size={22} /></button>
            </div>
            <form onSubmit={handleSubmit} className="p-5 sm:p-8 space-y-5 sm:space-y-6">
              {error && <div role="alert" className="p-4 bg-rose-50 text-rose-700 text-xs font-bold rounded-2xl flex gap-2"><AlertCircle size={16}/>{error}</div>}
              {startInPast && !error && (
                <div role="alert" className="p-4 bg-rose-50 text-rose-700 text-xs font-bold rounded-2xl flex gap-2">
                  <AlertCircle size={16}/>Start date cannot be in the past. Please choose today or a future date.
                </div>
              )}
              
              <div className="space-y-1">
                 <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Leave Type</label>
                 <select aria-label="Leave type" className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-semibold text-sm outline-none" value={formData.type} onChange={e => setFormData({...formData, type: e.target.value})}>
                    {leaveTypes.filter(t => t.hasBalance).map(t => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                 </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1 min-w-0">
                   <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Start Date</label>
                   <input type="date" required min={today} aria-label="Start date" className="w-full min-w-0 px-3 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none" value={formData.start} onChange={e => setFormData({...formData, start: e.target.value})} />
                </div>
                <div className="space-y-1 min-w-0">
                   <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">End Date</label>
                   <input type="date" required min={formData.start || today} aria-label="End date" className="w-full min-w-0 px-3 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none" value={formData.end} onChange={e => setFormData({...formData, end: e.target.value})} />
                </div>
              </div>

              {formData.start && formData.end && (
                 <div className={`p-4 border rounded-2xl flex items-center gap-3 ${calculatedDays > getAvailableBalance(formData.type) ? 'bg-rose-50 border-rose-100' : 'bg-primary-light border-primary-light'}`}>
                    <Info size={18} className={calculatedDays > getAvailableBalance(formData.type) ? 'text-rose-500' : 'text-primary'} />
                    <div>
                       <p className={`font-semibold text-xs ${calculatedDays > getAvailableBalance(formData.type) ? 'text-rose-900' : 'text-primary'}`}>Net Days: {calculatedDays}</p>
                       <p className="text-[10px] font-bold text-slate-500">{calculationDetails}</p>
                    </div>
                 </div>
              )}

              <div className="space-y-1">
                 <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Reason</label>
                 <textarea required aria-label="Reason for leave" placeholder="Explain reason..." className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm min-h-[100px] outline-none" value={formData.reason} onChange={e => setFormData({...formData, reason: e.target.value})} />
              </div>

              <button type="submit" disabled={isProcessing || calculatedDays > getAvailableBalance(formData.type)} className="w-full py-4 sm:py-5 bg-primary text-white rounded-xl font-semibold uppercase tracking-widest text-[10px] shadow-xl flex items-center justify-center gap-2 disabled:opacity-50 hover:bg-primary-hover transition-all">
                 {isProcessing ? <RefreshCw className="animate-spin" size={16} /> : <Send size={16} />} Submit Application
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default EmployeeLeaveModule;
