import React from 'react';
import { Calendar, Plus, Clock, Trash2 } from 'lucide-react';
import { Holiday } from '../../types';

interface Props {
  holidays: Holiday[];
  onAdd: () => void;
  onEdit: (index: number) => void;
  onDelete: (index: number) => void;
}

export const OrgHolidays: React.FC<Props> = ({ holidays, onAdd, onEdit, onDelete }) => {
  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden animate-in zoom-in duration-500">
       <div className="p-4 md:p-6 bg-primary text-white flex justify-between items-center gap-3">
          <div className="flex min-w-0 items-center gap-3"><Calendar size={20} className="shrink-0" /><h3 className="min-w-0 text-xs md:text-sm font-semibold uppercase tracking-wider">Holiday Calendar</h3></div>
          <button onClick={onAdd} aria-label="Add holiday" title="Add holiday" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition-colors"><Plus size={18} /></button>
       </div>
       <div className="p-3 sm:p-4 md:p-6 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
          {holidays.sort((a,b) => a.date.localeCompare(b.date)).map((h, i) => (
             <div key={h.id || i} className="p-4 md:p-5 bg-slate-50 border border-slate-100 rounded-2xl md:rounded-[2rem] flex justify-between items-start gap-2 group hover:bg-white transition-all">
                <div className="min-w-0">
                   <p className="text-[10px] font-semibold text-rose-500 uppercase tracking-widest mb-1">{h.date}</p>
                   <h4 className="font-bold text-slate-900 break-words">{h.name}</h4>
                   <span className="text-[9px] font-bold text-slate-400 bg-slate-200 px-2 py-0.5 rounded-md mt-2 inline-block">{h.type}</span>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                   <button onClick={() => onEdit(i)} aria-label={`Edit holiday ${h.name}`} title="Edit holiday" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-primary hover:bg-slate-100"><Clock size={16}/></button>
                   <button onClick={() => onDelete(i)} aria-label={`Delete holiday ${h.name}`} title="Delete holiday" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-rose-500 hover:bg-rose-50"><Trash2 size={16}/></button>
                </div>
             </div>
          ))}
          {holidays.length === 0 && <p className="col-span-full text-center text-slate-400 py-10 font-bold uppercase text-xs">No holidays configured.</p>}
       </div>
    </div>
  );
};
