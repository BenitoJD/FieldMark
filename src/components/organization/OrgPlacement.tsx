import React from 'react';
import { MapPin, Plus, Building2, Trash2 } from 'lucide-react';
import { OfficeLocation } from '../../types';

interface Props {
  locations: OfficeLocation[];
  onAdd: () => void;
  onEdit: (index: number) => void;
  onDelete: (index: number) => void;
}

export const OrgPlacement: React.FC<Props> = ({ locations, onAdd, onEdit, onDelete }) => {
  return (
    <div className="space-y-6 animate-in zoom-in duration-500">
      <div className="bg-white rounded-2xl md:rounded-[2rem] border border-slate-100 shadow-sm overflow-hidden">
        <div className="p-4 md:p-6 bg-primary text-white flex justify-between items-center gap-3">
           <div className="flex min-w-0 items-center gap-3"><MapPin size={20} className="shrink-0" /><h3 className="min-w-0 text-xs md:text-sm font-semibold uppercase tracking-wider">Office Geofences</h3></div>
           <button onClick={onAdd} aria-label="Add office geofence" title="Add office geofence" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition-colors"><Plus size={18} /></button>
        </div>
        <div className="p-3 sm:p-4 md:p-6 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
           {locations.map((loc, i) => (
             <div key={i} className="p-4 md:p-5 bg-slate-50 border border-slate-100 rounded-2xl md:rounded-[2rem] relative group hover:bg-white transition-all">
                <div className="flex justify-between items-start gap-2 mb-2">
                   <h4 className="min-w-0 font-bold text-slate-900 break-words">{loc.name}</h4>
                   <div className="flex shrink-0 items-center gap-0.5">
                      <button onClick={() => onEdit(i)} aria-label={`Edit office location ${loc.name}`} title="Edit office location" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-primary hover:bg-slate-100"><Building2 size={16}/></button>
                      <button onClick={() => onDelete(i)} aria-label={`Delete office location ${loc.name}`} title="Delete office location" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-rose-500 hover:bg-rose-50"><Trash2 size={16}/></button>
                   </div>
                </div>
                <p className="text-[10px] font-mono text-slate-500 break-words">{loc.lat.toFixed(4)}, {loc.lng.toFixed(4)}</p>
                <p className="text-[10px] font-bold text-primary mt-1 uppercase tracking-wider">{loc.radius}m Radius</p>
             </div>
           ))}
           {locations.length === 0 && <p className="col-span-full text-center text-slate-400 text-xs font-bold uppercase tracking-widest py-10">No dynamic locations. Using system defaults.</p>}
        </div>
      </div>
    </div>
  );
};
