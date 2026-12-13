/**
 * Session Manager — login/auth lifecycle owner.
 *
 * Originally a FROZEN upstream module; consciously unfrozen for the
 * Supabase→REST migration. The public contract is preserved exactly:
 * initialize / setCurrentUser / scheduleRefresh / onVisible / forceLogout /
 * getSnapshot / subscribe, and the same session semantics:
 *
 *   - A transient network error (offline, timeout, 5xx) MUST NOT log the user
 *     out. Only a hard 401/403 from the server does.
 *   - refresh() is retried up to 3 times with exponential backoff.
 *   - forceLogout() is the single exit path that clears stored tokens.
 */

import { api, apiFetch, clearTokens, getTokens, ApiError, buildUserFromProfile } from '../api';
import { setOrgTimeZone } from '../../utils/date';
import { User } from '../../types';
import {
  LogoutReason,
  RefreshResult,
  RefreshStatus,
  SessionListener,
  SessionSnapshot,
} from './sessionManager.types';

// --- Configuration ---------------------------------------------------------

const REFRESH_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes
const VISIBILITY_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
const RETRY_DELAYS_MS = [500, 1500, 3000]; // 3 retries with backoff
// Server-side token revocation must never make sign-out slow or fail: bound
// the round-trip (offline / hung network) and always clear local tokens after.
const LOGOUT_TIMEOUT_MS = 2500;

// --- Internal state --------------------------------------------------------

let currentUser: User | null = null;
let status: RefreshStatus = { kind: 'idle' };
let lastSuccessfulRefresh = 0;
let periodicTimer: ReturnType<typeof setInterval> | null = null;
const listeners: Set<SessionListener> = new Set();

// --- Helpers ---------------------------------------------------------------

function setStatus(next: RefreshStatus) {
  status = next;
  emit();
}

function setUser(next: User | null) {
  currentUser = next;
  emit();
}

function emit() {
  const snapshot: SessionSnapshot = { user: currentUser, status };
  listeners.forEach((l) => {
    try { l(snapshot); } catch { /* listener errors must not kill the loop */ }
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Classify an auth-refresh error.
 * - Hard auth failure (401/403) → force logout.
 * - Everything else (network, timeout, 5xx, offline) → transient, keep session.
 */
function isHardAuthFailure(err: any): boolean {
  if (!err) return false;
  if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return true;
  const status = err.status ?? err.response?.status;
  if (status === 401 || status === 403) return true;
  const msg = String(err.message || '').toLowerCase();
  if (msg.includes('invalid refresh token') || msg.includes('token has expired')) return true;
  if (msg.includes('session cannot be refreshed')) return true;
  // Network failures / aborts / offline → transient
  return false;
}

/**
 * Fetch the profile and rebuild the app User. Also stores the organization
 * timezone: date helpers (todayYMD / org wall-clock conversions) depend on it,
 * and a user who deep-links straight to the attendance screen would otherwise
 * silently fall back to the device timezone.
 */
async function loadMe(): Promise<User | null> {
  const data = await apiFetch<{ user: any; organization?: any }>('/api/auth/me');
  setOrgTimeZone(data.organization?.timezone ?? data.user?.timezone);
  return buildUserFromProfile(data.user);
}

/**
 * Best-effort server-side revocation. Sends the refresh token (not just the
 * short-lived access token) so POST /api/auth/logout can revoke the whole
 * session; the refresh token is useless to the app anyway once local tokens
 * are cleared. Bounded by LOGOUT_TIMEOUT_MS and never throws — an offline
 * device, a hung network or an older server must not block local sign-out.
 */
async function revokeServerSession(): Promise<void> {
  const tokens = getTokens();
  if (!tokens) return;
  try {
    await Promise.race([
      apiFetch('/api/auth/logout', {
        method: 'POST',
        body: { refreshToken: tokens.refreshToken },
        noAuthRetry: true,
      }).catch(() => { /* 401/404 on pre-revocation servers, offline — best effort */ }),
      sleep(LOGOUT_TIMEOUT_MS),
    ]);
  } catch {
    /* revocation is best-effort — local sign-out proceeds regardless */
  }
}

/**
 * Shared logout implementation used both internally (on TOKEN_INVALID) and by
 * the public `forceLogout` API.
 */
async function performForceLogout(reason: LogoutReason): Promise<void> {
  try {
    await revokeServerSession();
  } finally {
    clearTokens();
    setUser(null);
    setStatus({ kind: 'forcedLogout', reason, at: Date.now() });
    // Privacy: purge cached API responses / user files so a shared device does
    // not keep PII after sign-out. App-shell and static assets stay cached.
    void clearPrivateCaches();
  }
}

/**
 * Purge cached authenticated API responses / private files. Exported because
 * every "tokens are gone" path must call it: the SW cache is keyed by URL only
 * (no Authorization), so a leftover response could otherwise be served to the
 * NEXT account on the same tab for up to five minutes.
 */
export async function clearPrivateCaches(): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith('api-rest') || key.startsWith('files-'))
        .map((key) => caches.delete(key)),
    );
  } catch {
    /* Cache Storage unavailable — non-fatal */
  }
}

