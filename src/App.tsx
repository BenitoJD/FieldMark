
import React, { useState, useEffect, Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { SearchProvider } from './context/SearchContext';
import { ToastProvider } from './context/ToastContext';
import MainLayout from './layouts/MainLayout';
import SearchDialog from './components/search/SearchDialog';
import { PWAUpdateBanner } from './components/PWAUpdateBanner';
import { ErrorBoundary } from './components/ErrorBoundary';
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
const Leave = lazyWithReload(() => import('./pages/Leave'));
const Settings = lazyWithReload(() => import('./pages/Settings'));
const Reports = lazyWithReload(() => import('./pages/Reports'));
const Organization = lazyWithReload(() => import('./pages/Organization'));
const PerformanceReview = lazyWithReload(() => import('./pages/PerformanceReview'));
const Announcements = lazyWithReload(() => import('./pages/Announcements'));
const AdminNotifications = lazyWithReload(() => import('./pages/AdminNotifications'));

import { getCurrentRoute, navigateToRoute, replaceRoute } from './utils/deeplink';

const suspenseFallback = (
  <div className="h-screen w-full flex items-center justify-center bg-slate-50">
    <Loader2 className="animate-spin text-primary" size={48} />
  </div>
);

const AppContent: React.FC = () => {
  const { user, isLoading, login } = useAuth();
  const [currentPath, setCurrentPath] = useState('dashboard');
  const [navParams, setNavParams] = useState<any>(null);
  const [showPasswordReset, setShowPasswordReset] = useState(false);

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

  // Deep link: listen for hash changes (back/forward, direct URL navigation, bookmarks)
  useEffect(() => {
    const handleDeepLinkHashChange = () => {
      const route = getCurrentRoute();
      if (route && user) {
        // Map special attendance shortcut params that come from hash patterns
        // rather than from reverse-map params
        const hash = window.location.hash.replace(/^#/, '').replace(/\/+$/, '');
        let resolvedParams = route.params;
        if (route.path === 'attendance' && !resolvedParams) {
          // Hash pattern matched a shortcut — derive autoStart from the hash
          if (hash === '/attendance/quick-office') resolvedParams = { autoStart: 'OFFICE' };
          else if (hash === '/attendance/quick-factory') resolvedParams = { autoStart: 'FACTORY' };
          else if (hash === '/attendance/finish') resolvedParams = { autoStart: 'FINISH' };
        }
        setCurrentPath(route.path);
        setNavParams(resolvedParams);
      }
    };
    window.addEventListener('hashchange', handleDeepLinkHashChange);
    return () => window.removeEventListener('hashchange', handleDeepLinkHashChange);
  }, [user]);

  // On auth: read initial hash for deep linking (bookmark, shared link)
  useEffect(() => {
    if (user && !isLoading) {
      const route = getCurrentRoute();
      if (route) {
        // Resolve attendance shortcut params from hash
        const hash = window.location.hash.replace(/^#/, '').replace(/\/+$/, '');
        let resolvedParams = route.params;
        if (route.path === 'attendance' && !resolvedParams) {
          if (hash === '/attendance/quick-office') resolvedParams = { autoStart: 'OFFICE' };
          else if (hash === '/attendance/quick-factory') resolvedParams = { autoStart: 'FACTORY' };
          else if (hash === '/attendance/finish') resolvedParams = { autoStart: 'FINISH' };
        }
        setCurrentPath(route.path);
        setNavParams(resolvedParams);
      } else if (!window.location.hash || window.location.hash === '#' || window.location.hash === '#/') {
        // No deep link in URL — sync URL to default state (dashboard)
        replaceRoute('dashboard', null);
      }
    }
  }, [user, isLoading]);

  const handleNavigate = (path: string, params?: any) => {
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
  };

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
          <ErrorBoundary>
            <Attendance
              user={user}
              autoStart={navParams?.autoStart}
              onFinish={() => handleNavigate('dashboard')}
            />
          </ErrorBoundary>
        );
      case 'attendance-logs': return <AttendanceLogs user={user} viewMode="MY" filterEmployeeId={navParams?.filterEmployeeId} />;
      case 'attendance-audit': return <AttendanceLogs user={user} viewMode="AUDIT" />;
      case 'leave': return <Leave user={user} autoOpen={navParams?.autoOpen} openLeaveId={navParams?.openLeaveId} />;
      case 'announcements': return <Announcements user={user} />;
      case 'admin-notifications': return <AdminNotifications user={user} />;
      case 'performance-review': return <PerformanceReview user={user} />;
      case 'settings': return <Settings user={user} />;
      case 'reports': return <Reports user={user} />;
      case 'organization': return <Organization initialTab={navParams?.tab} />;
      default: return <Dashboard user={user} onNavigate={handleNavigate} />;
    }
  };

  if (currentPath === 'attendance') {
    return <Suspense fallback={suspenseFallback}>{renderContent()}</Suspense>;
  }

  return (
    <MainLayout currentPath={currentPath} onNavigate={handleNavigate}>
      <Suspense fallback={suspenseFallback}>{renderContent()}</Suspense>
    </MainLayout>
  );
};

const App: React.FC = () => {
  return (
    <AuthProvider>
      <ThemeProvider>
        <ToastProvider>
          <SearchProvider>
            <Suspense fallback={suspenseFallback}>
              <AppContent />
            </Suspense>
            <SearchDialog />
            <PWAUpdateBanner />
          </SearchProvider>
        </ToastProvider>
      </ThemeProvider>
    </AuthProvider>
  );
};

export default App;
