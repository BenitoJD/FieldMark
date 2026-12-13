
import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { User } from '../types';
import { hrService } from '../services/hrService';
import { AUTH_EXPIRED_EVENT } from '../services/api';
import { sessionManager } from '../services/session/sessionManager';
import { RefreshStatus } from '../services/session/sessionManager.types';

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  refreshStatus: RefreshStatus;
  login: (user: User) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * AuthContext is a thin UI layer. All session/auth lifecycle decisions
 * live in `src/services/session/sessionManager.ts`. Do not reintroduce
 * signOut() here — route through sessionManager.
 */
export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [refreshStatus, setRefreshStatus] = useState<RefreshStatus>({ kind: 'idle' });
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let mounted = true;

    const unsubscribe = sessionManager.subscribe((snapshot) => {
      if (!mounted) return;
      setUser(snapshot.user);
      setRefreshStatus(snapshot.status);
    });

    // Tokens exist but the server cannot be reached (offline / 5xx): keep the
    // app in its restoring state and retry instead of showing Login, which
    // would require network anyway and hide the offline check-in queue.
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const initAuth = async (): Promise<void> => {
      setIsLoading(true);
      const { user: initialUser, transient } = await sessionManager.initialize();
      if (!mounted) return;
      if (initialUser) hrService.prefetchMetadata();
      if (transient) {
        retryTimer = setTimeout(() => void initAuth(), 4000);
        return;
      }
      setIsLoading(false);
    };

    void initAuth();
    const onOnline = () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      void initAuth();
    };
    window.addEventListener('online', onOnline);

    // Subscribe to external auth changes (e.g. from hrService profile updates)
    const unsubscribeHr = hrService.subscribe(() => {
      // hrService.notify() fires after a profile save — re-read the auth model
      // via sessionManager so we stay the single source of truth.
      const snap = sessionManager.getSnapshot();
      if (snap.user) {
        // Force a refresh so the user object reflects updated fields.
        sessionManager.setCurrentUser(snap.user);
      }
    });

    return () => {
      mounted = false;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener('online', onOnline);
      unsubscribe();
      unsubscribeHr();
    };
  }, []);

  // A failed refresh (revoked/expired refresh token, deactivated account) is a
  // hard end of session. The api client cannot import sessionManager (it would
  // be circular), so it emits AUTH_EXPIRED_EVENT and we close the session here.
  // Without this, an open tab kept the authenticated shell mounted while every
  // request failed with 401 until the user manually reloaded.
  useEffect(() => {
    const onExpired = () => { void sessionManager.forceLogout('TOKEN_INVALID'); };
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
  }, []);

  // Periodic token refresh (every 30 minutes) — delegated to sessionManager.
  useEffect(() => {
    if (!user) return;
    const stop = sessionManager.scheduleRefresh();
    return stop;
  }, [user]);

  // Refresh when the app returns to foreground — delegated to sessionManager.
  useEffect(() => {
    if (!user) return;
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void sessionManager.onVisible();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [user]);

  const login = (userData: User) => {
    sessionManager.setCurrentUser(userData);
    // prefetchMetadata is called by initAuth on refresh paths; for a fresh
    // login we prefetch here since initAuth already finished.
    hrService.prefetchMetadata();
  };

  const logout = async () => {
    await hrService.logout();
    // hrService.logout → auth.service.logout → sessionManager.forceLogout
  };

  return (
    <AuthContext.Provider value={{ user, isLoading, refreshStatus, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
