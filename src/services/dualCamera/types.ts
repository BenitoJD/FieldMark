/**
 * Dual-camera capture — shared types.
 *
 * The feature proves two things at once at a punch:
 *   • WHO  — the front (selfie) camera
 *   • WHERE — the rear (environment) camera
 *
 * The same vocabulary is used by the browser engine, the Android Camera2
 * plugin and the server metadata, so a record can always be read back as
 * "these two photos, captured this way, this far apart".
 */

/** How the two photos were obtained. Stored on the attendance row. */
export type CaptureMode =
  /** Both cameras were live and captured on the same frame (desktop dual webcam / native Camera2 concurrent). */
  | 'CONCURRENT'
  /** One camera at a time: front first, then the rear camera (any phone). */
  | 'SEQUENTIAL'
  /** The device only exposes one camera; only the front photo exists. */
  | 'SINGLE'
  /** No live stream was available; photos came from the OS camera/file picker. */
  | 'MANUAL';

/** Where the pixels came from. */
export type CaptureSource = 'native' | 'webcam' | 'file';

/** Which leg of the workday a capture belongs to. */
export type CaptureStageKind = 'checkin' | 'checkout';

/** Which of the two photos an upload/path refers to. */
export type CapturePhotoKind = 'selfie' | 'context';

export interface VideoInputInfo {
  deviceId: string;
  label: string;
  groupId: string;
  facing: 'front' | 'back' | 'external' | 'unknown';
}

export interface NativeCameraInfo {
  id: string;
  facing: 'front' | 'back' | 'external' | 'unknown';
  sensorOrientation?: number;
  /** Largest JPEG size advertised, e.g. "4000x3000". */
  maxJpeg?: string;
}

/**
 * Report returned by the Android Capacitor plugin. `available` is false on the
 * web implementation (and when an older APK has no plugin at all), which makes
 * the engine fall back to the browser path automatically.
 */
export interface NativeDualCameraReport {
  available: boolean;
  reason?: string;
  apiLevel: number;
  manufacturer?: string;
  model?: string;
  concurrentSupported: boolean;
  concurrentPairs: string[][];
  cameras: NativeCameraInfo[];
  hasFront: boolean;
  hasBack: boolean;
}

export interface DualCameraCapabilities {
  /** 'android-native' when a real Capacitor plugin answered, otherwise 'web'. */
  platform: 'android-native' | 'web';
  native: boolean;
  secureContext: boolean;
  mediaDevicesAvailable: boolean;
  isMobile: boolean;
  videoInputs: VideoInputInfo[];
  nativeReport: NativeDualCameraReport | null;
  /** What the engine will most likely use before starting. */
  recommendedMode: CaptureMode;
  /** True when both cameras can be live at the same time. */
  supportsSimultaneous: boolean;
  /** True when front and rear can be captured one after the other. */
  supportsSequential: boolean;
  /** Human-readable explanation of the decision (shown in the Camera Lab). */
  reasons: string[];
  /** Browser/OS identifier, e.g. "Chrome 131 · Android". */
  environment: string;
  probedAt: number;
}

export interface DualCaptureResult {
  mode: CaptureMode;
  source: CaptureSource;
  /** JPEG/WebP data URL of the front (identity) photo. */
  front: string;
  /** Data URL of the rear (place) photo; null when the device has one camera. */
  rear: string | null;
  /**
   * Measured gap between the two captures.
   *   CONCURRENT (native): difference between the two shutter triggers.
   *   CONCURRENT (web): 0 — both frames were sampled from live streams in the
   *                     same animation frame (we cannot see sensor timestamps).
   *   SEQUENTIAL: real wall-clock gap between the front and rear snapshots.
   */
  skewMs: number;
  skewSource: 'trigger' | 'same-frame' | 'sequential' | 'unknown';
  frontCapturedAt: number;
  rearCapturedAt: number;
  frontWidth: number;
  frontHeight: number;
  rearWidth: number;
  rearHeight: number;
  /** Approximate encoded byte sizes (base64 payload decoded). */
  frontBytes: number;
  rearBytes: number;
  sourceDeviceLabels: { front?: string; rear?: string };
  warnings: string[];
  native?: {
    apiLevel: number;
    concurrentSupported: boolean;
    frontBytes: number;
    rearBytes: number;
  };
}

