import React, { useState } from 'react';
import { Database, Menu, X, LayoutDashboard, Clock, CalendarDays, UserCircle, Sun, Moon, Search } from 'lucide-react';
import Sidebar from '../components/Sidebar';
import NotificationBell from '../components/notifications/NotificationBell';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useLocationPings } from '../hooks/attendance/useLocationPings';
import { DutyTrackingNotice } from '../components/attendance/DutyTrackingNotice';
import { stopDutyTracking } from '../services/locationPings/tracking';
import { attendanceService } from '../services/attendance.service';
import { apiClient } from '../services/api.client';
import { getTokens } from '../services/api';
import { useSearch } from '../context/SearchContext';
import { useToast } from '../context/ToastContext';
import { avatarSrc } from '../utils/avatar';


interface MainLayoutProps {
  children: React.ReactNode;
  currentPath: string;
  onNavigate: (path: string) => void;
}

const MainLayout: React.FC<MainLayoutProps> = ({ children, currentPath, onNavigate }) => {
  const { user, logout } = useAuth();
  // undefined = "not resolved yet"; null = confirmed no open session.
  // Never stop a background worker while the session lookup is merely
  // pending or failed offline.
  const [activeSessionId, setActiveSessionId] = React.useState<string | null | undefined>(undefined);

  // Duty-period location pings: while the user has an open attendance session,
  // capture GPS every 15 minutes. Stops automatically at check-out.
  React.useEffect(() => {
    if (!user) { setActiveSessionId(null); return; }
    setActiveSessionId(undefined);
    let mounted = true;
    const check = () => {
      // Do not probe the API after sign-out cleared the tokens.
      if (!getTokens()) return;
      attendanceService.getActiveAttendanceWithReconciliation(user.id)
        .then((res) => {
          if (!mounted) return;
          // Offline / transient failure: workdaySessionManager returns lookupFailed
          // instead of throwing. Keep the current value (or unknown) instead of
          // setting null and stopping a background worker that is still valid.
          if (res.lookupFailed) return;
          setActiveSessionId(res.active?.id ?? null);
        })
        .catch(() => {
          if (mounted) setActiveSessionId((current) => (current === undefined ? undefined : current));
        });
    };
    check();
    const unsub = apiClient.subscribe(check);
    return () => { mounted = false; unsub(); };
  }, [user]);
  useLocationPings(user ? activeSessionId : null);

  // Offline check-in queue: drain whenever connectivity returns (and once
  // on mount), not just when the user happens to open the Attendance page.
  React.useEffect(() => {
    if (!user) return;
    const drain = () => { attendanceService.drainCheckInQueue().catch(() => {}); };
    drain();
    window.addEventListener('online', drain);
    return () => window.removeEventListener('online', drain);
  }, [user]);

  const { darkMode, setDarkModePreference } = useTheme();
  const { setSearchOpen } = useSearch();
  const { showToast } = useToast();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  // Mobile drawer keyboard/scroll behaviour: Escape closes it and the page
  // behind it must not scroll while the slide-over is open.
  React.useEffect(() => {
    if (!isMobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsMobileMenuOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [isMobileMenuOpen]);

  // Report background offline-check-in syncs from anywhere in the app.
  React.useEffect(() => {
    const onSynced = (event: Event) => {
      const detail = (event as CustomEvent).detail as { drained?: number; deadLettered?: number } | undefined;
      if (detail && detail.drained && detail.drained > 0) {
        showToast(detail.drained + (detail.drained === 1 ? ' offline check-in synced' : ' offline check-ins synced'), 'success');
      } else if (detail && detail.deadLettered && detail.deadLettered > 0) {
        showToast('Some offline check-ins could not be synced — please submit them again.', 'error');
      }
    };
    window.addEventListener('gw-checkin-sync', onSynced as EventListener);
    return () => window.removeEventListener('gw-checkin-sync', onSynced as EventListener);
  }, [showToast]);


  const handleNavigate = (path: string) => {
    onNavigate(path);
    setIsMobileMenuOpen(false);
  };

  const handleLogout = async () => {
    // Do not leave a background GPS worker running for a signed-out account.
    await stopDutyTracking();
    await logout();
    onNavigate('dashboard'); // Reset path on logout
  };

  if (!user) return null;

  return (
    <div className="flex bg-[#fcfdfe] min-h-screen relative overflow-hidden">
      <a
        href="#main-content"
        onClick={(event) => {
          // The app is hash-routed: a bare #main-content fragment was treated
          // as an unknown route, redirecting the user back to #/dashboard and
          // dropping focus on <body>. Move focus explicitly instead.
          event.preventDefault();
          const target = document.getElementById('main-content');
          if (!target) return;
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: 'start' });
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-lg focus:bg-primary focus:text-white focus:font-semibold focus:shadow-lg"
      >
        Skip to content
      </a>
      {/* Mobile Overlay */}
      <div 
        className={`fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[60] md:hidden transition-opacity duration-300 ${isMobileMenuOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
        onClick={() => setIsMobileMenuOpen(false)}
      />

      {/* Sidebar */}
      <div id="mobile-navigation" className={`fixed h-full z-[70] transition-transform duration-300 ease-in-out md:translate-x-0 ${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <Sidebar 
          currentPath={currentPath} 
          onNavigate={handleNavigate} 
          onLogout={handleLogout} 
          role={user.role} 
          user={user}
        />
      </div>

      {/* Main Content Area */}
      <main className="flex-1 md:ml-80 flex flex-col min-h-screen max-w-full overflow-hidden">
        {/* Header */}
        <header className="h-20 bg-white border-b border-slate-50 flex items-center justify-between gap-2 px-4 sm:px-6 md:px-10 sticky top-0 z-40">
           <div className="flex items-center gap-2 sm:gap-4 min-w-0 flex-1">
              <button
                onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
                aria-label={isMobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
                aria-expanded={isMobileMenuOpen}
                aria-controls="mobile-navigation"
                className="p-2 -ml-2 text-slate-500 md:hidden hover:bg-slate-50 rounded-xl transition-all flex-shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {isMobileMenuOpen ? <X size={24} aria-hidden="true" /> : <Menu size={24} aria-hidden="true" />}
              </button>

              <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
                 <div className="hidden sm:block p-1.5 bg-white rounded-xl border border-primary/20 shadow-sm overflow-hidden md:hidden flex-shrink-0">
                    <img src="./img/logo.webp" className="w-10 h-10 object-contain" alt="Grace Wood Industry logo" />
                 </div>
                 <h2 aria-label="Grace Wood Industry" className="font-semibold text-lg sm:text-xl tracking-tighter text-primary md:hidden min-w-0 leading-tight">
                   <span className="sm:hidden">Grace Wood</span>
                   <span className="hidden sm:inline">Grace Wood Industry</span>
                 </h2>
                 <div className="hidden md:flex items-center gap-2 px-3 py-1 rounded-full border bg-slate-50 text-slate-400 border-slate-100">
                   <Database size={12} />
                   <span className="text-[9px] font-semibold uppercase tracking-widest">Grace Wood Industry</span>
                 </div>
              </div>
           </div>

           <div className="flex items-center gap-1 sm:gap-3 flex-shrink-0">
              <button
                onClick={() => setSearchOpen(true)}
                className="p-2 sm:p-2.5 rounded-xl text-slate-500 hover:text-primary hover:bg-slate-100 transition-all flex-shrink-0"
                aria-label="Search pages and tools (Ctrl+K)"
                title="Search (Ctrl+K)"
              >
                <Search size={20} aria-hidden="true" />
              </button>
              <button
                onClick={() => setDarkModePreference(darkMode ? 'light' : 'dark')}
                className="p-2 sm:p-2.5 rounded-xl text-slate-500 hover:text-primary hover:bg-slate-100 transition-all flex-shrink-0"
                aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
                title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              >
                {darkMode ? <Sun size={20} /> : <Moon size={20} />}
              </button>
              <NotificationBell onNavigate={handleNavigate} />
              <button
                type="button"
                className="flex-shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                onClick={() => handleNavigate('profile')}
                aria-label="Open my profile"
                title="My profile"
              >
                <img
                  src={avatarSrc(user.avatar, user.name)}
                  className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-slate-50 object-cover ring-2 ring-transparent hover:ring-primary transition-all shadow-sm flex-shrink-0"
                  alt={(user.name || 'User') + ' avatar'}
                  width={40}
                  height={40}
                />
              </button>
           </div>
        </header>

        {/* Content */}
        <div id="main-content" tabIndex={-1} className="flex-1 p-6 md:p-12 w-full pb-28 md:pb-12 overflow-x-hidden outline-none">
          <div className="max-w-4xl mx-auto w-full">
            {activeSessionId && <DutyTrackingNotice active={!!activeSessionId} />}
            {children}
          </div>

        </div>

        {/* Bottom Navigation (Mobile) */}
        <nav aria-label="Primary" className="md:hidden fixed bottom-0 left-0 right-0 bg-white/90 backdrop-blur-2xl border-t border-slate-100 flex items-center justify-around p-4 z-50 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <button 
            onClick={() => handleNavigate('dashboard')}
            aria-current={currentPath === 'dashboard' ? 'page' : undefined}
            className={`flex flex-col items-center gap-1 transition-all ${currentPath === 'dashboard' ? 'text-primary' : 'text-slate-400'}`}
          >
            <LayoutDashboard size={20} className={currentPath === 'dashboard' ? 'scale-110' : ''} />
            <span className="text-[9px] font-semibold uppercase tracking-tighter">Home</span>
          </button>
          <button 
            onClick={() => handleNavigate('attendance-logs')}
            aria-current={currentPath === 'attendance-logs' || currentPath === 'attendance-audit' ? 'page' : undefined}
            className={`flex flex-col items-center gap-1 transition-all ${currentPath === 'attendance-logs' || currentPath === 'attendance-audit' ? 'text-primary' : 'text-slate-400'}`}
          >
            <Clock size={20} className={currentPath === 'attendance-logs' || currentPath === 'attendance-audit' ? 'scale-110' : ''} />
            <span className="text-[9px] font-semibold uppercase tracking-tighter">History</span>
          </button>
          <button 
            onClick={() => handleNavigate('leave')}
            aria-current={currentPath === 'leave' ? 'page' : undefined}
            className={`flex flex-col items-center gap-1 transition-all ${currentPath === 'leave' ? 'text-primary' : 'text-slate-400'}`}
          >
            <CalendarDays size={20} className={currentPath === 'leave' ? 'scale-110' : ''} />
            <span className="text-[9px] font-semibold uppercase tracking-tighter">Leave</span>
          </button>
          <button 
            onClick={() => handleNavigate('profile')}
            aria-current={currentPath === 'profile' ? 'page' : undefined}
            className={`flex flex-col items-center gap-1 transition-all ${currentPath === 'profile' ? 'text-primary' : 'text-slate-400'}`}
          >
            <UserCircle size={20} className={currentPath === 'profile' ? 'scale-110' : ''} />
            <span className="text-[9px] font-semibold uppercase tracking-tighter">Account</span>
          </button>
        </nav>
      </main>
    </div>
  );
};

export default MainLayout;
