import { WebPlugin } from '@capacitor/core';
import type {
  DutyPingsPermissions,
  DutyPingsPlugin,
  DutyPingsStatus,
} from './native';

/** Web stand-in: the durable worker only exists in the Android shell. */
export class DutyPingsWeb extends WebPlugin implements DutyPingsPlugin {
  async startTracking(): Promise<DutyPingsStatus> {
    throw this.unavailable('Background duty tracking is Android-only.');
  }
  async stopTracking(): Promise<DutyPingsStatus> {
    throw this.unavailable('Background duty tracking is Android-only.');
  }
  async updateToken(): Promise<DutyPingsStatus> {
    throw this.unavailable('Background duty tracking is Android-only.');
  }
  async getStatus(): Promise<DutyPingsStatus> {
    throw this.unavailable('Background duty tracking is Android-only.');
  }
  async runNow(): Promise<{ enqueued: boolean }> {
    throw this.unavailable('Background duty tracking is Android-only.');
  }
  async requestBackgroundPermission(): Promise<DutyPingsPermissions> {
    return { location: 'not_applicable', backgroundLocation: 'not_applicable', needsSettings: false };
  }
  async checkPermissions(): Promise<DutyPingsPermissions> {
    return { location: 'not_applicable', backgroundLocation: 'not_applicable', needsSettings: false };
  }
  async openAppSettings(): Promise<void> {
    throw this.unavailable('App settings are Android-only.');
  }
}
