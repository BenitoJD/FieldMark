
import React from 'react';
import { ShieldCheck, ArrowRight, User, UserCheck, Building } from 'lucide-react';
import { LeaveWorkflow } from '../../types';
import { useToast } from '../../context/ToastContext';

interface Props {
  departments: string[];
  workflows: LeaveWorkflow[];
  onUpdateRole: (dept: string, role: LeaveWorkflow['approverRole']) => void | Promise<void>;
}

export const OrgWorkflow: React.FC<Props> = ({ departments, workflows, onUpdateRole }) => {
  const { showToast } = useToast();

  const handleRoleChange = async (dept: string, role: LeaveWorkflow['approverRole']) => {
    try {
      await onUpdateRole(dept, role);
      showToast(`${dept} approval route updated.`, 'success');
    } catch {
      showToast('Failed to update the approval route.', 'error');
    }
  };
  
  const renderVisualFlow = (role: string) => {
    if (role === 'LINE_MANAGER') {
      return (
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 text-[10px] font-bold text-slate-400 mt-2 bg-slate-100/50 p-2 rounded-lg w-fit max-w-full">
           <div className="flex items-center gap-1"><User size={12}/> Staff</div>
           <ArrowRight size={12} className="text-slate-300"/>
           <div className="flex items-center gap-1 text-primary"><UserCheck size={12}/> Manager</div>
           <ArrowRight size={12} className="text-slate-300"/>
           <div className="flex items-center gap-1 text-emerald-600"><ShieldCheck size={12}/> HR</div>
        </div>
      );
    }
    if (role === 'HR') {
      return (
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 text-[10px] font-bold text-slate-400 mt-2 bg-slate-100/50 p-2 rounded-lg w-fit max-w-full">
           <div className="flex items-center gap-1"><User size={12}/> Staff</div>
           <ArrowRight size={12} className="text-slate-300"/>
           <div className="flex items-center gap-1 text-slate-300 line-through decoration-rose-400"><UserCheck size={12}/> Manager</div>
           <ArrowRight size={12} className="text-slate-300"/>
           <div className="flex items-center gap-1 text-emerald-600"><ShieldCheck size={12}/> HR Direct</div>
        </div>
      );
    }
    return (
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 text-[10px] font-bold text-slate-400 mt-2 bg-slate-100/50 p-2 rounded-lg w-fit max-w-full">
           <div className="flex items-center gap-1"><User size={12}/> Staff</div>
           <ArrowRight size={12} className="text-slate-300"/>
           <div className="flex items-center gap-1 text-rose-600"><Building size={12}/> Admin Only</div>
      </div>
    );
  };

  return (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm overflow-hidden animate-in zoom-in duration-500">
      <div className="p-5 sm:p-8 bg-primary text-white">
         <h3 className="text-base sm:text-lg font-semibold uppercase tracking-wider flex items-center gap-3"><ShieldCheck size={20} className="shrink-0"/> Approval Matrix</h3>
         <p className="text-white/80 text-xs mt-1 font-medium">Configure exception rules. By default, leaves go to Line Managers first.</p>
      </div>
      <div className="p-4 sm:p-6 md:p-8 grid grid-cols-1 xl:grid-cols-2 gap-3 sm:gap-6">
         {departments.map(dept => {
            const wf = workflows.find(w => w.department === dept);
            const role = wf?.approverRole || 'LINE_MANAGER';
            return (
              <div key={dept} className="p-4 sm:p-6 bg-slate-50 rounded-2xl md:rounded-[2rem] border border-slate-100 hover:bg-white hover:shadow-lg transition-all group">
                 <div className="flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-start mb-2">
                    <div className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-800 break-words">{dept} Department</span>
                      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">Approval Route</p>
                    </div>
                    <select 
                      aria-label={`${dept} leave approval route`}
                      className="w-full min-h-10 sm:w-auto sm:max-w-[15rem] shrink-0 px-3 py-2 bg-white border border-slate-200 rounded-xl text-[10px] font-semibold uppercase tracking-tight outline-none focus:ring-2 focus:ring-primary-light shadow-sm cursor-pointer hover:border-primary transition-colors"
                      value={role}
                      onChange={(e) => handleRoleChange(dept, e.target.value as any)}
                    >
                        <option value="LINE_MANAGER">Standard (Manager First)</option>
                        <option value="HR">Skip Manager (HR Only)</option>
                        <option value="ADMIN">Strict (Admin Only)</option>
                    </select>
                 </div>
                 {renderVisualFlow(role)}
              </div>
            );
         })}
         {departments.length === 0 && <p className="col-span-full text-center text-slate-400 py-10 font-bold uppercase text-xs">No departments found. Go to Structure tab to add departments.</p>}
      </div>
    </div>
  );
};
