import React, { useCallback, useEffect, useState } from 'react';
import { MapPin, Settings, ShieldAlert } from 'lucide-react';
import { isDutyPingsNative } from '../../services/locationPings/native';
import type { DutyPingsStatus } from '../../services/locationPings/native';
import {
  getDutyTrackingStatus,
  openDutyTrackingAppSettings,
  requestBackgroundLocationPermission,
  startDutyTracking,
} from '../../services/locationPings/tracking';

interface Props {
  active: boolean;
}

/**
 * Android-only notice: WorkManager can log every 15 minutes with the app
 * closed, but only if the OS has granted background location ("Allow all the
 * time"). This keeps that requirement visible instead of silently producing a
 * patchy trail.
 */
export const DutyTrackingNotice: React.FC<Props> = ({ active }) => {
  const [status, setStatus] = useState<DutyPingsStatus | null>(null);
  const [settled, setSettled] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const current = await getDutyTrackingStatus();
    setStatus(current);
  }, []);

  useEffect(() => {
    if (!active) {
      setSettled(false);
      return;
    }
    void refresh();
    setSettled(false);
    // Give the session lookup + WorkManager enqueue a moment before warning
    // that the worker is not running; otherwise every check-in flashes a
    // false alarm.
    const settleTimer = setTimeout(() => setSettled(true), 8000);
    const timer = setInterval(() => void refresh(), 10_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(settleTimer);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active, refresh]);

  if (!active || !isDutyPingsNative() || !status) return null;

  const backgroundGranted = status.backgroundLocation === 'granted';
  const notRunning = settled && !status.running;
  const stale =
    settled &&
    status.running &&
    status.lastPingAt > 0 &&
    Date.now() - status.lastPingAt > 30 * 60 * 1000;

  if (backgroundGranted && !notRunning && !stale) {
    // A quiet, always-visible confirmation that the trail is actually alive.
    return (
      <div className="mb-4 flex flex-wrap items-center gap-2 text-[9px] font-semibold uppercase tracking-widest text-emerald-700">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" aria-hidden="true" />
        Duty GPS active
        <span className="text-emerald-500/60">·</span>
        Last ping {status.lastPingText || '—'}
        <span className="text-emerald-500/60">·</span>
        Every 15 min
        {status.pending > 0 && (
          <>
            <span className="text-emerald-500/60">·</span>
            {status.pending} queued
          </>
        )}
      </div>
    );
  }

  const handleEnable = async () => {
    setBusy(true);
    try {
      await requestBackgroundLocationPermission();
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleRetry = async () => {
    setBusy(true);
    try {
      await startDutyTracking();
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="status"
      className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 shadow-sm"
    >
      <div className="flex items-start gap-3">
        <div className="mt-0.5 w-9 h-9 rounded-xl bg-white flex items-center justify-center text-amber-600 shrink-0 shadow-sm">
          {backgroundGranted ? <ShieldAlert size={18} /> : <MapPin size={18} />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold text-amber-900">
            {stale
              ? 'Duty GPS has not logged recently'
              : notRunning
                ? 'Duty GPS is not running for this session'
                : 'Duty GPS needs location “All the time”'}
          </p>
          <p className="mt-1 text-[10px] font-medium leading-relaxed text-amber-800">
            {stale
              ? 'No ping has arrived in over 30 minutes. Check battery optimization and background location, then tap Retry.'
              : notRunning
                ? 'The 15-minute trail will resume when the app can start the background worker. Tap Retry while online.'
                : 'Android will pause the 15-minute trail when the app is closed unless you allow background location. This is required for a complete duty trail.'}
          </p>
          {status.lastError && (
            <p className="mt-1 text-[9px] font-semibold text-amber-700">{status.lastError}</p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            {!backgroundGranted && (
              <button
                type="button"
                onClick={() => void handleEnable()}
                disabled={busy}
                className="min-h-[36px] px-3 rounded-xl bg-amber-700 text-white text-[9px] font-semibold uppercase tracking-widest disabled:opacity-50"
              >
                Allow all the time
              </button>
            )}
            {notRunning && (
              <button
                type="button"
                onClick={() => void handleRetry()}
                disabled={busy}
                className="min-h-[36px] px-3 rounded-xl bg-white border border-amber-300 text-amber-900 text-[9px] font-semibold uppercase tracking-widest disabled:opacity-50"
              >
                Retry
              </button>
            )}
            <button
              type="button"
              onClick={() => void openDutyTrackingAppSettings()}
              className="min-h-[36px] px-3 rounded-xl bg-white border border-amber-300 text-amber-900 text-[9px] font-semibold uppercase tracking-widest inline-flex items-center gap-1.5"
            >
              <Settings size={11} /> Open settings
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