// --- Core refresh with retry ----------------------------------------------

async function attemptRefresh(): Promise<RefreshResult> {
  const tokens = getTokens();
  if (!tokens) return { ok: false };

  let lastErr: any = null;

  for (let attempt = 0; attempt < RETRY_DELAYS_MS.length + 1; attempt++) {
    try {
      await apiFetch('/api/auth/refresh', {
        method: 'POST',
        body: { refreshToken: tokens.refreshToken },
        noAuthRetry: true,
      });
      lastSuccessfulRefresh = Date.now();
      setStatus({ kind: 'ok', at: lastSuccessfulRefresh });
      const user = await loadMe();
      if (user) setUser(user);
      return { ok: true };
    } catch (err) {
      lastErr = err;

      // Hard auth failure → stop retrying, force logout
      if (isHardAuthFailure(err)) {
        await performForceLogout('TOKEN_INVALID');
        return { ok: false, forcedLogout: true };
      }

      // Transient — backoff and retry if we have retries left
      if (attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
    }
  }

  // All retries exhausted — still transient. Keep session, surface status.
  setStatus({
    kind: 'transient',
    at: Date.now(),
    attempts: RETRY_DELAYS_MS.length + 1,
    message: String(lastErr?.message || 'Network error'),
  });
  return { ok: false, transient: true };
}

// --- Public API ------------------------------------------------------------

export const sessionManager = {
  /**
   * Bootstrap the session on app start. Called once by AuthContext.
   * - If there are stored tokens, refresh them (with retries).
   * - On hard failure → force logout, return { user: null }.
   * - On transient failure → keep the existing user as the "best known" state.
   */
  async initialize(): Promise<{ user: User | null; transient?: boolean }> {
    const tokens = getTokens();
    if (!tokens) {
      setUser(null);
      return { user: null };
    }

    setStatus({ kind: 'refreshing' });
    const result = await attemptRefresh();

    if (result.forcedLogout) {
      return { user: null };
    }

    // Either ok OR transient — in both cases keep the session as the
    // starting point. On transient, a retry is scheduled by schedulers.
    if (!currentUser) {
      try {
        const user = await loadMe();
        setUser(user);
        return { user };
      } catch (err: any) {
        // A 401/403 here is a real end of session; anything else (offline,
        // 5xx) is transient and must NOT drop a fully valid session to the
        // Login screen — an employee in a factory basement still needs to punch.
        const status = typeof err?.status === 'number' ? err.status : null;
        if (status === 401 || status === 403) {
          await performForceLogout('TOKEN_INVALID');
          return { user: null };
        }
        return { user: null, transient: true };
      }
    }
    return { user: currentUser };
  },

  /**
   * Register the current user after a successful login. AuthContext calls
   * this from its `login()` wrapper — auth.service has already stored the
   * tokens via /api/auth/login.
   */
  setCurrentUser(user: User | null) {
    setUser(user);
    if (user) {
      lastSuccessfulRefresh = Date.now();
      setStatus({ kind: 'ok', at: lastSuccessfulRefresh });
    }
  },

  /**
   * Start periodic background refresh (every 30 minutes).
   * Returns a stop function; call on unmount.
   */
  scheduleRefresh(): () => void {
    if (periodicTimer) clearInterval(periodicTimer);
    periodicTimer = setInterval(() => {
      // Fire-and-forget; attemptRefresh manages its own status/retries.
      void attemptRefresh();
    }, REFRESH_INTERVAL_MS);
    return () => {
      if (periodicTimer) clearInterval(periodicTimer);
      periodicTimer = null;
    };
  },

  /**
   * Called from a visibilitychange listener when the tab becomes visible.
   * Throttled by VISIBILITY_COOLDOWN_MS so we don't thrash refreshes.
   */
  async onVisible(): Promise<void> {
    if (!currentUser) return;
    if (Date.now() - lastSuccessfulRefresh <= VISIBILITY_COOLDOWN_MS) return;
    await attemptRefresh();
  },

  /**
   * The ONLY sanctioned exit that clears stored tokens from inside the app
   * (other than auth.service.ts#logout, which delegates here).
   */
  async forceLogout(reason: LogoutReason): Promise<void> {
    await performForceLogout(reason);
  },

  /** Purge cached authenticated responses (see clearPrivateCaches). */
  clearPrivateCaches,

  /** Read-only snapshot. */
  getSnapshot(): SessionSnapshot {
    return { user: currentUser, status };
  },

  /** Subscribe to session state changes. Returns unsubscribe fn. */
  subscribe(listener: SessionListener): () => void {
    listeners.add(listener);
    // Immediately emit current state so the subscriber syncs up.
    try { listener({ user: currentUser, status }); } catch { /* ignore */ }
    return () => { listeners.delete(listener); };
  },
};

// Keep the api import used (tree-shaking guard for the type-only usage above)
void api;
