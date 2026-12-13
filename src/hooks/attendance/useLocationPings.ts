import { useEffect, useRef } from 'react';
import { api } from '../../services/api';
import { isDutyPingsNative } from '../../services/locationPings/native';
import {
  refreshDutyTracking,
  startDutyTracking,
  stopDutyTracking,
} from '../../services/locationPings/tracking';

const PING_INTERVAL_MS = 15 * 60 * 1000;
const HEARTBEAT_MS = 60 * 1000;
const TRANSIENT_RETRY_MS = 2 * 60 * 1000;
const PENDING_KEY = 'gw_pending_pings';
const LAST_PING_KEY = 'gw_last_ping_at';
const LAST_SESSION_KEY = 'gw_last_ping_session';
const LAST_ERROR_KEY = 'gw_last_web_ping_error';
const MAX_PENDING = 500;
const MAX_BATCH = 200;

export const WEB_PING_UPDATE_EVENT = 'gw-web-ping-update';
export const WEB_PING_RETRY_EVENT = 'gw-web-ping-retry';

interface PendingPing {
  latitude: number;
  longitude: number;
  accuracy?: number;
  capturedAt: string;
}

export interface WebDutyPingState {
  lastPingAt: number;
  lastPingText: string | null;
  pending: number;
  lastError: string | null;
}

type SendOutcome = 'ok' | 'drop' | 'retry';

const emitWebPingUpdate = (): void => {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(WEB_PING_UPDATE_EVENT));
    }
  } catch {
    /* no window (SSR/tests) */
  }
};

const readPending = (): PendingPing[] => {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(PENDING_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p: any) =>
        p &&
        typeof p.latitude === 'number' &&
        typeof p.longitude === 'number' &&
        typeof p.capturedAt === 'string',
    );
  } catch {
    return [];
  }
};

const writePending = (pings: PendingPing[]): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    if (pings.length === 0) localStorage.removeItem(PENDING_KEY);
    else localStorage.setItem(PENDING_KEY, JSON.stringify(pings.slice(-MAX_PENDING)));
  } catch {
    /* quota / private mode */
  }
};

const readLastPing = (): number => {
  try {
    if (typeof localStorage === 'undefined') return 0;
    return Number(localStorage.getItem(LAST_PING_KEY)) || 0;
  } catch {
    return 0;
  }
};

const writeLastPing = (at: number): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    if (at <= 0) localStorage.removeItem(LAST_PING_KEY);
    else localStorage.setItem(LAST_PING_KEY, String(at));
  } catch {
    /* ignore */
  }
};

const readLastError = (): string | null => {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_ERROR_KEY);
    return raw && raw.trim() ? raw : null;
  } catch {
    return null;
  }
};

const writeLastError = (message: string | null): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!message) localStorage.removeItem(LAST_ERROR_KEY);
    else localStorage.setItem(LAST_ERROR_KEY, message);
  } catch {
    /* ignore */
  }
};

const formatTimeHM = (epochMs: number): string | null => {
  if (!epochMs || epochMs <= 0) return null;
  try {
    return new Date(epochMs).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return null;
  }
};

export const getWebDutyPingState = (): WebDutyPingState => {
  const lastPingAt = readLastPing();
  return {
    lastPingAt,
    lastPingText: formatTimeHM(lastPingAt),
    pending: readPending().length,
    lastError: readLastError(),
  };
};

const sendPings = async (pings: PendingPing[]): Promise<SendOutcome> => {
  try {
    await api.post('/api/pings', { pings });
    return 'ok';
  } catch (err: any) {
    const status = typeof err?.status === 'number' ? err.status : null;
    // A deterministic 4xx (for example 400 "No open duty session") will never
    // succeed on retry; drop the stale batch so it cannot jam the queue.
    if (status !== null && status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 408 && status !== 429) {
      return 'drop';
    }
    return 'retry';
  }
};

let flushInFlight: Promise<void> | null = null;

const flushWebPings = async (): Promise<void> => {
  if (flushInFlight) return flushInFlight;
  flushInFlight = (async () => {
    for (let i = 0; i < 10; i++) {
      const pending = readPending();
      if (pending.length === 0) break;
      const batch = pending.slice(0, MAX_BATCH);
      const outcome = await sendPings(batch);
      if (outcome === 'ok' || outcome === 'drop') {
        writePending(pending.slice(batch.length));
        emitWebPingUpdate();
      } else {
        break;
      }
    }
  })().finally(() => {
    flushInFlight = null;
  });
  return flushInFlight;
};

const storePing = (ping: PendingPing): void => {
  const pending = readPending();
  pending.push(ping);
  writePending(pending);
  emitWebPingUpdate();
};

const getPosition = (options: PositionOptions): Promise<GeolocationPosition> =>
  new Promise<GeolocationPosition>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });

/**
 * High-accuracy GPS first, then network/Wi-Fi fallback on timeout or
 * position-unavailable (code 2/3). Matches useGeoLocation so indoor browser
 * sessions still capture 15-minute fixes instead of silently dropping every
 * tick after the initial check-in cache expires.
 */
const getCurrentPositionWithFallback = async (): Promise<GeolocationPosition> => {
  try {
    return await getPosition({
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 60000,
    });
  } catch (err: any) {
    if (err?.code === 2 || err?.code === 3) {
      return await getPosition({
        enableHighAccuracy: false,
        timeout: 20000,
        maximumAge: 120000,
      });
    }
    throw err;
  }
};

