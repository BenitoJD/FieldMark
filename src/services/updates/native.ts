/**
 * Bridge to the local Android updater plugin.
 *
 * The native side does its own HTTP (HttpURLConnection) because the Capacitor
 * WebView is a different origin from the API — a plain fetch() there would be
 * subject to CORS. It also owns the parts the browser cannot do: streaming the
 * APK to disk, verifying its SHA-256 and handing it to the system installer.
 *
 * On the web every method is unavailable; callers must gate on
 * isNativeUpdaterAvailable() (the version check runs through the service
 * worker instead).
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

export interface NativeUpdaterInfo {
  versionCode: number;
  versionName: string;
  packageName: string;
  /** False when "Install unknown apps" has not been granted yet. */
  canInstall: boolean;
}

export interface NativeUpdateCheckResult extends NativeUpdaterInfo {
  /** Raw manifest JSON as served by GET /api/app/release (validated in JS). */
  manifest: unknown;
}

export interface NativeDownloadResult {
  path: string;
  bytes: number;
}

export interface DownloadProgress {
  progress: number;
  bytes: number;
  total: number;
}

/**
 * Result of the system installer (PackageInstaller.STATUS_*).
 *
 * It is emitted for every terminal state, including a cancelled dialog. The
 * WebView does not receive a visibility change for the installer window (it is
 * a translucent activity over this one), so this event is the only reliable
 * way to learn that a tap on "Cancel"/"Install" finished.
 */
export interface InstallStatusEvent {
  /** PackageInstaller.STATUS_* value (0 = success, 3 = aborted, 7 = incompatible). */
  status: number;
  message: string;
}

/** PackageInstaller status codes (android.content.pm.PackageInstaller). */
export const INSTALL_STATUS = {
  PENDING_USER_ACTION: -1,
  SUCCESS: 0,
  FAILURE: 1,
  FAILURE_BLOCKED: 2,
  FAILURE_ABORTED: 3,
  FAILURE_INVALID: 4,
  FAILURE_CONFLICT: 5,
  FAILURE_STORAGE: 6,
  FAILURE_INCOMPATIBLE: 7,
} as const;

/** The user backed out of the system installer (no harm done). */
export function isInstallAborted(status: number): boolean {
  return status === INSTALL_STATUS.FAILURE_ABORTED;
}

/**
 * Android refused the APK because it is signed with another key (or is a
 * downgrade). Retrying cannot work: the installed app must be reinstalled.
 */
export function isInstallIncompatible(status: number, message: string): boolean {
  return (
    status === INSTALL_STATUS.FAILURE_INCOMPATIBLE ||
    /INSTALL_FAILED_UPDATE_INCOMPATIBLE|signature|different key|certificate/i.test(message)
  );
}

export interface AppUpdaterPlugin {
  getInfo(): Promise<NativeUpdaterInfo>;
  check(options: { manifestUrl: string }): Promise<NativeUpdateCheckResult>;
  download(options: {
    url: string;
    sha256: string;
    size?: number;
    fileName?: string;
  }): Promise<NativeDownloadResult>;
  install(options: { path: string }): Promise<{ launched: boolean }>;
  cancelDownload(): Promise<void>;
  openInstallSettings(): Promise<void>;
  addListener(
    eventName: 'downloadProgress',
    listener: (data: DownloadProgress) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'installStatus',
    listener: (data: InstallStatusEvent) => void,
  ): Promise<PluginListenerHandle>;
}

export const AppUpdater = registerPlugin<AppUpdaterPlugin>('AppUpdater');

export function isNativeUpdaterAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

/** A plugin that is missing from an older installed APK rejects like this. */
export function isPluginMissingError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /not implemented|unimplemented|plugin.*not found/i.test(message);
}
