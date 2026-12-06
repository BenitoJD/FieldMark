
import React, { useState, useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { hrService } from '../services/hrService';
import { LeaveRequest, LeaveBalance, Employee, Team } from '../types';
import { useSubscription } from '../context/SubscriptionContext';

// New Modules
import { LeaveGuidelines } from '../components/leave/LeaveGuidelines';
import EmployeeLeaveModule from '../components/leave/EmployeeLeaveModule';
import ManagerialLeaveModule from '../components/leave/ManagerialLeaveModule';
import { HRLeaveModule } from '../components/leave/HRLeaveModule';

interface LeaveProps {
  user: any;
  autoOpen?: boolean;
  /** When provided, scrolls to / highlights the leave request with this ID */
  openLeaveId?: string;
}

const Leave: React.FC<LeaveProps> = ({ user, autoOpen, openLeaveId }) => {
  const isAdmin = user.role === 'ADMIN' || user.role === 'HR';
  const isManager = user.role === 'MANAGER' || user.role === 'TEAM_LEAD' || user.role === 'MANAGEMENT';
  // EMPLOYEE accounts cannot read GET /api/employees (403). Only managerial
  // roles need the directory list here (to resolve direct reports); employees
  // still get their own requests/balance and see a manager hub when they lead
  // a team (detected from teams/leaves below).
  const canListEmployees = isAdmin || isManager;

  // Subscription check
  const { canPerformAction } = useSubscription();
  const canWrite = canPerformAction('write');

  const [isInitializing, setIsInitializing] = useState(true);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [balance, setBalance] = useState<LeaveBalance | null>(null);
  // Managers need team membership to see their team's requests in every status.
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);

  const refreshData = async () => {
    try {
      const [fetchedLeaves, userBalance, emps, tms] = await Promise.all([
        hrService.getLeaves(),
        hrService.getLeaveBalance(user.id),
        canListEmployees ? hrService.getEmployees() : Promise.resolve([] as Employee[]),
        hrService.getTeams(),
      ]);
      setLeaves(fetchedLeaves);
      setBalance(userBalance);
      setEmployees(emps);
      setTeams(tms);
    } catch (e: any) { 
      // 403 is an expected authorization outcome for lower roles — stay quiet.
      if (e?.status !== 403) console.error("Refresh failed", e); 
    } finally { 
      setIsInitializing(false); 
    }
  };

  useEffect(() => { 
    setIsInitializing(true);
    refreshData(); 
  }, [user.id]);

  // The hub follows who actually manages people, not only the role: a "Commercial Manager"
  // with role EMPLOYEE who leads a team or has direct reports still reviews their leave.
  const leadsTeam = teams.some(t => t.leaderId === user.id);
  const managesPeople = leadsTeam
    || employees.some(e => e.lineManagerId === user.id)
    || leaves.some(l => l.lineManagerId === user.id && l.employeeId !== user.id);
  const showManagerHub = isManager || managesPeople;

  if (isInitializing) {
    return (
      <div className="h-64 flex items-center justify-center text-slate-400">
        <Loader2 className="animate-spin text-indigo-600" size={32} />
      </div>
    );
  }

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-20">

      {/* Page heading: modules below start at h2 so the outline stays h1 > h2 > h3. */}
      <div>
        <h1 className="text-3xl font-semibold text-slate-900 tracking-tight">Leave &amp; Time Off</h1>
        <p className="text-sm text-slate-500 font-medium">Apply for leave, track balances and review approvals</p>
      </div>

      {/* 1. Global Guidelines Display */}
      <LeaveGuidelines role={user.role} />

      {/* 2. Employee Module (Everyone gets this) */}
      <EmployeeLeaveModule
        user={user}
        balance={balance}
        history={leaves.filter(l => l.employeeId === user.id)}
        onRefresh={refreshData}
        initialOpen={autoOpen}
        openLeaveId={openLeaveId}
        readOnly={!canWrite}
      />

      {/* 3. Managerial Module (Team Leads, Managers, Directors) */}
      {showManagerHub && (
        <div className="pt-12 border-t border-slate-100">
          <ManagerialLeaveModule
            user={user}
            requests={leaves}
            employees={employees}
            teams={teams}
            onRefresh={refreshData}
            roleLabel={user.role === 'TEAM_LEAD' || (!isManager && leadsTeam) ? 'Team Lead' : user.role === 'MANAGEMENT' ? 'Director' : 'Manager'}
            readOnly={!canWrite}
          />
        </div>
      )}

      {/* 4. HR/Admin Module (Compliance) */}
      {isAdmin && (
        <div className="pt-12 border-t border-slate-100">
          <HRLeaveModule
            user={user}
            requests={leaves}
            onRefresh={refreshData}
            readOnly={!canWrite}
          />
        </div>
      )}
    </div>
  );
};

export default Leave;