const describeGeoError = (err: any): string => {
  if (err?.code === 1) return 'Location permission is blocked in this browser';
  if (err?.code === 3) return 'GPS timed out indoors — will retry shortly';
  return 'Location is temporarily unavailable — will retry shortly';
};

const pluginMissing = (reason?: string): boolean =>
  !!reason && /not implemented|not available|not found|unknown plugin|unavailable/i.test(reason);

/**
 * Duty-period location pings.
 *
 * Native Android: hands control to the WorkManager worker, which keeps logging
 * every 15 minutes after the WebView is closed and queues fixes offline.
 * Browser/PWA: keeps a foreground heartbeat with high-accuracy -> network
 * fallback, visibility/focus/pageshow catch-up, and a localStorage retry queue.
 * No browser can log when the tab is closed; the Android app is the durable path.
 *
 * activeSessionId semantics: undefined = not resolved yet (no action),
 * null = no open session (stop), a string starts tracking.
 */
export function useLocationPings(activeSessionId: string | null | undefined, enabled = true) {
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };

    if (!enabled || activeSessionId === undefined) {
      clearTimer();
      return;
    }

    if (!activeSessionId) {
      clearTimer();
      void stopDutyTracking();
      return;
    }

    let cancelled = false;
    let nativeStarted = false;
    let nativePluginUnavailable = false;
    let pingInFlight = false;
    let nextAllowedRetryAt = 0;
    let webLoopRunning = false;

    const ping = async (force = false) => {
      if (cancelled || pingInFlight || typeof navigator === 'undefined' || !navigator.geolocation) return;
      const now = Date.now();
      if (!force) {
        if (now - readLastPing() < PING_INTERVAL_MS) return;
        if (now < nextAllowedRetryAt) return;
      }
      pingInFlight = true;
      try {
        const pos = await getCurrentPositionWithFallback();
        if (cancelled) return;
        const pingData: PendingPing = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          capturedAt: new Date().toISOString(),
        };
        writeLastPing(Date.now());
        writeLastError(null);
        nextAllowedRetryAt = 0;
        emitWebPingUpdate();
        const outcome = await sendPings([pingData]);
        if (outcome === 'retry') {
          storePing(pingData);
        } else if (outcome === 'ok') {
          await flushWebPings();
        }
      } catch (err: any) {
        if (cancelled) return;
        writeLastError(describeGeoError(err));
        nextAllowedRetryAt = Date.now() + (err?.code === 1 ? PING_INTERVAL_MS : TRANSIENT_RETRY_MS);
        emitWebPingUpdate();
      } finally {
        pingInFlight = false;
      }
    };

    const startWebLoop = () => {
      clearTimer();
      webLoopRunning = true;
      if (typeof localStorage !== 'undefined') {
        const session = localStorage.getItem(LAST_SESSION_KEY);
        if (session !== activeSessionId) {
          localStorage.setItem(LAST_SESSION_KEY, activeSessionId);
          writeLastPing(0);
          writeLastError(null);
          // Web uploads require the currently open session, so any leftover
          // pings from an earlier day can never be accepted.
          writePending([]);
          emitWebPingUpdate();
        }
      }

      void flushWebPings();
      void ping();
      // Check every 60 s instead of a single 15-minute setInterval so mobile
      // browser timer throttling recovers promptly once 15 min has elapsed.
      timerRef.current = setInterval(() => {
        void flushWebPings();
        void ping();
      }, HEARTBEAT_MS);
    };

    const ensureNativeOrRefresh = async () => {
      if (cancelled) return;
      if (nativeStarted) {
        const res = await refreshDutyTracking(activeSessionId);
        if (!cancelled && !res.started && res.reason === 'no-session') {
          nativeStarted = false;
        }
        return;
      }
      const result = await startDutyTracking({ attendanceId: activeSessionId });
      if (cancelled) return;
      if (result.started) {
        nativeStarted = true;
        return;
      }
      if (pluginMissing(result.reason)) {
        nativePluginUnavailable = true;
        startWebLoop();
      }
    };

    const start = async () => {
      if (isDutyPingsNative()) {
        await ensureNativeOrRefresh();
        return;
      }
      startWebLoop();
    };

    void start();

    const onResume = () => {
      if (isDutyPingsNative() && !nativePluginUnavailable) {
        void ensureNativeOrRefresh();
      } else {
        void flushWebPings();
        if (webLoopRunning) void ping();
        else startWebLoop();
      }
    };

    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
      onResume();
    };

    const onManualRetry = () => {
      if (isDutyPingsNative() && !nativePluginUnavailable) {
        void ensureNativeOrRefresh();
      } else {
        nextAllowedRetryAt = 0;
        void flushWebPings();
        void ping(true);
      }
    };

    window.addEventListener('online', onResume);
    window.addEventListener('focus', onResume);
    window.addEventListener('pageshow', onResume);
    window.addEventListener(WEB_PING_RETRY_EVENT, onManualRetry);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      clearTimer();
      window.removeEventListener('online', onResume);
      window.removeEventListener('focus', onResume);
      window.removeEventListener('pageshow', onResume);
      window.removeEventListener(WEB_PING_RETRY_EVENT, onManualRetry);
      document.removeEventListener('visibilitychange', onVisible);
      // Never stop the native worker here: this cleanup runs whenever the user
      // opens the Attendance page (outside MainLayout). A null activeSessionId
      // or an explicit check-out is what stops it.
    };
  }, [enabled, activeSessionId]);
}
