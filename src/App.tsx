import React, { useState, useEffect, useCallback, Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { SearchProvider } from './context/SearchContext';
import { ToastProvider, useToast } from './context/ToastContext';
import MainLayout from './layouts/MainLayout';
import SearchDialog from './components/search/SearchDialog';
import { PWAUpdateBanner } from './components/PWAUpdateBanner';
import { UpdateProvider } from './context/UpdateContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ConnectionBanner } from './components/common/ConnectionBanner';
import { lazyWithReload } from './utils/lazyWithReload';

// Eager: the page every launch shows first.
import Login from './pages/Login';
import { ResetPassword } from './pages/ResetPassword';

// Lazy: authenticated pages loaded on demand after login.
// lazyWithReload auto-recovers from stale chunk hashes after a deploy
// (one-shot reload + SW/cache wipe) so users don't get stuck on a blank
// page when their cached service worker still references deleted assets.
const Dashboard = lazyWithReload(() => import('./pages/Dashboard'));
const EmployeeDirectory = lazyWithReload(() => import('./pages/EmployeeDirectory'));
const Attendance = lazyWithReload(() => import('./pages/Attendance'));
const AttendanceLogs = lazyWithReload(() => import('./pages/AttendanceLogs'));
const Overtime = lazyWithReload(() => import('./pages/Overtime'));
const Leave = lazyWithReload(() => import('./pages/Leave'));
const Settings = lazyWithReload(() => import('./pages/Settings'));
const Reports = lazyWithReload(() => import('./pages/Reports'));
const Organization = lazyWithReload(() => import('./pages/Organization'));
const PerformanceReview = lazyWithReload(() => import('./pages/PerformanceReview'));
const Announcements = lazyWithReload(() => import('./pages/Announcements'));
const AdminNotifications = lazyWithReload(() => import('./pages/AdminNotifications'));
const Notifications = lazyWithReload(() => import('./pages/Notifications'));
const AuditTrail = lazyWithReload(() => import('./pages/AuditTrail'));
const DualCameraLab = lazyWithReload(() => import('./pages/DualCameraLab'));
const SystemHealth = lazyWithReload(() => import('./pages/SystemHealth'));

import { getCurrentRoute, navigateToRoute, replaceRoute, DeepLinkRoute } from './utils/deeplink';
import { ConfirmHost } from './components/common/ConfirmHost';
import { NotificationProvider } from './context/NotificationContext';
import { setDocumentTitlePage, setDocumentTitleSignedOut } from './utils/documentTitle';

const suspenseFallback = (
  <div className="h-screen w-full flex items-center justify-center bg-slate-50">
    <Loader2 className="animate-spin text-primary" size={48} />
  </div>
);

/**
 * Role gates for authenticated routes. The sidebar hides these items, but the
 * hash router previously rendered them for any role when deep-linked — the
 * pages are now guarded centrally so a MANAGER/EMPLOYEE cannot load admin
 * consoles (the API already enforced this server-side; this is the UI half).
 */
const ROLE_GATED_ROUTES: Record<string, string[]> = {
  'attendance-audit': ['ADMIN', 'HR', 'MANAGER'],
  'admin-notifications': ['ADMIN', 'HR'],
  audit: ['ADMIN', 'HR'],
  organization: ['ADMIN', 'HR'],
  reports: ['ADMIN', 'HR'],
  settings: ['ADMIN', 'HR'],
  'system-health': ['ADMIN'],
};

const isRouteAllowed = (path: string, role?: string): boolean => {
  const allowed = ROLE_GATED_ROUTES[path];
  if (!allowed) return true;
  return !!role && allowed.includes(role);
};

// The app is hash-routed, so the document title never changed on navigation.
// Keep a descriptive title per route (and restore the login title on logout).
// The notification provider overlays the unread prefix: (3) Dashboard — …
const PAGE_TITLES: Record<string, string> = {
  dashboard: 'Dashboard',
  profile: 'My Profile',
  employees: 'Team Directory',
  attendance: 'Attendance',
  'attendance-logs': 'My Attendance',
  'attendance-audit': 'Attendance Audit',
  overtime: 'Overtime',
  leave: 'Leave',
  announcements: 'Announcements',
  notifications: 'Notifications',
  'admin-notifications': 'Manage Notifications',
  audit: 'Audit Trail',
  'performance-review': 'Performance Reviews',
  settings: 'Settings',
  reports: 'Reports',
  'system-health': 'System Health',
  organization: 'Organization & Setup',
  'camera-lab': 'Dual Camera Lab',
};

const AppContent: React.FC = () => {
  const { user, isLoading, login } = useAuth();
  const { showToast } = useToast();
  const [currentPath, setCurrentPath] = useState('dashboard');
  const [navParams, setNavParams] = useState<any>(null);
  const [showPasswordReset, setShowPasswordReset] = useState(false);

  // Descriptive document.title per route (web + AT tab labels). The unread
  // prefix is owned by NotificationProvider via utils/documentTitle, so both
  // writers compose instead of overwriting each other.
  useEffect(() => {
    if (isLoading) return;
    if (!user) {
      setDocumentTitleSignedOut(true);
      return;
    }
    setDocumentTitleSignedOut(false);
    setDocumentTitlePage(PAGE_TITLES[currentPath] ?? null);
  }, [user, isLoading, currentPath]);

  // Check URL for a password recovery redirect on mount: /?reset=1 (query)
  // or #type=recovery (hash). With no email system the normal entry is the
  // in-app admin reset, but this keeps recovery links working end to end.
  useEffect(() => {
    const queryReset = new URLSearchParams(window.location.search).get('reset') === '1';
    const hashRecovery = window.location.hash.includes('type=recovery');
    if (queryReset || hashRecovery) {
      setShowPasswordReset(true);
      if (queryReset) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
    }
  }, []);

  // Legacy clean-path redirect: the app is hash-routed; make sure a bookmark
  // like /dashboard still lands on the right place.
  useEffect(() => {
    const path = window.location.pathname;
    if (path === '/dashboard' || path === '/dashboard/') {
      window.location.replace('/#/dashboard');
    }
  }, []);

  /** Resolve + role-check a parsed deep-link route, then apply it. */
  const applyRoute = useCallback((route: DeepLinkRoute) => {
    const hash = window.location.hash.replace(/^#/, '').replace(/\/+$/, '');
    let path = route.path;
    let params = route.params;
    if (path === 'attendance' && !params) {
      // Hash pattern matched a shortcut — derive autoStart from the hash.
      if (hash === '/attendance/quick-office') params = { autoStart: 'OFFICE' };
      else if (hash === '/attendance/quick-factory') params = { autoStart: 'FACTORY' };
      else if (hash === '/attendance/finish') params = { autoStart: 'FINISH' };
    }
    if (!isRouteAllowed(path, user?.role)) {
      showToast('You do not have access to that page.', 'warning');
      path = 'dashboard';
      params = null;
      replaceRoute('dashboard', null);
    }
    setCurrentPath(path);
    setNavParams(params);
  }, [user?.role, showToast]);

  // Deep link: listen for hash changes (back/forward, direct URL navigation, bookmarks).
  useEffect(() => {
    const handleDeepLinkHashChange = () => {
      if (!user) return;
      const route = getCurrentRoute();
      if (route) {
        applyRoute(route);
      } else {
        // Unknown/legacy hash (e.g. old shared links): fall back to the dashboard
        // instead of silently leaving the previous page mounted.
        const hash = window.location.hash;
        if (hash && hash !== '#' && hash !== '#/') {
          setCurrentPath('dashboard');
          setNavParams(null);
          replaceRoute('dashboard', null);
        }
      }
    };
    window.addEventListener('hashchange', handleDeepLinkHashChange);
    return () => window.removeEventListener('hashchange', handleDeepLinkHashChange);
  }, [user, applyRoute]);

  // On auth: read initial hash for deep linking (bookmark, shared link).
  useEffect(() => {
    if (user && !isLoading) {
      const route = getCurrentRoute();
      if (route) {
        applyRoute(route);
      } else if (!window.location.hash || window.location.hash === '#' || window.location.hash === '#/') {
        // No deep link in URL — sync URL to default state (dashboard)
        replaceRoute('dashboard', null);
      } else {
        // Unknown hash on first load — normalise to dashboard.
        replaceRoute('dashboard', null);
        setCurrentPath('dashboard');
      }
    }
  }, [user, isLoading, applyRoute]);

  const handleNavigate = useCallback((path: string, params?: any) => {
    if (!isRouteAllowed(path, user?.role)) {
      showToast('You do not have access to that page.', 'warning');
      setCurrentPath('dashboard');
      setNavParams(null);
      navigateToRoute('dashboard', null);
      return;
    }
    if (path === 'attendance-quick-office') {
      setCurrentPath('attendance');
      setNavParams({ autoStart: 'OFFICE' });
      navigateToRoute('attendance', { autoStart: 'OFFICE' });
    } else if (path === 'attendance-quick-factory') {
      setCurrentPath('attendance');
      setNavParams({ autoStart: 'FACTORY' });
      navigateToRoute('attendance', { autoStart: 'FACTORY' });
    } else if (path === 'attendance-finish') {
      setCurrentPath('attendance');
      setNavParams({ autoStart: 'FINISH' });
      navigateToRoute('attendance', { autoStart: 'FINISH' });
    } else {
      setCurrentPath(path);
      setNavParams(params || null);
      navigateToRoute(path, params || null);
    }
  }, [user?.role, showToast]);

  if (showPasswordReset && !user) {
    return <ResetPassword onFinished={() => setShowPasswordReset(false)} />;
  }

  if (isLoading) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-slate-50">
        <Loader2 className="animate-spin text-primary" size={48} />
      </div>
    );
  }

  // Unauthenticated: straight to login — this is an internal company tool.
  if (!user) {
    return <Login onLoginSuccess={login} />;
  }

  const renderContent = () => {
    switch (currentPath) {
      case 'dashboard': return <Dashboard user={user} onNavigate={handleNavigate} />;
      case 'profile': return <Settings user={user} onBack={() => handleNavigate('dashboard')} />;
      case 'employees': return <EmployeeDirectory user={user} selectedEmployeeId={navParams?.selectedEmployeeId} />;
      case 'attendance':
        return (
          <Attendance
            user={user}
            autoStart={navParams?.autoStart}
            onFinish={() => handleNavigate('dashboard')}
          />
        );
      case 'attendance-logs': return <AttendanceLogs user={user} viewMode="MY" filterEmployeeId={navParams?.filterEmployeeId} />;
      case 'attendance-audit': return <AttendanceLogs user={user} viewMode="AUDIT" />;
      case 'overtime': return <Overtime user={user} />;
      case 'leave': return <Leave user={user} autoOpen={navParams?.autoOpen} openLeaveId={navParams?.openLeaveId} />;
      case 'announcements': return <Announcements user={user} />;
      case 'notifications': return <Notifications onNavigate={handleNavigate} />;
      case 'admin-notifications': return <AdminNotifications user={user} />;
      case 'audit': return <AuditTrail />;
      case 'performance-review': return <PerformanceReview user={user} />;
      case 'settings': return <Settings user={user} />;
      case 'reports': return <Reports user={user} />;
      case 'organization': return <Organization initialTab={navParams?.tab} />;
      case 'system-health': return <SystemHealth user={user} />;
      case 'camera-lab':
        return (
          <DualCameraLab
            onBack={() => {
              // Return to the screen that opened the lab (usually Attendance)
              // instead of dumping the user on the dashboard.
              if (window.history.length > 1) {
                window.history.back();
              } else {
                handleNavigate('dashboard');
              }
            }}
          />
        );
      default: return <Dashboard user={user} onNavigate={handleNavigate} />;
    }
  };

  const page = (
    <ErrorBoundary key={currentPath} area={currentPath === 'dashboard' ? 'page' : currentPath.replace(/-/g, ' ')}>
      <Suspense fallback={suspenseFallback}>{renderContent()}</Suspense>
    </ErrorBoundary>
  );

  // Authenticated shell. NotificationProvider owns the live stream, unread
  // badge, preferences and toast queue for every role; it must sit inside
  // ToastProvider (it is) so the two toast systems share a layer model.
  const shell = currentPath === 'attendance'
    ? page
    : (
      <MainLayout currentPath={currentPath} onNavigate={handleNavigate}>
        {page}
      </MainLayout>
    );

  return (
    <NotificationProvider onNavigate={handleNavigate}>
      {shell}
    </NotificationProvider>
  );
};

const App: React.FC = () => {
  return (
    <AuthProvider>
      <ThemeProvider>
        <ToastProvider>
          <SearchProvider>
            <UpdateProvider>
              <ErrorBoundary area="app">
                <Suspense fallback={suspenseFallback}>
                  <AppContent />
                </Suspense>
              </ErrorBoundary>
              <SearchDialog />
              <PWAUpdateBanner />
              <ConfirmHost />
              <ConnectionBanner />
            </UpdateProvider>
          </SearchProvider>
        </ToastProvider>
      </ThemeProvider>
    </AuthProvider>
  );
};

export default App;
