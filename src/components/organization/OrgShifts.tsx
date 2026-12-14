import React from 'react';
import { Clock, Plus, Trash2, Edit, Star, CalendarClock, Users } from 'lucide-react';
import { Shift, ShiftOverride, Employee } from '../../types';

interface Props {
  shifts: Shift[];
  overrides: ShiftOverride[];
  employees: Employee[];
  onAddShift: () => void;
  onEditShift: (index: number) => void;
  onDeleteShift: (index: number) => void;
  onAddOverride: () => void;
  onDeleteOverride: (index: number) => void;
}

export const OrgShifts: React.FC<Props> = ({
  shifts, overrides, employees,
  onAddShift, onEditShift, onDeleteShift,
  onAddOverride, onDeleteOverride
}) => {
  const getEmployeeName = (id: string) => employees.find(e => e.id === id)?.name || 'Unknown';
  const getShiftName = (id: string) => shifts.find(s => s.id === id)?.name || 'Unknown Shift';
  const getAssignedCount = (shiftId: string) => employees.filter(e => e.shiftId === shiftId).length;

  return (
    <div className="space-y-6 md:space-y-8 animate-in slide-in-from-bottom-4 duration-500">
      {/* Shifts Section */}
      <div className="bg-white rounded-xl border border-slate-100 shadow-sm overflow-hidden">
        <div className="p-4 md:p-6 bg-primary text-white flex justify-between items-center gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Clock size={20} className="shrink-0" />
            <h3 className="min-w-0 text-xs md:text-sm font-semibold uppercase tracking-wider">Shift Definitions</h3>
          </div>
          <button onClick={onAddShift} aria-label="Add shift" title="Add shift" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition-all">
            <Plus size={18} />
          </button>
        </div>
        <div className="p-3 sm:p-4 md:p-6 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3 sm:gap-4">
          {shifts.map((shift, i) => (
            <div key={shift.id} className="p-4 md:p-6 bg-slate-50 border border-slate-100 rounded-2xl md:rounded-[2rem] space-y-3 md:space-y-4 group hover:bg-white hover:shadow-md transition-all">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="font-semibold text-slate-900 text-sm break-words">{shift.name}</h4>
                  <p className="text-[10px] font-bold text-slate-400 mt-1">
                    {shift.startTime} — {shift.endTime}
                  </p>
                </div>
                {shift.isDefault && (
                  <span className="flex shrink-0 items-center gap-1 px-2.5 py-1 bg-amber-50 text-amber-600 rounded-full text-[8px] font-semibold uppercase tracking-widest">
                    <Star size={10} /> Default
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="bg-white p-2.5 rounded-xl border border-slate-100/50">
                  <p className="text-[8px] font-semibold text-slate-400 uppercase tracking-widest">Late Grace</p>
                  <p className="text-xs font-semibold text-slate-700">{shift.lateGracePeriod} min</p>
                </div>
                <div className="bg-white p-2.5 rounded-xl border border-slate-100/50">
                  <p className="text-[8px] font-semibold text-slate-400 uppercase tracking-widest">Early Out</p>
                  <p className="text-xs font-semibold text-slate-700">{shift.earlyOutGracePeriod} min</p>
                </div>
              </div>

              <div className="flex flex-wrap gap-1">
                {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day => {
                  const fullDay = { Mon:'Monday', Tue:'Tuesday', Wed:'Wednesday', Thu:'Thursday', Fri:'Friday', Sat:'Saturday', Sun:'Sunday' }[day]!;
                  // DB defaults/seed store ['MON','TUE',...]; compare normalised
                  // so a seeded shift does not render every day as "off".
                  const abbrev = day.toUpperCase();
                  const isActive = shift.workingDays.some(
                    d => d === fullDay || d.toUpperCase() === abbrev,
                  );
                  return (
                    <span key={day} className={`text-[8px] font-semibold px-2 py-1 rounded-lg ${isActive ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-300'}`}>
                      {day}
                    </span>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100/50">
                <div className="flex items-center gap-1 text-slate-400 min-w-0">
                  <Users size={12} className="shrink-0" />
                  <span className="text-[9px] font-bold truncate">{getAssignedCount(shift.id)} assigned</span>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button onClick={() => onEditShift(i)} aria-label={`Edit shift ${shift.name}`} title="Edit shift" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-primary hover:bg-slate-100"><Edit size={16}/></button>
                  {!shift.isDefault && (
                    <button onClick={() => onDeleteShift(i)} aria-label={`Delete shift ${shift.name}`} title="Delete shift" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:text-rose-500 hover:bg-rose-50"><Trash2 size={16}/></button>
                  )}
                </div>
              </div>
            </div>
          ))}
          {shifts.length === 0 && (
            <p className="col-span-full text-center text-slate-400 py-10 font-bold uppercase text-xs">
              No shifts configured. Click + to create your first shift.
            </p>
          )}
        </div>
      </div>

      {/* Overrides Section */}
      <div className="bg-white rounded-xl border border-slate-100 shadow-sm overflow-hidden">
        <div className="p-4 md:p-6 bg-slate-800 text-white flex justify-between items-center gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <CalendarClock size={20} className="shrink-0" />
            <h3 className="min-w-0 text-xs md:text-sm font-semibold uppercase tracking-wider">Temporary Shift Overrides</h3>
          </div>
          <button onClick={onAddOverride} aria-label="Add temporary shift override" title="Add shift override" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition-all">
            <Plus size={18} />
          </button>
        </div>
        <div className="p-3 sm:p-4 md:p-6 space-y-3">
          {overrides.map((ov, i) => (
            <div key={ov.id} className="p-4 md:p-5 bg-slate-50 border border-slate-100 rounded-2xl md:rounded-[2rem] flex items-start justify-between gap-3 group hover:bg-white transition-all">
              <div className="min-w-0 space-y-1">
                <h4 className="font-semibold text-slate-900 text-sm break-words">{getEmployeeName(ov.employeeId)}</h4>
                <p className="text-[10px] font-bold text-primary break-words">{getShiftName(ov.shiftId)}</p>
                <p className="text-[10px] font-bold text-slate-400 break-words">
                  {ov.startDate} to {ov.endDate}
                  {ov.reason && <span className="ml-2 text-slate-300">— {ov.reason}</span>}
                </p>
              </div>
              <button onClick={() => onDeleteOverride(i)} aria-label={`Delete shift override for ${getEmployeeName(ov.employeeId)}`} title="Delete shift override" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-300 transition-all hover:text-rose-500 hover:bg-rose-50">
                <Trash2 size={16} />
              </button>
            </div>
          ))}
          {overrides.length === 0 && (
            <p className="text-center text-slate-400 py-10 font-bold uppercase text-xs">
              No temporary overrides active.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
