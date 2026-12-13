import { api, getApiBaseUrl } from '../api';
import {
  DutyPings,
  isDutyPingsNative,
  type DutyPingsPermissions,
  type DutyPingsStatus,
} from './native';

export interface DutyTrackingStartResult {
  native: boolean;
  started: boolean;
  reason?: string;
  httpStatus?: number | null;
  status?: DutyPingsStatus;
}

let startInFlight: Promise<DutyTrackingStartResult> | null = null;

const httpStatusOf = (err: any): number | null =>
  typeof err?.status === 'number' ? err.status : null;

/**
 * Start durable duty tracking.
 *
 * The server issues a ping token bound to the open attendance row. On Android
 * that token is handed to WorkManager, which keeps logging every 15 minutes
 * after the WebView is gone. If the device is offline but we know the active
 * attendance id, the worker still starts in collect-only mode: fixes are queued
 * locally and the next successful start (online / app resume) supplies a token
 * and flushes them.
 */
export const startDutyTracking = async (
  options: { attendanceId?: string | null } = {},
): Promise<DutyTrackingStartResult> => {
  if (!isDutyPingsNative()) return { native: false, started: false, reason: 'web' };
  if (startInFlight) return startInFlight;

  startInFlight = (async (): Promise<DutyTrackingStartResult> => {
    let attendanceId = options.attendanceId || undefined;
    let token: string | null = null;
    let intervalMinutes = 15;
    let tokenError: any = null;

    try {
      const data = await api.post<{
        token: string;
        attendanceId: string;
        intervalSeconds?: number;
      }>('/api/pings/token');
      token = data.token;
      attendanceId = data.attendanceId;
      intervalMinutes = Math.max(1, Math.round((data.intervalSeconds || 900) / 60));
    } catch (err: any) {
      tokenError = err;
      const httpStatus = httpStatusOf(err);
      // A real API rejection (no open duty session, expired auth) must not
      // start a collect-only worker that can never upload its pings.
      if (httpStatus !== null && httpStatus >= 400 && httpStatus < 500) {
        return { native: true, started: false, reason: 'no-session', httpStatus };
      }
      if (!attendanceId) {
        return { native: true, started: false, reason: 'offline', httpStatus: null };
      }
    }

    if (!attendanceId) {
      return { native: true, started: false, reason: 'no-session', httpStatus: null };
    }

    try {
      const status = await DutyPings.startTracking({
        apiBaseUrl: getApiBaseUrl(),
        token,
        attendanceId,
        intervalMinutes,
      });
      return {
        native: true,
        started: true,
        reason: tokenError ? 'offline-collect' : undefined,
        status,
      };
    } catch (err: any) {
      return {
        native: true,
        started: false,
        reason: err?.message || 'start-failed',
        httpStatus: null,
      };
    }
  })().finally(() => {
    startInFlight = null;
  });

  return startInFlight;
};

/** Re-request a token (app resume / reconnect) and atomically refresh it in
 *  the already-running worker. Restarts the worker if it stopped or switched
 *  sessions, and stops it if the server confirms the session is closed. */
export const refreshDutyTracking = async (attendanceId?: string | null): Promise<DutyTrackingStartResult> => {
  if (!isDutyPingsNative()) return { native: false, started: false, reason: 'web' };
  try {
    const data = await api.post<{ token: string; attendanceId: string }>('/api/pings/token');
    try {
      const status = await DutyPings.updateToken({
        token: data.token,
        attendanceId: data.attendanceId,
      });
      const wrongSession =
        !!status?.attendanceId && !!data.attendanceId && status.attendanceId !== data.attendanceId;
      if (!status?.running || wrongSession) {
        return startDutyTracking({ attendanceId: data.attendanceId || attendanceId });
      }
      return { native: true, started: true, status };
    } catch {
      // The worker is not running or bound to a previous session: start it fully.
      return startDutyTracking({ attendanceId: data.attendanceId || attendanceId });
    }
  } catch (err: any) {
    const httpStatus = httpStatusOf(err);
    if (httpStatus === 400) {
      // Server confirmed there is no open duty session (e.g. auto-closed overnight).
      await stopDutyTracking();
      return { native: true, started: false, reason: 'no-session', httpStatus };
    }
    return {
      native: true,
      started: false,
      reason: err?.message || 'refresh-failed',
      httpStatus,
    };
  }
};

export const stopDutyTracking = async (): Promise<void> => {
  if (!isDutyPingsNative()) return;
  try {
    await DutyPings.stopTracking();
  } catch {
    /* Older APK without the plugin — nothing to stop. */
  }
};

export const getDutyTrackingStatus = async (): Promise<DutyPingsStatus | null> => {
  if (!isDutyPingsNative()) return null;
  try {
    return await DutyPings.getStatus();
  } catch {
    return null;
  }
};

export const requestBackgroundLocationPermission = async (): Promise<DutyPingsPermissions | null> => {
  if (!isDutyPingsNative()) return null;
  try {
    return await DutyPings.requestBackgroundPermission();
  } catch {
    return null;
  }
};

export const openDutyTrackingAppSettings = async (): Promise<void> => {
  if (!isDutyPingsNative()) return;
  try {
    await DutyPings.openAppSettings();
  } catch {
    /* no-op on unsupported builds */
  }
};

/** Diagnostics: force one WorkManager run immediately. */
export const runDutyTrackingNow = async (force = false, delaySeconds = 0): Promise<boolean> => {
  if (!isDutyPingsNative()) return false;
  try {
    const result = await DutyPings.runNow({ force, delaySeconds });
    return !!result?.enqueued;
  } catch {
    return false;
  }
};
