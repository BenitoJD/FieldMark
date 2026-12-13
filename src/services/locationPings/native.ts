import { Capacitor, registerPlugin } from '@capacitor/core';

export interface DutyPingsStatus {
  running: boolean;
  started?: boolean;
  attendanceId?: string | null;
  pending: number;
  lastPingAt: number;
  lastPingText: string | null;
  lastError: string | null;
  intervalMinutes: number;
  location: string;
  backgroundLocation: string;
}

export interface DutyPingsPermissions {
  location: string;
  backgroundLocation: string;
  needsSettings?: boolean;
}

export interface DutyPingsPlugin {
  startTracking(options: {
    apiBaseUrl: string;
    token?: string | null;
    attendanceId: string;
    intervalMinutes?: number;
  }): Promise<DutyPingsStatus>;
  stopTracking(): Promise<DutyPingsStatus>;
  updateToken(options: { token: string; attendanceId?: string | null }): Promise<DutyPingsStatus>;
  getStatus(): Promise<DutyPingsStatus>;
  runNow(options?: { force?: boolean; delaySeconds?: number }): Promise<{ enqueued: boolean }>;
  requestBackgroundPermission(): Promise<DutyPingsPermissions>;
  checkPermissions(): Promise<DutyPingsPermissions>;
  openAppSettings(): Promise<void>;
}

export const DutyPings = registerPlugin<DutyPingsPlugin>('DutyPings', {
  web: () => import('./dutyPingsWeb').then((m) => new m.DutyPingsWeb()),
});

export const isDutyPingsNative = (): boolean => Capacitor.isNativePlatform();
