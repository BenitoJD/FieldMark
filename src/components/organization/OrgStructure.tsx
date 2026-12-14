import React from 'react';
import { Network, Briefcase, Plus, Edit3, Trash2 } from 'lucide-react';

interface Props {
  departments: string[];
  designations: string[];
  onAdd: (type: 'DEPT' | 'DESIG') => void;
  onEdit: (type: 'DEPT' | 'DESIG', index: number) => void;
  onDelete: (type: 'DEPT' | 'DESIG', index: number) => void;
}

export const OrgStructure: React.FC<Props> = ({ departments, designations, onAdd, onEdit, onDelete }) => {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-6">
      <section className="bg-white rounded-2xl md:rounded-[2rem] border border-slate-100 shadow-sm overflow-hidden flex flex-col">
        <div className="p-4 md:p-6 bg-primary text-white flex justify-between items-center gap-3">
          <div className="flex min-w-0 items-center gap-3"><Network size={20} className="shrink-0" /><h3 className="min-w-0 text-xs md:text-sm font-semibold uppercase tracking-wider">Departments</h3></div>
          <button onClick={() => onAdd('DEPT')} aria-label="Add department" title="Add department" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/10 transition-colors hover:bg-white/20"><Plus size={18} /></button>
        </div>
        <div className="p-3 md:p-6 space-y-2 flex-1">
          {departments.map((dept, i) => (
            <div key={i} className="flex items-center justify-between gap-2 p-2 pl-3 md:p-4 bg-slate-50 border border-slate-100 rounded-2xl hover:bg-white transition-all">
              <span className="min-w-0 break-words font-bold text-slate-800">{dept}</span>
              <div className="flex shrink-0 items-center gap-0.5">
                <button onClick={() => onEdit('DEPT', i)} aria-label={`Edit department ${dept}`} title="Edit department" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-primary hover:bg-slate-100"><Edit3 size={16} /></button>
                <button onClick={() => onDelete('DEPT', i)} aria-label={`Delete department ${dept}`} title="Delete department" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-rose-500 hover:bg-rose-50"><Trash2 size={16} /></button>
              </div>
            </div>
          ))}
        </div>
      </section>
      
      <section className="bg-white rounded-2xl md:rounded-[2rem] border border-slate-100 shadow-sm overflow-hidden flex flex-col">
        <div className="p-4 md:p-6 bg-primary text-white flex justify-between items-center gap-3">
          <div className="flex min-w-0 items-center gap-3"><Briefcase size={20} className="shrink-0" /><h3 className="min-w-0 text-xs md:text-sm font-semibold uppercase tracking-wider">Designations</h3></div>
          <button onClick={() => onAdd('DESIG')} aria-label="Add designation" title="Add designation" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/10 transition-colors hover:bg-white/20"><Plus size={18} /></button>
        </div>
        <div className="p-3 md:p-6 space-y-2 flex-1">
          {designations.map((des, i) => (
            <div key={i} className="flex items-center justify-between gap-2 p-2 pl-3 md:p-4 bg-slate-50 border border-slate-100 rounded-2xl hover:bg-white transition-all">
              <span className="min-w-0 break-words font-bold text-slate-800">{des}</span>
              <div className="flex shrink-0 items-center gap-0.5">
                <button onClick={() => onEdit('DESIG', i)} aria-label={`Edit designation ${des}`} title="Edit designation" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-primary hover:bg-slate-100"><Edit3 size={16} /></button>
                <button onClick={() => onDelete('DESIG', i)} aria-label={`Delete designation ${des}`} title="Delete designation" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-rose-500 hover:bg-rose-50"><Trash2 size={16} /></button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
