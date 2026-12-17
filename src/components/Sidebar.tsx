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
  X,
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
  /** Closes the mobile/tablet drawer. */
  onClose?: () => void;
}

const ALL_ROLES = ['ADMIN', 'HR', 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'];

const Sidebar: React.FC<SidebarProps> = ({ currentPath, onNavigate, onLogout, role, user, onClose }) => {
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
    <aside className="w-full h-full bg-white flex flex-col border-r border-slate-100 shadow-sm relative z-50 overflow-hidden pb-[env(safe-area-inset-bottom)]">
      {/* The drawer is fixed to the top of the screen; this spacer keeps the
          close button and profile header clear of the status bar / notch. */}
      <div aria-hidden="true" className="h-[env(safe-area-inset-top)] w-full shrink-0 bg-white" />
      {/* Profile Header */}
      <div className="relative px-5 pt-6 pb-5 flex flex-col items-center text-center shrink-0">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close navigation menu"
          className="lg:hidden absolute top-3 right-3 p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <X size={18} aria-hidden="true" />
        </button>
        <div className="relative mb-3">
          <img
            src={avatarSrc(user?.avatar, user?.name)}
            className="w-20 h-20 rounded-full border-4 border-white shadow-lg bg-slate-50 object-cover"
            alt={(user?.name || 'User') + ' avatar'}
          />
          <div className="absolute bottom-1 right-1 w-4 h-4 bg-primary border-4 border-white rounded-full"></div>
        </div>
        <h2 className="text-lg font-semibold text-slate-900 leading-tight px-2 break-words">{user?.name || 'User Name'}</h2>
        <p className="text-[11px] font-bold text-slate-400 mt-1 uppercase tracking-tight px-2 break-words">{user?.designation || 'Specialist'}</p>
        <div className="w-full h-px bg-slate-100 mt-5"></div>
      </div>

      {/* Navigation + Sign Out (all scrollable) */}
      <nav aria-label="Main navigation" className="flex-1 px-3 space-y-0.5 overflow-y-auto overscroll-contain no-scrollbar pb-2">
        {filteredItems.map((item) => (
          <div key={item.id} className="relative group">
            <button
              onClick={() => onNavigate(item.id)}
              aria-current={currentPath === item.id ? 'page' : undefined}
              className={`w-full flex items-center gap-3 px-4 py-3 pr-14 rounded-xl transition-all duration-200 relative ${currentPath === item.id
                ? 'bg-primary-light/50 text-primary'
                : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900'}`}
            >
              {currentPath === item.id && (
                <div aria-hidden="true" className="absolute left-0 top-1/2 -translate-y-1/2 w-1.5 h-7 bg-primary rounded-r-full"></div>
              )}
              <item.icon size={20} aria-hidden="true" className={currentPath === item.id ? 'text-primary' : 'text-slate-400'} />
              <span className="font-semibold text-[13px] tracking-tight truncate">{item.label}</span>
              {item.id === 'notifications' && unreadCount > 0 && (
                <span
                  className="ml-auto shrink-0 min-w-[20px] h-5 px-1.5 flex items-center justify-center rounded-full bg-rose-600 text-white text-[10px] font-bold"
                  aria-label={unreadCount + ' unread notifications'}
                >
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>
            <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1">
              <HelpButton helpPointId={`sidebar.${item.id}`} size={14} variant="sidebar" />
              <ChevronRight aria-hidden="true" size={16} className={`transition-all duration-300 ${currentPath === item.id ? 'text-primary opacity-100 translate-x-0' : 'text-slate-200 opacity-0 -translate-x-2 group-hover:opacity-100 group-hover:translate-x-0'}`} />
            </div>
          </div>
        ))}

        {/* Sign Out */}
        <div className="pt-3 pb-2 space-y-3">
          <button
            onClick={onLogout}
            className="w-full flex items-center justify-between gap-2 p-4 bg-slate-50 border border-slate-100 rounded-2xl group hover:bg-rose-50 transition-all"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2.5 bg-white rounded-xl shadow-sm text-slate-600 group-hover:text-rose-600 transition-colors shrink-0">
                <LogOut size={18} />
              </div>
              <span className="font-semibold text-[13px] text-slate-900 uppercase tracking-tight truncate">Sign Out</span>
            </div>
            <ChevronRight size={18} className="text-slate-300 group-hover:text-rose-300 transition-colors shrink-0" />
          </button>

          <div className="text-center pb-1">
            <p className="text-[10px] font-semibold text-slate-300 uppercase tracking-[0.3em]">Grace Wood Industry</p>
          </div>
        </div>
      </nav>
    </aside>
  );
};

export default Sidebar;
