
import React, { useState } from 'react';
import { X, Send, RefreshCw, AlertCircle, UserPlus, Edit3 } from 'lucide-react';
import { hrService } from '../../services/hrService';
import { PerformanceReview, ReviewCycle, ReviewStatus } from '../../types';
import { useDialogA11y } from '../../hooks/useDialogA11y';

interface Employee {
  id: string;
  name: string;
  department: string;
}

interface Props {
  mode: 'create' | 'edit';
  review?: PerformanceReview | null;
  employees: Employee[];
  cycles: ReviewCycle[];
  onClose: () => void;
  onSaved: () => void;
  /** Opens the "create review cycle" flow when no cycles exist yet. */
  onRequestCreateCycle?: () => void;
}

const REVIEW_STATUSES: { value: ReviewStatus; label: string }[] = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'SELF_REVIEW_SUBMITTED', label: 'Self Review Submitted' },
  { value: 'MANAGER_REVIEWED', label: 'Manager Reviewed' },
  { value: 'COMPLETED', label: 'Completed' },
];

const AdminReviewFormModal: React.FC<Props> = ({ mode, review, employees, cycles, onClose, onSaved, onRequestCreateCycle }) => {
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [employeeId, setEmployeeId] = useState(review?.employeeId || '');
  const [cycleId, setCycleId] = useState(review?.cycleId || (cycles.length > 0 ? cycles[0].id : ''));
  const [lineManagerId, setLineManagerId] = useState(review?.lineManagerId || '');
  const [status, setStatus] = useState<ReviewStatus>(review?.status || 'DRAFT');

  const dialog = useDialogA11y({ open: true, onClose });

  const selectedEmployee = employees.find(e => e.id === employeeId);
  const selectedManager = employees.find(e => e.id === lineManagerId);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'create') {
      if (!employeeId) { setError('Please select an employee.'); return; }
      if (!cycleId) { setError('Please select a review cycle.'); return; }
    }

    setIsProcessing(true);
    try {
      if (mode === 'create') {
        await hrService.createReview(
          cycleId,
          employeeId,
          selectedEmployee?.name || '',
          lineManagerId || undefined,
          selectedManager?.name || undefined,
        );
      } else if (review) {
        await hrService.adminUpdateReview(review.id, {
          lineManagerId,
          managerName: selectedManager?.name || '',
          status,
        });
      }
      onSaved();
    } catch (err: any) {
      setError(err.message || 'Operation failed');
    } finally {
      setIsProcessing(false);
    }
  };

  const headerColor = mode === 'create' ? 'bg-primary' : 'bg-amber-600';
  const HeaderIcon = mode === 'create' ? UserPlus : Edit3;
  const headerTitle = mode === 'create' ? 'Create Review (Admin)' : 'Edit Review (Admin)';
  const submitLabel = mode === 'create' ? 'Create Review' : 'Save Changes';

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center overflow-y-auto p-4">
      <div ref={dialog.ref} {...dialog.dialogProps} className="bg-white rounded-2xl w-full max-w-xl shadow-2xl animate-in zoom-in max-h-[calc(100dvh-2rem)] flex flex-col">
        <div className={`p-5 sm:p-8 ${headerColor} text-white flex justify-between items-center gap-3 flex-shrink-0`}>
          <div className="flex items-center gap-3">
            <HeaderIcon size={20} />
            <h2 id={dialog.titleId} className="text-lg font-semibold uppercase tracking-tight">{headerTitle}</h2>
          </div>
          <button onClick={onClose} className="flex h-10 w-10 flex-shrink-0 items-center justify-center hover:bg-white/10 rounded-lg transition-colors" aria-label="Close review form" title="Close">
            <X size={22} />
          </button>
        </div>

        <form noValidate onSubmit={handleSubmit} className="p-5 sm:p-8 space-y-5 overflow-y-auto">
          {error && (
            <div role="alert" className="p-4 bg-rose-50 text-rose-700 text-xs font-bold rounded-2xl flex gap-2 items-start">
              <AlertCircle size={16} className="flex-shrink-0 mt-0.5" />{error}
            </div>
          )}

          {/* Empty state: a review must belong to a cycle, so explain how to
              unblock instead of showing an empty required dropdown. */}
          {mode === 'create' && cycles.length === 0 && (
            <div role="status" className="p-5 bg-amber-50 border border-amber-200 rounded-2xl space-y-3">
              <div className="flex items-start gap-3 text-amber-800">
                <AlertCircle size={18} className="flex-shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold">No review cycles exist yet.</p>
                  <p className="text-xs font-medium mt-1 leading-relaxed">
                    Reviews are created inside a cycle. Create a review cycle first, then come back to create reviews for it.
                  </p>
                </div>
              </div>
              {onRequestCreateCycle && (
                <button
                  type="button"
                  onClick={onRequestCreateCycle}
                  className="w-full sm:w-auto px-4 py-3 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-[10px] font-bold uppercase tracking-widest transition-colors"
                >
                  Create Review Cycle
                </button>
              )}
            </div>
          )}

          {/* Employee Selector (create only) */}
          {mode === 'create' && (
            <div className="space-y-1">
              <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Employee</label>
              <select
                aria-label="Employee"
                className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-semibold text-sm outline-none focus:ring-4 focus:ring-primary-light transition-all"
                value={employeeId}
                onChange={e => setEmployeeId(e.target.value)}
              >
                <option value="">— Select Employee —</option>
                {employees.map(emp => (
                  <option key={emp.id} value={emp.id}>{emp.name} ({emp.department})</option>
                ))}
              </select>
            </div>
          )}

          {/* Edit mode: show employee name as read-only */}
          {mode === 'edit' && review && (
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100">
              <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest">Employee</p>
              <p className="text-sm font-semibold text-slate-800 mt-1">{review.employeeName}</p>
            </div>
          )}

          {/* Review Cycle (create only) */}
          {mode === 'create' && cycles.length > 0 && (
            <div className="space-y-1">
              <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Review Cycle</label>
              <select
                aria-label="Review cycle"
                className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-semibold text-sm outline-none focus:ring-4 focus:ring-primary-light transition-all"
                value={cycleId}
                onChange={e => setCycleId(e.target.value)}
              >
                <option value="">— Select Cycle —</option>
                {cycles.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
          )}

          {/* Line Manager */}
          <div className="space-y-1">
            <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Line Manager</label>
            <select
              aria-label="Line manager"
              className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-semibold text-sm outline-none focus:ring-4 focus:ring-primary-light transition-all"
              value={lineManagerId}
              onChange={e => setLineManagerId(e.target.value)}
            >
              <option value="">— No Manager —</option>
              {employees.map(emp => (
                <option key={emp.id} value={emp.id}>{emp.name} ({emp.department})</option>
              ))}
            </select>
          </div>

          {/* Status (edit only) */}
          {mode === 'edit' && (
            <div className="space-y-1">
              <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Status</label>
              <select
                aria-label="Review status"
                className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-semibold text-sm outline-none focus:ring-4 focus:ring-primary-light transition-all"
                value={status}
                onChange={e => setStatus(e.target.value as ReviewStatus)}
              >
                {REVIEW_STATUSES.map(s => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </select>
            </div>
          )}

          {/* Submit */}
          <button
            type="submit"
            disabled={isProcessing || (mode === 'create' && cycles.length === 0)}
            className={`w-full py-5 ${headerColor} text-white rounded-xl font-semibold uppercase tracking-widest text-[10px] shadow-xl flex items-center justify-center gap-2 disabled:opacity-50 hover:opacity-90 transition-all`}
          >
            {isProcessing ? <RefreshCw className="animate-spin" size={16} /> : <Send size={16} />} {submitLabel}
          </button>
        </form>
      </div>
    </div>
  );
};

export default AdminReviewFormModal;
