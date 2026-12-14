import React from 'react';
import { Users, Plus, Edit3, Trash2, UserCheck } from 'lucide-react';
import { Team, Employee } from '../../types';

interface Props {
  teams: Team[];
  employees: Employee[];
  onAdd: () => void;
  onEdit: (index: number) => void;
  onDelete: (index: number) => void;
}

export const OrgTeams: React.FC<Props> = ({ teams, employees, onAdd, onEdit, onDelete }) => {
  return (
    <div className="bg-white rounded-2xl md:rounded-[2rem] border border-slate-100 shadow-sm overflow-hidden animate-in zoom-in duration-500">
       <div className="p-4 md:p-6 bg-primary text-white flex flex-col sm:flex-row justify-between sm:items-center gap-3 sm:gap-4">
          <div className="flex min-w-0 items-center gap-3"><Users size={20} className="shrink-0" /><h3 className="min-w-0 text-xs md:text-sm font-semibold uppercase tracking-wider">Management Teams</h3></div>
          <button onClick={onAdd} className="min-h-11 w-full sm:w-auto px-6 py-2.5 bg-white/10 rounded-xl text-[10px] font-semibold uppercase tracking-widest flex items-center justify-center gap-2 hover:bg-white/20 transition-colors"><Plus size={14}/> Create Team</button>
       </div>
       <div className="p-3 sm:p-4 md:p-8 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4 md:gap-6">
          {teams.map((team, i) => {
             const memberCount = employees.filter(e => e.teamId === team.id).length;
             return (
             <div key={team.id} className="p-4 md:p-6 bg-slate-50 border border-slate-100 rounded-2xl md:rounded-[2rem] group relative hover:bg-white transition-all">
                <div className="flex flex-wrap justify-between items-start gap-2 mb-3 md:mb-4">
                   <div className="max-w-full min-w-0 px-3 py-1 bg-primary-light text-primary rounded-full text-[8px] font-semibold uppercase tracking-widest break-words">
                      {team.department || 'General'}
                   </div>
                   <div className="flex shrink-0 items-center gap-0.5">
                      <button onClick={() => onEdit(i)} aria-label={`Edit team ${team.name}`} title="Edit team" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-primary hover:bg-slate-100"><Edit3 size={16} /></button>
                      <button onClick={() => onDelete(i)} aria-label={`Delete team ${team.name}`} title="Delete team" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-rose-500 hover:bg-rose-50"><Trash2 size={16} /></button>
                   </div>
                </div>
                <h4 className="font-semibold text-slate-900 text-base md:text-lg mb-1 break-words">{team.name}</h4>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest flex items-start gap-2 mb-3 break-words">
                  <UserCheck size={12} className="shrink-0 mt-0.5 text-primary" />
                  <span className="min-w-0">Lead: {employees.find(e => e.id === team.leaderId)?.name || 'No Lead Assigned'}</span>
                </p>
                <div className="flex items-center gap-2 text-[9px] font-semibold text-slate-300 uppercase tracking-widest">
                   <Users size={12} className="shrink-0" />
                   {memberCount} Assigned Members
                </div>
             </div>
          )})}
          {teams.length === 0 && (
            <div className="col-span-full py-16 text-center space-y-4">
              <p className="text-slate-400 font-semibold uppercase text-xs tracking-widest">No teams configured yet.</p>
            </div>
          )}
       </div>
    </div>
  );
};
