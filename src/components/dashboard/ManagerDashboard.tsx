
import React from 'react';
import { ShieldCheck, Plus, Users } from 'lucide-react';
import { DashboardData } from '../../hooks/dashboard/useDashboard';
import { DashboardHeader } from './DashboardHeader';
import { DashboardStats } from './DashboardStats';
import { AnnouncementWidget } from './AnnouncementWidget';

interface Props {
  data: DashboardData;
  isLoading: boolean;
  onNavigate: (path: string, params?: any) => void;
}

export const ManagerDashboard: React.FC<Props> = ({ data, isLoading, onNavigate }) => {
  const balanceTypes = data.leaveTypes?.filter(t => t.hasBalance) || [];
  const totalRemaining = balanceTypes.reduce((sum, t) => sum + ((data.userBalance?.[t.id] as number) || 0), 0);

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      <DashboardHeader 
        user={data.freshUser} 
        activeShift={data.activeShift} 
        appConfig={data.appConfig} 
        isLoading={isLoading}
        onNavigate={onNavigate} 
      />

      <h2 className="sr-only">Dashboard summary</h2>
      <DashboardStats 
        leaveUsed={data.leaveUsed} 
        upcomingHoliday={data.upcomingHoliday} 
        isLoading={isLoading}
      />


      {!isLoading && (
        <>
          {/* Leave Allocation Card */}
          <div className="bg-white rounded-xl border border-slate-100 shadow-xl overflow-hidden animate-in slide-in-from-bottom-4">
            <div className="bg-primary p-5 pb-10 sm:p-8 sm:pb-12 relative overflow-hidden flex items-center justify-between">
              <h2 className="text-xl sm:text-2xl font-semibold text-white tracking-tight mt-2 sm:mt-4">Leave Allocation</h2>
              <ShieldCheck className="text-white/20 absolute -right-4 -bottom-4 w-24 h-24 sm:w-32 sm:h-32" />
            </div>
            
            <div className="px-4 sm:px-8 -mt-6">
              <div className="bg-white rounded-2xl sm:rounded-3xl p-5 sm:p-8 border border-slate-100 shadow-lg space-y-5 sm:space-y-8">
                <div className="grid grid-cols-3 items-center gap-2 sm:gap-0 sm:divide-x sm:divide-slate-100">
                  {balanceTypes.map(lt => (
                    <div key={lt.id} className="text-center min-w-0 px-1">
                      <p className="text-[10px] sm:text-[10px] font-semibold text-slate-400 uppercase tracking-wider sm:tracking-widest mb-2 truncate" title={lt.name}>{lt.name.replace(' Leave', '')}</p>
                      <p className="text-xl sm:text-2xl font-semibold text-primary">{(data.userBalance?.[lt.id] as number) || 0}</p>
                    </div>
                  ))}
                </div>

                <p className="text-center text-sm text-slate-500 font-medium">
                  You have <span className="font-semibold text-slate-900">{totalRemaining} total days</span> remaining for the current fiscal year.
                </p>

                <button 
                  onClick={() => onNavigate('leave', { autoOpen: true })}
                  className="w-full py-4 sm:py-5 bg-primary text-white rounded-2xl font-semibold uppercase tracking-wider sm:tracking-widest text-[11px] sm:text-xs flex items-center justify-center gap-2 sm:gap-3 shadow-xl shadow-primary-light hover:bg-primary-hover transition-all active:scale-95"
                >
                  <Plus size={18} /> Apply for Leave
                </button>
              </div>
            </div>
            <div className="h-6"></div>
          </div>

          {/* Team Directory Shortcut */}
          <button
            type="button"
            className="w-full text-left bg-white p-4 sm:p-6 rounded-3xl border border-slate-100 shadow-sm flex items-center justify-between gap-3 transition-all cursor-pointer hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            onClick={() => onNavigate('employees')}
          >
            <div className="flex items-center gap-3 sm:gap-4 min-w-0">
              <div className="w-10 h-10 sm:w-12 sm:h-12 shrink-0 bg-emerald-50 text-emerald-600 rounded-2xl flex items-center justify-center">
                <Users size={24} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <span className="block font-semibold text-slate-900 leading-tight">Team Directory</span>
                <p className="text-[10px] font-bold text-slate-400 uppercase mt-1">
                  {data.teamInfo?.name || data.freshUser.department}
                </p>
              </div>
            </div>
            <div className="text-right shrink-0">
              <p className="text-xs font-semibold text-emerald-600">{data.activeTeamMembers} Active</p>
              <p className="text-[10px] font-bold text-slate-300 uppercase tracking-widest">Out of {data.teamMembersCount}</p>
            </div>
          </button>

          {/* Announcements Widget */}
          <AnnouncementWidget user={data.freshUser} onNavigate={onNavigate} />
        </>
      )}
    </div>
  );
};
