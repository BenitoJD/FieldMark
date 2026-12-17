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
import { useDialogA11y } from '../hooks/useDialogA11y';
import { useMediaQuery } from '../hooks/useMediaQuery';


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

  // Track the desktop breakpoint in JS: below lg the sidebar is a modal drawer
  // (needs focus trapping + inert when closed), at lg+ it is a persistent rail.
  // The guarded hook returns the desktop layout when matchMedia is absent
  // (jsdom/SSR) instead of throwing during the first render.
  const isDesktop = useMediaQuery('(min-width: 1024px)', true);

  // Escape, Tab trapping, body-scroll lock and focus restoration for the
  // mobile/tablet drawer. The same hook powers every modal in the app.
  const mobileNav = useDialogA11y({
    open: !isDesktop && isMobileMenuOpen,
    onClose: () => setIsMobileMenuOpen(false),
    ariaLabel: 'Main navigation',
  });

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
    <div className="flex bg-[#fcfdfe] min-h-[100dvh] relative">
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
        className="sr-only focus:not-sr-only focus:fixed focus:top-[calc(0.5rem+env(safe-area-inset-top))] focus:left-2 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-lg focus:bg-primary focus:text-white focus:font-semibold focus:shadow-lg"
      >
        Skip to content
      </a>
      {/* Mobile/tablet overlay — the sidebar becomes a drawer below lg. */}
      <div
        className={`fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[60] lg:hidden transition-opacity duration-300 ${isMobileMenuOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
        onClick={() => setIsMobileMenuOpen(false)}
      />

      {/* Sidebar: drawer below lg, persistent rail from lg up. */}
      <div
        id="mobile-navigation"
        ref={!isDesktop ? mobileNav.ref : undefined}
        {...(!isDesktop ? mobileNav.dialogProps : {})}
        inert={!isDesktop && !isMobileMenuOpen ? true : undefined}
        aria-hidden={!isDesktop && !isMobileMenuOpen ? true : undefined}
        className={`fixed top-0 left-0 h-[100dvh] w-72 max-w-[85vw] z-[70] transition-transform duration-300 ease-in-out lg:translate-x-0 ${isMobileMenuOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full'}`}
      >
        <Sidebar
          currentPath={currentPath}
          onNavigate={handleNavigate}
          onLogout={handleLogout}
          role={user.role}
          user={user}
          onClose={() => setIsMobileMenuOpen(false)}
        />
      </div>

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 lg:ml-72 flex flex-col min-h-[100dvh] max-w-full">
        {/* Header. It owns the top safe-area inset so the burger and the
            other header controls stay tappable below the Android status bar
            (Capacitor edge-to-edge WebView) and the notch (installed PWA),
            including while the header is stuck to the top of the viewport. */}
        <header className="sticky top-0 z-40 border-b border-slate-100 bg-white/95 pt-[env(safe-area-inset-top)] backdrop-blur supports-[backdrop-filter]:bg-white/80">
          <div className="flex h-16 items-center justify-between gap-2 px-3 sm:px-6 lg:h-20 lg:px-8">
           <div className="flex items-center gap-2 sm:gap-4 min-w-0 flex-1">
              <button
                onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
                aria-label={isMobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
                aria-expanded={isMobileMenuOpen}
                aria-controls="mobile-navigation"
                className="p-2 -ml-1 text-slate-500 lg:hidden hover:bg-slate-50 rounded-xl transition-all flex-shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {isMobileMenuOpen ? <X size={24} aria-hidden="true" /> : <Menu size={24} aria-hidden="true" />}
              </button>

              <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
                 <div className="hidden sm:block p-1.5 bg-white rounded-xl border border-primary/20 shadow-sm overflow-hidden lg:hidden flex-shrink-0">
                    <img src="./img/logo.webp" className="h-9 w-auto max-w-[44px] object-contain" alt="Grace Wood Industry logo" />
                 </div>
                 <h2 aria-label="Grace Wood Industry" className="font-semibold text-base sm:text-xl tracking-tighter text-primary lg:hidden min-w-0 leading-tight truncate">
                   <span className="sm:hidden">Grace Wood</span>
                   <span className="hidden sm:inline">Grace Wood Industry</span>
                 </h2>
                 <div className="hidden lg:flex items-center gap-2 px-3 py-1 rounded-full border bg-slate-50 text-slate-400 border-slate-100">
                   <Database size={12} />
                   <span className="text-[9px] font-semibold uppercase tracking-widest">Grace Wood Industry</span>
                 </div>
              </div>
           </div>

           <div className="flex items-center gap-0.5 sm:gap-2 flex-shrink-0">
              <button
                onClick={() => setSearchOpen(true)}
                className="p-1.5 sm:p-2.5 rounded-xl text-slate-500 hover:text-primary hover:bg-slate-100 transition-all flex-shrink-0"
                aria-label="Search pages and tools (Ctrl+K)"
                title="Search (Ctrl+K)"
              >
                <Search size={20} aria-hidden="true" />
              </button>
              <button
                onClick={() => setDarkModePreference(darkMode ? 'light' : 'dark')}
                className="hidden min-[360px]:flex p-1.5 sm:p-2.5 rounded-xl text-slate-500 hover:text-primary hover:bg-slate-100 transition-all flex-shrink-0"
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
                  className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-slate-50 object-cover ring-2 ring-transparent hover:ring-primary transition-all shadow-sm flex-shrink-0"
                  alt={(user.name || 'User') + ' avatar'}
                  width={40}
                  height={40}
                />
              </button>
          </div>
          </div>
        </header>

        {/* Content */}
        <div id="main-content" tabIndex={-1} className="flex-1 px-4 py-5 sm:px-6 sm:py-7 lg:px-8 lg:py-8 w-full pb-28 lg:pb-10 outline-none">
          <div className="app-shell-width min-w-0">
            {activeSessionId && <DutyTrackingNotice active={!!activeSessionId} />}
            {children}
          </div>

        </div>

        {/* Bottom Navigation (phone + tablet, below lg) */}
        <nav
          aria-label="Primary"
          className="app-bottom-nav lg:hidden fixed bottom-0 left-0 right-0 bg-white/95 backdrop-blur-2xl border-t border-slate-100 flex items-stretch justify-around px-1 pt-1.5 z-50 pb-[calc(0.375rem+env(safe-area-inset-bottom))]"
        >
          <button
            onClick={() => handleNavigate('dashboard')}
            aria-current={currentPath === 'dashboard' ? 'page' : undefined}
            className={`flex flex-col items-center justify-center gap-1 flex-1 min-h-[48px] rounded-xl transition-all ${currentPath === 'dashboard' ? 'text-primary' : 'text-slate-400'}`}
          >
            <LayoutDashboard size={20} className={currentPath === 'dashboard' ? 'scale-110' : ''} />
            <span className="text-[10px] font-semibold uppercase tracking-tight">Home</span>
          </button>
          {/* Launcher, not a destination: App.tsx renders the attendance
              capture screen outside MainLayout, so this tab is never current. */}
          <button
            onClick={() => handleNavigate('attendance')}
            className="flex flex-col items-center justify-center gap-1 flex-1 min-h-[48px] rounded-xl transition-all text-slate-500"
          >
            <span className="flex items-center justify-center w-8 h-8 rounded-full bg-primary text-white shadow-sm">
              <Clock size={17} />
            </span>
            <span className="text-[10px] font-semibold uppercase tracking-tight">Check in</span>
          </button>
          <button
            onClick={() => handleNavigate('attendance-logs')}
            aria-current={currentPath === 'attendance-logs' || currentPath === 'attendance-audit' ? 'page' : undefined}
            className={`flex flex-col items-center justify-center gap-1 flex-1 min-h-[48px] rounded-xl transition-all ${currentPath === 'attendance-logs' || currentPath === 'attendance-audit' ? 'text-primary' : 'text-slate-400'}`}
          >
            <Clock size={20} className={currentPath === 'attendance-logs' || currentPath === 'attendance-audit' ? 'scale-110' : ''} />
            <span className="text-[10px] font-semibold uppercase tracking-tight">History</span>
          </button>
          <button
            onClick={() => handleNavigate('leave')}
            aria-current={currentPath === 'leave' ? 'page' : undefined}
            className={`flex flex-col items-center justify-center gap-1 flex-1 min-h-[48px] rounded-xl transition-all ${currentPath === 'leave' ? 'text-primary' : 'text-slate-400'}`}
          >
            <CalendarDays size={20} className={currentPath === 'leave' ? 'scale-110' : ''} />
            <span className="text-[10px] font-semibold uppercase tracking-tight">Leave</span>
          </button>
          <button
            onClick={() => handleNavigate('profile')}
            aria-current={currentPath === 'profile' ? 'page' : undefined}
            className={`flex flex-col items-center justify-center gap-1 flex-1 min-h-[48px] rounded-xl transition-all ${currentPath === 'profile' ? 'text-primary' : 'text-slate-400'}`}
          >
            <UserCircle size={20} className={currentPath === 'profile' ? 'scale-110' : ''} />
            <span className="text-[10px] font-semibold uppercase tracking-tight">Account</span>
          </button>
        </nav>
      </main>
    </div>
  );
};

export default MainLayout;
