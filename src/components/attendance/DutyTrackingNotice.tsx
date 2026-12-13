import React, { useCallback, useEffect, useState } from 'react';
import { MapPin, RefreshCw, Settings, ShieldAlert, Smartphone } from 'lucide-react';
import { isDutyPingsNative } from '../../services/locationPings/native';
import type { DutyPingsStatus } from '../../services/locationPings/native';
import {
  getDutyTrackingStatus,
  openDutyTrackingAppSettings,
  requestBackgroundLocationPermission,
  runDutyTrackingNow,
  startDutyTracking,
} from '../../services/locationPings/tracking';
import {
  getWebDutyPingState,
  WEB_PING_RETRY_EVENT,
  WEB_PING_UPDATE_EVENT,
  type WebDutyPingState,
} from '../../hooks/attendance/useLocationPings';

interface Props {
  active: boolean;
}

const isMobileBrowser = (): boolean =>
  typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

/**
 * Duty GPS status banner.
 *
 * - Native Android: WorkManager logs every 15 minutes with the app closed, but
 *   only when background location ("Allow all the time") is granted and the
 *   worker is healthy. Surfaces permission gaps, stale trails and real worker
 *   errors with a working Retry action.
 * - Mobile web browser: browsers cannot geolocate a closed tab, so warn on-duty
 *   field staff clearly instead of silently producing a 1-point trail.
 */
export const DutyTrackingNotice: React.FC<Props> = ({ active }) => {
  const native = isDutyPingsNative();
  const [status, setStatus] = useState<DutyPingsStatus | null>(null);
  const [webState, setWebState] = useState<WebDutyPingState>(() => getWebDutyPingState());
  const [settled, setSettled] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (isDutyPingsNative()) {
      const current = await getDutyTrackingStatus();
      setStatus(current);
    } else {
      setWebState(getWebDutyPingState());
    }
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
    const onWebUpdate = () => setWebState(getWebDutyPingState());
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(WEB_PING_UPDATE_EVENT, onWebUpdate);
    return () => {
      clearTimeout(settleTimer);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(WEB_PING_UPDATE_EVENT, onWebUpdate);
    };
  }, [active, refresh]);

  if (!active) return null;

  // Mobile web browser (Chrome / Samsung Browser): browsers suspend timers and
  // cannot read GPS when the tab is closed, which is the #1 cause of 1-point trails.
  if (!native) {
    if (!isMobileBrowser()) return null;
    const handleWebRetry = () => {
      window.dispatchEvent(new CustomEvent(WEB_PING_RETRY_EVENT));
      setTimeout(() => setWebState(getWebDutyPingState()), 500);
    };
    return (
      <div
        role="status"
        className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 shadow-sm"
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 w-9 h-9 rounded-xl bg-white flex items-center justify-center text-amber-600 shrink-0 shadow-sm">
            <Smartphone size={18} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold text-amber-900">
              {webState.lastError
                ? 'Browser GPS could not log location'
                : 'Browser GPS pauses when this tab is closed'}
            </p>
            <p className="mt-1 text-[10px] font-medium leading-relaxed text-amber-800">
              Mobile browsers stop live GPS once you switch apps or close the tab. Use the Grace Wood Android app with location set to “Allow all the time” for automatic 15-minute duty tracking.
            </p>
            <p className="mt-1 text-[9px] font-semibold text-amber-700">
              Last browser ping: {webState.lastPingText || '—'}
              {webState.pending > 0 ? ` · ${webState.pending} queued` : ''}
              {webState.lastError ? ` · ${webState.lastError}` : ''}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleWebRetry}
                className="min-h-[36px] px-3 rounded-xl bg-white border border-amber-300 text-amber-900 text-[9px] font-semibold uppercase tracking-widest inline-flex items-center gap-1.5"
              >
                <RefreshCw size={11} /> Log GPS now
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!status) return null;

  const backgroundGranted = status.backgroundLocation === 'granted';
  const notRunning = settled && !status.running;
  const hasError = settled && Boolean(status.lastError && status.lastError.trim());
  const stale =
    settled &&
    status.running &&
    status.lastPingAt > 0 &&
    Date.now() - status.lastPingAt > 30 * 60 * 1000;

  if (backgroundGranted && !notRunning && !stale && !hasError) {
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
      const perm = await requestBackgroundLocationPermission();
      if (perm && perm.backgroundLocation !== 'granted' && perm.needsSettings) {
        await openDutyTrackingAppSettings();
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleRetry = async () => {
    setBusy(true);
    try {
      const started = await startDutyTracking();
      if (started.started || status.running) {
        await runDutyTrackingNow(true, 0);
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const showRetry = notRunning || stale || hasError;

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
                : !backgroundGranted
                  ? 'Duty GPS needs location “All the time”'
                  : 'Duty GPS hit an error'}
          </p>
          <p className="mt-1 text-[10px] font-medium leading-relaxed text-amber-800">
            {stale
              ? 'No ping has arrived in over 30 minutes. Check battery optimization and background location, then tap Retry.'
              : notRunning
                ? 'The 15-minute trail will resume when the app can start the background worker. Tap Retry while online.'
                : !backgroundGranted
                  ? 'Android will pause the 15-minute trail when the app is closed unless you allow background location. This is required for a complete duty trail.'
                  : 'The background GPS worker reported an issue. Check location and network access, then tap Retry.'}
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
            {showRetry && (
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