/** Compact metadata persisted beside the photos (never the pixels). */
export interface CaptureMetadata {
  mode: CaptureMode;
  source: CaptureSource;
  skewMs: number;
  skewSource: DualCaptureResult['skewSource'];
  frontCapturedAt: number;
  rearCapturedAt: number;
  environment: string;
  capabilities: {
    native: boolean;
    simultaneous: boolean;
    sequential: boolean;
    videoInputs: number;
  };
  devices?: { front?: string; rear?: string };
  nativeApiLevel?: number;
  warnings?: string[];
}

export type EngineStage =
  | 'idle'
  | 'starting'
  | 'preview'
  | 'capturing'
  | 'switching'
  | 'review'
  | 'manual'
  | 'error';

export interface DualCameraSnapshot {
  stage: EngineStage;
  mode: CaptureMode | null;
  source: CaptureSource | null;
  frontStream: MediaStream | null;
  rearStream: MediaStream | null;
  capabilities: DualCameraCapabilities | null;
  error: string | null;
  isTorchOn: boolean;
  previewFacing: 'front' | 'rear';
  /** 0..1 progress while the rear stream settles (sequential mode). */
  progress: number;
  /** Human-readable live hint for the capture overlay. */
  hint: string;
  warnings: string[];
}

export interface StartOptions {
  /**
   * Force a mode. Used by the Camera Lab to test the sequential path on a
   * machine that also supports simultaneous capture; unknown values fall back
   * to automatic selection.
   */
  forceMode?: CaptureMode;
  /** Preferred front camera id (Camera Lab). */
  frontDeviceId?: string;
}

export interface CaptureOptions {
  /** Max long edge for the stored data URL (default 1280). */
  maxDimension?: number;
  /** JPEG quality 0..1 for the stored data URL (default 0.86). */
  quality?: number;
  /** How long the rear preview settles before the rear frame is taken. */
  sequentialSettleMs?: number;
  /** Mirror the front image, matching the legacy selfie pipeline. */
  mirrorFront?: boolean;
}

export class DualCameraError extends Error {
  readonly code: string;

  constructor(message: string, code = 'DUAL_CAMERA_ERROR') {
    super(message);
    this.name = 'DualCameraError';
    this.code = code;
  }
}

export const CAPTURE_MODES: CaptureMode[] = ['CONCURRENT', 'SEQUENTIAL', 'SINGLE', 'MANUAL'];

export const isCaptureMode = (value: unknown): value is CaptureMode =>
  typeof value === 'string' && (CAPTURE_MODES as string[]).includes(value);

export const CAPTURE_STAGE_KINDS: CaptureStageKind[] = ['checkin', 'checkout'];
export const CAPTURE_PHOTO_KINDS: CapturePhotoKind[] = ['selfie', 'context'];

export const isCaptureStageKind = (value: unknown): value is CaptureStageKind =>
  typeof value === 'string' && (CAPTURE_STAGE_KINDS as string[]).includes(value);

export const isCapturePhotoKind = (value: unknown): value is CapturePhotoKind =>
  typeof value === 'string' && (CAPTURE_PHOTO_KINDS as string[]).includes(value);

/** Human labels used by the review sheet, logs and reports. */
export const CAPTURE_MODE_LABEL: Record<CaptureMode, string> = {
  CONCURRENT: 'Simultaneous',
  SEQUENTIAL: 'In sequence',
  SINGLE: 'Single camera',
  MANUAL: 'Manual photos',
};
