
import { todayYMD } from '../../utils/date';
import { useState, useEffect } from 'react';
import { hrService } from '../../services/hrService';
import { Employee, Attendance, LeaveBalance, Holiday, Team, AppConfig, LeaveWorkflow, CustomLeaveType } from '../../types';
import { DEFAULT_LEAVE_TYPES } from '../../constants';
import { setOrgTimeZone } from '../../utils/date';

export interface DashboardData {
  freshUser: Employee;
  activeShift?: Attendance;
  userBalance: LeaveBalance | null;
  leaveUsed: number;
  upcomingHoliday: Holiday | null;
  teamMembersCount: number;
  activeTeamMembers: number;
  teamInfo: Team | null;
  appConfig: AppConfig | null;
  myManager?: Employee;
  myTeamName: string;
  approverLabel: string;
  leaveTypes: CustomLeaveType[];
}

export const useDashboard = (user: any) => {
  const [data, setData] = useState<DashboardData | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const fetchData = async () => {
      setIsLoading(true);
      try {
        const today = todayYMD();
        const isAdmin = user.role === 'ADMIN' || user.role === 'HR';
        const isManager = user.role === 'MANAGER' || user.role === 'TEAM_LEAD' || user.role === 'MANAGEMENT';
        // EMPLOYEE accounts cannot read GET /api/employees (403). Only roles
        // allowed to list the directory fetch it; everyone else derives their
        // team / manager from the auth profile returned by /api/auth/me.
        const canListEmployees = isAdmin || isManager;

        // Dashboard only uses today's attendance (to count "present today").
        // Previously this pulled 30 days × whole-org = thousands of rows just
        // to filter down to ~today's <N>. Server-side filter is keyed by the
        // `date` column and the 2-min cache key is query-scoped, so this
        // coexists with wider queries from Reports / AttendanceLogs.
        const [active, balance, emps, leaves, hols, atts, teams, config, wfs, leaveTypes] = await Promise.all([
          hrService.getActiveAttendance(user.id),
          hrService.getLeaveBalance(user.id),
          canListEmployees ? hrService.getEmployees() : Promise.resolve([] as Employee[]),
          hrService.getLeaves(),
          hrService.getHolidays(),
          hrService.getAttendance({ since: today, until: today, maxRows: 500, skipSelfieUrls: true }),
          hrService.getTeams(),
          hrService.getConfig(),
          hrService.getWorkflows(),
          hrService.getLeaveTypes()
        ]);

        // Organization timezone drives all calendar-date keys (attendance, leave).
        setOrgTimeZone(config?.timezone);

        // Prefer the fresh employee record when the role may list it; otherwise
        // the auth user object already carries teamName/lineManagerName.
        const me = (emps.find(e => e.id === user.id) || user) as Employee;

        // 1. Calculate Stats
        const myUsedLeaves = leaves
          .filter(l => l.employeeId === user.id && l.status === 'APPROVED')
          .reduce((acc, curr) => acc + (curr.totalDays || 0), 0);

        const futureHols = hols
          .filter(h => h.date >= today)
          .sort((a, b) => a.date.localeCompare(b.date));

        // 2. Filter Team Members based on Role
        let visibleEmployees: Employee[] = [];
        let teamInfo: Team | null = null;

        if (isAdmin) {
          visibleEmployees = emps;
        } else if (isManager) {
          // STRICT MANAGER VISIBILITY:
          // 1. Find teams I lead
          const myLedTeams = teams.filter(t => t.leaderId === me.id);
          const myLedTeamIds = myLedTeams.map(t => t.id);
          
          // 2. Filter employees: Must report to me OR be in a team I lead
          visibleEmployees = emps.filter(e => 
            (e.teamId && myLedTeamIds.includes(e.teamId)) || 
            (e.lineManagerId === me.id)
          );
          
          // For Dashboard display, if I lead multiple teams, just show count. 
          // If I lead one, show that team name. If I lead none but have reports, show "Direct Reports".
          teamInfo = myLedTeams.length > 0 ? myLedTeams[0] : null;
        } else {
          // Employee: peers are not fetchable (no directory access) — counts
          // degrade to 0 rather than firing a 403. Team/manager names below
          // come from the auth profile.
          visibleEmployees = emps.filter(e => me.teamId && e.teamId === me.teamId);
        }

        const visibleIds = visibleEmployees.map(t => t.id);
        const presentToday = atts.filter(a => a.date === today && visibleIds.includes(a.profileId || ''));

        // 3. Context Info
        // Employees cannot list the directory; their team and manager names
        // arrive with the profile from /api/auth/me.
        const myManager = emps.find(e => e.id === me.lineManagerId)
          || (me.lineManagerName ? ({ id: me.lineManagerId || '', name: me.lineManagerName } as Employee) : undefined);
        const myTeamName = teams.find(t => t.id === me.teamId)?.name || me.teamName || 'Unassigned';
        const myWorkflow = wfs?.find((w: LeaveWorkflow) => w.department === me.department);
        const role = myWorkflow?.approverRole || 'LINE_MANAGER';
        const approverLabel = role === 'HR' ? 'HR Department' : (role === 'ADMIN' ? 'Admin' : 'Line Manager');

        setData({
          freshUser: me,
          activeShift: active,
          userBalance: balance,
          leaveUsed: myUsedLeaves,
          upcomingHoliday: futureHols[0] || null,
          teamMembersCount: visibleEmployees.length,
          activeTeamMembers: presentToday.length,
          teamInfo,
          appConfig: config,
          myManager,
          myTeamName,
          approverLabel,
          leaveTypes: leaveTypes || DEFAULT_LEAVE_TYPES
        });

      } catch (err: any) {
        // 403 can still happen mid-session (role change / stale token) and is
        // an expected authorization outcome — don't spam the console.
        if (err?.status !== 403) console.error("Dashboard data fetch failed", err);
      } finally {
        setIsLoading(false);
      }
    };
    fetchData();
  }, [user.id, user.role]);

  return { data, isLoading };
};
