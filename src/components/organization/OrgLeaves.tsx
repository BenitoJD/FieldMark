import React, { useState, useEffect, useRef } from 'react';
import { ShieldCheck, Plus, Trash2 } from 'lucide-react';
import { LeavePolicy, Employee, CustomLeaveType } from '../../types';
import { DEFAULT_LEAVE_TYPES } from '../../constants';
import { hrService } from '../../services/hrService';
import { useToast } from '../../context/ToastContext';

interface Props {
  policy: LeavePolicy;
  employees: Employee[];
  onUpdatePolicy: (policy: LeavePolicy) => Promise<void>;
  onAddOverride: () => void;
  onDeleteOverride: (empId: string) => void;
}

export const OrgLeaves: React.FC<Props> = ({ policy, employees, onUpdatePolicy, onAddOverride, onDeleteOverride }) => {
  const { showToast } = useToast();
  const [leaveTypes, setLeaveTypes] = useState<CustomLeaveType[]>(DEFAULT_LEAVE_TYPES);
  const savedToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (savedToastTimer.current) clearTimeout(savedToastTimer.current);
  }, []);

  // Autosave fires on every keystroke; debounce the confirmation toast so the
  // user sees a single "saved" message once they stop typing.
  const scheduleSavedToast = () => {
    if (savedToastTimer.current) clearTimeout(savedToastTimer.current);
    savedToastTimer.current = setTimeout(() => {
      showToast('Leave policy defaults saved.', 'success');
    }, 900);
  };

  useEffect(() => {
    hrService.getLeaveTypes().then(setLeaveTypes).catch((err) => {
      console.error('Failed to load leave types:', err);
    });
  }, []);

  const balanceTypes = leaveTypes.filter(t => t.hasBalance);

  // One debounced, latest-wins save. Firing a PUT per keystroke let an older
  // quota land last (typing "20" could persist "2"), and clearing the field
  // saved 0.
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPolicy = useRef<typeof policy | null>(null);

  const handleDefaultChange = (key: string, value: number) => {
    if (!Number.isFinite(value) || value < 0) return;
    const next = { ...policy, defaults: { ...policy.defaults, [key]: value } };
    pendingPolicy.current = next;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      const payload = pendingPolicy.current;
      pendingPolicy.current = null;
      if (!payload) return;
      void onUpdatePolicy(payload)
        .then(() => scheduleSavedToast())
        .catch(() => showToast('Failed to save leave policy defaults.', 'error'));
    }, 500);
  };

  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    },
    [],
  );

  return (
    <div className="space-y-6 md:space-y-8 animate-in slide-in-from-bottom-8 duration-500">
       <div className="bg-white rounded-2xl md:rounded-[2rem] border border-slate-100 shadow-sm overflow-hidden flex flex-col">
           <div className="p-4 sm:p-6 md:p-8 bg-primary text-white flex items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-3 md:gap-4"><div className="p-2 md:p-3 bg-white/10 rounded-2xl shrink-0"><ShieldCheck size={20}/></div><div className="min-w-0"><h3 className="text-base sm:text-lg md:text-xl font-semibold uppercase tracking-tight">Global Defaults</h3></div></div></div>
           <div className="p-4 sm:p-6 md:p-8 space-y-5 md:space-y-6 flex-1">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
                 {balanceTypes.map(lt => (
                   <div key={lt.id} className="min-w-0 space-y-2">
                     <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1 break-words">{lt.name.replace(' Leave', '')}</label>
                     <input type="number" aria-label={`Default ${lt.name} days per year`} className="w-full min-w-0 px-3 py-3 md:px-5 md:py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-lg md:text-xl text-center outline-none focus:ring-4 focus:ring-primary-light" value={policy.defaults[lt.id] || 0} onChange={e => {
                     if (e.target.value === '') return;
                     handleDefaultChange(lt.id, Number(e.target.value));
                   }} />
                   </div>
                 ))}
              </div>
           </div>
       </div>

       <div className="bg-white rounded-2xl md:rounded-[2rem] border border-slate-100 shadow-sm overflow-hidden">
           <div className="p-4 sm:p-6 md:p-8 bg-slate-800 text-white flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <h3 className="min-w-0 text-base sm:text-lg font-semibold uppercase tracking-wider">Employee Overrides</h3>
              <button onClick={onAddOverride} className="min-h-11 w-full sm:w-auto px-4 py-2.5 bg-white/10 rounded-xl text-[10px] font-semibold uppercase tracking-widest flex items-center justify-center gap-2 hover:bg-white/20 transition-all"><Plus size={14}/> Add Custom Policy</button>
           </div>
           <div className="p-3 sm:p-4 md:p-6 grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
              {Object.entries(policy.overrides).map(([empId, quota]) => {
                 const empName = employees.find(e => e.id === empId)?.name || 'Unknown User';
                 const quotaEntries = quota as Record<string, number>;
                 const summary = balanceTypes.map(lt => `${lt.name.replace(' Leave', '').charAt(0)}:${quotaEntries[lt.id] || 0}`).join(' • ');
                 return (
                    <div key={empId} className="p-4 md:p-5 bg-slate-50 rounded-2xl md:rounded-[2rem] border border-slate-100 flex items-start justify-between gap-2 group hover:bg-white transition-all">
                       <div className="min-w-0">
                          <p className="font-bold text-slate-900 break-words">{empName}</p>
                          <p className="text-[10px] text-slate-500 font-mono mt-1 break-words">{summary}</p>
                       </div>
                       <button onClick={() => onDeleteOverride(empId)} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-300 hover:text-rose-500 hover:bg-rose-50 transition-colors" aria-label={`Remove custom leave policy for ${empName}`} title="Remove custom policy"><Trash2 size={16}/></button>
                    </div>
                 );
              })}
              {Object.keys(policy.overrides).length === 0 && <p className="col-span-full text-center text-slate-400 py-6 text-xs font-bold uppercase tracking-widest">No individual overrides set.</p>}
           </div>
       </div>
    </div>
  );
};
