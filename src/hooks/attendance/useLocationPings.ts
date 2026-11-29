import { useEffect, useRef } from 'react';
import { api } from '../../services/api';

const PING_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes, duty-period only

/**
 * Duty-period location pings: while the caller has an open attendance
 * session, capture GPS every 15 minutes and post it to the server.
 * No session -> no pings. Nothing runs outside check-in..check-out.
 */
export function useLocationPings(activeSessionId: string | null | undefined, enabled = true) {
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!enabled || !activeSessionId) {
      if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
      return;
    }
    const ping = () => {
      if (!navigator.geolocation) return;
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          api.post('/api/pings', {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
          }).catch(() => { /* offline — next tick retries */ });
        },
        () => { /* location unavailable — skip this tick */ },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
      );
    };
    ping();
    timerRef.current = setInterval(ping, PING_INTERVAL_MS);
    return () => { if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; } };
  }, [enabled, activeSessionId]);
}
