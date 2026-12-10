
import React from 'react';
import {
  LayoutDashboard,
  Users,
  CalendarDays,
  BarChart3,
  Settings,
  LogOut,
  Network,
  UserCircle,
  ChevronRight,
  List,
  History,
  FileClock,
  Timer,
  ClipboardCheck,
  Megaphone,
  Bell,
  ServerCog,
} from 'lucide-react';
import HelpButton from './onboarding/HelpButton';
import { avatarSrc } from '../utils/avatar';
import { useNotificationContextOptional } from '../context/NotificationContext';

interface SidebarProps {
  currentPath: string;
  onNavigate: (path: string) => void;
  onLogout: () => void;
  role: string;
  user?: any;
}

const ALL_ROLES = ['ADMIN', 'HR', 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'];

const Sidebar: React.FC<SidebarProps> = ({ currentPath, onNavigate, onLogout, role, user }) => {
  const notifications = useNotificationContextOptional();
  const unreadCount = notifications?.unreadCount ?? 0;
  const menuItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: ['ADMIN', 'HR', 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'] },
    { id: 'profile', label: 'My Profile', icon: UserCircle, roles: ['ADMIN', 'HR', 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'] },
    { id: 'attendance-logs', label: 'My Attendance', icon: History, roles: ['ADMIN', 'HR', 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'] },
    { id: 'attendance-audit', label: 'Attendance Audit', icon: List, roles: ['ADMIN', 'HR', 'MANAGER'] },
    { id: 'overtime', label: 'Overtime', icon: Timer, roles: ['ADMIN', 'HR', 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'] },
    { id: 'audit', label: 'Audit Trail', icon: FileClock, roles: ['ADMIN', 'HR'] },
    { id: 'leave', label: 'Leave', icon: CalendarDays, roles: ['ADMIN', 'HR', 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'] },
    { id: 'announcements', label: 'Announcements', icon: Megaphone, roles: ['ADMIN', 'HR', 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'] },
    { id: 'notifications', label: 'Notifications', icon: Bell, roles: ALL_ROLES },
    // ADMIN/HR organisation-wide delivery log + send console.
    { id: 'admin-notifications', label: 'Manage Notifications', icon: Bell, roles: ['ADMIN', 'HR'] },
    // EMPLOYEE can open the read-only team view (same page, employee-scoped API
    // path) — previously it was hidden but deep links still rendered it.
    { id: 'employees', label: 'Team Directory', icon: Users, roles: ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE'] },
    { id: 'performance-review', label: 'Performance', icon: ClipboardCheck, roles: ['ADMIN', 'HR', 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'] },
    { id: 'organization', label: 'Organization', icon: Network, roles: ['ADMIN', 'HR'] },
    { id: 'reports', label: 'Reports', icon: BarChart3, roles: ['ADMIN', 'HR'] },
    { id: 'system-health', label: 'System Health', icon: ServerCog, roles: ['ADMIN'] },
    { id: 'settings', label: 'Settings', icon: Settings, roles: ['ADMIN', 'HR'] },
  ];

  const filteredItems = menuItems.filter(item => item.roles.includes(role));

  return (
    <aside className="w-80 bg-white h-screen flex flex-col border-r border-slate-100 shadow-sm relative z-50">
      {/* Profile Header */}
      <div className="p-10 pb-8 flex flex-col items-center text-center">
        <div className="relative mb-4">
          <img
            src={avatarSrc(user?.avatar, user?.name)}
            className="w-24 h-24 rounded-full border-4 border-white shadow-xl bg-slate-50 object-cover"
            alt={(user?.name || 'User') + ' avatar'}
          />
          <div className="absolute bottom-1 right-1 w-5 h-5 bg-primary border-4 border-white rounded-full"></div>
        </div>
        <h2 className="text-xl font-semibold text-slate-900 leading-tight">{user?.name || 'User Name'}</h2>
        <p className="text-xs font-bold text-slate-400 mt-1 uppercase tracking-tight">{user?.designation || 'Specialist'}</p>
        <div className="w-full h-px bg-slate-50 mt-8"></div>
      </div>

      {/* Navigation + Sign Out (all scrollable) */}
      <nav aria-label="Main navigation" className="flex-1 px-4 space-y-1 overflow-y-auto no-scrollbar">
        {filteredItems.map((item) => (
          <div key={item.id} className="relative group">
            <button
              onClick={() => onNavigate(item.id)}
              aria-current={currentPath === item.id ? 'page' : undefined}
              className={`w-full flex items-center gap-4 px-6 py-4 pr-16 rounded-2xl transition-all duration-300 relative ${
                currentPath === item.id
                  ? 'bg-primary-light/50 text-primary'
                  : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              {currentPath === item.id && (
                <div aria-hidden="true" className="absolute left-0 top-1/2 -translate-y-1/2 w-1.5 h-8 bg-primary rounded-r-full"></div>
              )}
              <item.icon size={22} aria-hidden="true" className={currentPath === item.id ? 'text-primary' : 'text-slate-400'} />
              <span className="font-bold text-sm tracking-tight truncate">{item.label}</span>
              {item.id === 'notifications' && unreadCount > 0 && (
                <span
                  className="ml-auto shrink-0 min-w-[20px] h-5 px-1.5 flex items-center justify-center rounded-full bg-rose-600 text-white text-[10px] font-bold"
                  aria-label={unreadCount + ' unread notifications'}
                >
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>
            <div className="absolute right-4 top-1/2 -translate-y-1/2 flex items-center gap-1">
              <HelpButton helpPointId={`sidebar.${item.id}`} size={14} variant="sidebar" />
              <ChevronRight aria-hidden="true" size={16} className={`transition-all duration-300 ${currentPath === item.id ? 'text-primary opacity-100 translate-x-0' : 'text-slate-200 opacity-0 -translate-x-2 group-hover:opacity-100 group-hover:translate-x-0'}`} />
            </div>
          </div>
        ))}

        {/* Sign Out */}
        <div className="pt-4 pb-2 space-y-4">
          <button
            onClick={onLogout}
            className="w-full flex items-center justify-between p-6 bg-slate-50 border border-slate-100 rounded-3xl group hover:bg-rose-50 transition-all"
          >
            <div className="flex items-center gap-4">
              <div className="p-3 bg-white rounded-2xl shadow-sm text-slate-600 group-hover:text-rose-600 transition-colors">
                <LogOut size={20} />
              </div>
              <span className="font-semibold text-sm text-slate-900 uppercase tracking-tight">Sign Out</span>
            </div>
            <ChevronRight size={18} className="text-slate-300 group-hover:text-rose-300 transition-colors" />
          </button>

          <div className="text-center">
            <p className="text-[10px] font-semibold text-slate-300 uppercase tracking-[0.3em]">Grace Wood Industry</p>
          </div>
        </div>
      </nav>
    </aside>
  );
};

export default Sidebar;
