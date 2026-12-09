/**
 * Bridge to the Android Camera2 plugin (`DualCameraPlugin.java`).
 *
 * The plugin is registered at runtime in MainActivity, so the JS proxy is
 * safe to import on the web: the web implementation reports `available:false`
 * and the engine falls back to getUserMedia. An older APK that predates the
 * plugin answers with a "not implemented" rejection, which is also treated as
 * unavailable — the attendance flow keeps working before the next APK ships.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { NativeDualCameraReport } from './types';

export interface NativeCaptureOptions {
  /** Max long edge of each returned JPEG (default 1280). */
  maxDimension?: number;
  /** JPEG quality 0..100 (default 82). */
  quality?: number;
  /** Mirror the front image horizontally (matches the legacy selfie pipeline). */
  mirrorFront?: boolean;
  /** Best-effort torch on the rear camera while capturing. */
  torch?: boolean;
  /** Force a native strategy (Camera Lab); auto lets the device decide. */
  strategy?: 'auto' | 'concurrent' | 'sequential' | 'single';
}

export interface NativeCaptureResponse {
  available: boolean;
  mode: 'CONCURRENT' | 'SEQUENTIAL' | 'SINGLE';
  front: string | null;
  rear: string | null;
  skewMs: number;
  frontCapturedAt: number;
  rearCapturedAt: number;
  frontWidth: number;
  frontHeight: number;
  rearWidth: number;
  rearHeight: number;
  frontBytes: number;
  rearBytes: number;
  apiLevel: number;
  concurrentSupported: boolean;
  warnings: string[];
  error?: string;
}

export interface NativeDualCameraPlugin {
  getCapabilities(): Promise<NativeDualCameraReport>;
  capturePair(options: NativeCaptureOptions): Promise<NativeCaptureResponse>;
  checkPermissions(): Promise<{ camera: string }>;
  requestPermissions(): Promise<{ camera: string }>;
}

export const NativeDualCamera = registerPlugin<NativeDualCameraPlugin>('DualCamera', {
  web: () => import('./dualCameraWeb').then((m) => new m.DualCameraWeb()),
});

const withTimeout = async <T,>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** Cached per session: capabilities cannot change without an app restart. */
let cachedCapabilities: NativeDualCameraReport | null | undefined;

const normaliseReport = (raw: any): NativeDualCameraReport => ({
  available: raw?.available !== false,
  reason: typeof raw?.reason === 'string' ? raw.reason : undefined,
  apiLevel: Number(raw?.apiLevel) || 0,
  manufacturer: typeof raw?.manufacturer === 'string' ? raw.manufacturer : undefined,
  model: typeof raw?.model === 'string' ? raw.model : undefined,
  concurrentSupported: raw?.concurrentSupported === true,
  concurrentPairs: Array.isArray(raw?.concurrentPairs)
    ? raw.concurrentPairs
        .filter((pair: unknown): pair is string[] => Array.isArray(pair))
        .map((pair: string[]) => pair.map(String))
    : [],
  cameras: Array.isArray(raw?.cameras)
    ? raw.cameras.map((camera: any) => ({
        id: String(camera?.id ?? ''),
        facing: ['front', 'back', 'external'].includes(camera?.facing) ? camera.facing : 'unknown',
        sensorOrientation: Number.isFinite(Number(camera?.sensorOrientation))
          ? Number(camera.sensorOrientation)
          : undefined,
        maxJpeg: typeof camera?.maxJpeg === 'string' ? camera.maxJpeg : undefined,
      }))
    : [],
  hasFront: raw?.hasFront === true,
  hasBack: raw?.hasBack === true,
});

/**
 * Ask the native plugin what the device can do.
 *
 * Returns null when this is not a Capacitor native shell, when the plugin is
 * not registered (older APK), or when the bridge does not answer quickly.
 * Never throws: callers use null to mean "use the web engine".
 */
export const getNativeDualCameraReport = async (
  options: { force?: boolean; timeoutMs?: number } = {},
): Promise<NativeDualCameraReport | null> => {
  if (!Capacitor.isNativePlatform()) return null;
  if (!options.force && cachedCapabilities !== undefined) return cachedCapabilities;
  try {
    const raw = await withTimeout(
      NativeDualCamera.getCapabilities(),
      options.timeoutMs ?? 1500,
      'Native dual-camera plugin did not answer',
    );
    cachedCapabilities = normaliseReport(raw);
  } catch {
    cachedCapabilities = {
      available: false,
      reason: 'Native dual-camera plugin is not installed in this build',
      apiLevel: 0,
      concurrentSupported: false,
      concurrentPairs: [],
      cameras: [],
      hasFront: false,
      hasBack: false,
    };
  }
  return cachedCapabilities;
};

/** Only for tests/lab reruns. */
export const resetNativeDualCameraCache = (): void => {
  cachedCapabilities = undefined;
};

export const nativeCapabilitiesKnown = (): boolean => cachedCapabilities !== undefined;

export const isNativePlatform = (): boolean => Capacitor.isNativePlatform();
