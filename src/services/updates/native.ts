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
