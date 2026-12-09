import { useEffect, useRef } from 'react';
import { api } from '../../services/api';
import { isDutyPingsNative } from '../../services/locationPings/native';
import {
  refreshDutyTracking,
  startDutyTracking,
  stopDutyTracking,
} from '../../services/locationPings/tracking';

const PING_INTERVAL_MS = 15 * 60 * 1000;
const PENDING_KEY = 'gw_pending_pings';
const LAST_PING_KEY = 'gw_last_ping_at';
const LAST_SESSION_KEY = 'gw_last_ping_session';
const MAX_PENDING = 500;
const MAX_BATCH = 200;

interface PendingPing {
  latitude: number;
  longitude: number;
  accuracy?: number;
  capturedAt: string;
}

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

const sendPings = async (pings: PendingPing[]): Promise<boolean> => {
  try {
    await api.post('/api/pings', { pings });
    return true;
  } catch {
    return false;
  }
};

const flushWebPings = async (): Promise<void> => {
  const pending = readPending();
  if (pending.length === 0) return;
  const batch = pending.slice(0, MAX_BATCH);
  if (await sendPings(batch)) {
    writePending(pending.slice(batch.length));
  }
};

const readLastPing = (): number => {
  try {
    return Number(localStorage.getItem(LAST_PING_KEY)) || 0;
  } catch {
    return 0;
  }
};

const writeLastPing = (at: number): void => {
  try {
    localStorage.setItem(LAST_PING_KEY, String(at));
  } catch {
    /* ignore */
  }
};

const storePing = (ping: PendingPing): void => {
  const pending = readPending();
  pending.push(ping);
  writePending(pending);
};

const pluginMissing = (reason?: string): boolean =>
  !!reason && /not implemented|not available|not found|unknown plugin|unavailable/i.test(reason);

/**
 * Duty-period location pings.
 *
 * Native Android: hands control to the WorkManager worker, which keeps logging
 * every 15 minutes after the WebView is closed and queues fixes offline.
 * Browser/PWA: keeps the 15-minute foreground loop with a localStorage retry
 * queue. No browser can log when the tab is closed; the Android app is the
 * durable path.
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

    const startWebLoop = () => {
      clearTimer();
      if (typeof localStorage !== 'undefined') {
        const session = localStorage.getItem(LAST_SESSION_KEY);
        if (session !== activeSessionId) {
          localStorage.setItem(LAST_SESSION_KEY, activeSessionId);
          writeLastPing(0);
        }
      }

      const ping = () => {
        if (cancelled || typeof navigator === 'undefined' || !navigator.geolocation) return;
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            if (cancelled) return;
            const pingData: PendingPing = {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy,
              capturedAt: new Date().toISOString(),
            };
            writeLastPing(Date.now());
            void (async () => {
              if (!(await sendPings([pingData]))) {
                storePing(pingData);
              } else {
                await flushWebPings();
              }
            })();
          },
          () => {
            /* location unavailable — the next tick retries */
          },
          { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
        );
      };

      void flushWebPings();
      const last = readLastPing();
      if (Date.now() - last >= PING_INTERVAL_MS) ping();
      timerRef.current = setInterval(ping, PING_INTERVAL_MS);
    };

    const start = async () => {
      if (isDutyPingsNative()) {
        const result = await startDutyTracking({ attendanceId: activeSessionId });
        if (cancelled) return;
        if (result.started) {
          nativeStarted = true;
          return;
        }
        if (pluginMissing(result.reason)) {
          startWebLoop();
        }
        return;
      }
      startWebLoop();
    };

    void start();

    const onOnline = () => {
      if (isDutyPingsNative() && nativeStarted) {
        void refreshDutyTracking(activeSessionId);
      } else {
        void flushWebPings();
        if (Date.now() - readLastPing() >= PING_INTERVAL_MS) {
          startWebLoop();
        }
      }
    };

    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
      if (isDutyPingsNative() && nativeStarted) {
        void refreshDutyTracking(activeSessionId);
      } else {
        void flushWebPings();
      }
    };

    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      clearTimer();
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      // Never stop the native worker here: this cleanup runs whenever the user
      // opens the Attendance page (outside MainLayout). A null activeSessionId
      // or an explicit check-out is what stops it.
    };
  }, [enabled, activeSessionId]);
}
