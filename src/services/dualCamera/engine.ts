/**
 * Dual-camera capture engine.
 *
 * One engine, four real strategies:
 *
 *   CONCURRENT  native Camera2 pair  → both shutters fired together
 *   CONCURRENT  two webcams          → both frames sampled in one animation frame
 *   SEQUENTIAL  one camera at a time  → front frame, switch, rear frame
 *   SINGLE      one camera only       → front frame
 *   MANUAL      no live stream        → OS camera / file picker handled by the hook
 *
 * The engine owns hidden <video> elements so capture never depends on how the
 * React preview happens to be laid out. It is DOM-based but framework-free, so
 * both the attendance screen and the Camera Lab drive the same code.
 */
import type {
  CaptureMetadata,
  CaptureMode,
  CaptureOptions,
  DualCameraCapabilities,
  DualCameraSnapshot,
  DualCaptureResult,
  EngineStage,
  StartOptions,
  VideoInputInfo,
} from './types';
import { DualCameraError } from './types';
import {
  buildCapabilities,
  detectDualCameraCapabilities,
  isMobileEnvironment,
  listVideoInputs,
  pickFrontAndRear,
} from './capabilities';
import { NativeDualCamera, isNativePlatform } from './native';

const DEFAULT_MAX_DIMENSION = 1280;
const DEFAULT_QUALITY = 0.86;
const DEFAULT_REAR_SETTLE_MS = 900;
const NATIVE_RELEASE_MS = 200;
// Native worst case per capture is open(5s)+configure(6s)+image(8s) = 19s, and
// capturePair may try the concurrent pair AND then a sequential fallback, i.e.
// up to ~76s on a slow HAL. A shorter JS timeout abandoned the promise while the
// single-thread plugin was still holding both cameras, so every retry queued
// behind it and timed out too.
const NATIVE_CAPTURE_TIMEOUT_MS = 90000;
const FRAME_READY_TIMEOUT_MS = 1800;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const errorName = (err: unknown): string => {
  if (err && typeof err === 'object' && 'name' in err) return String((err as { name?: unknown }).name);
  return '';
};

const errorMessage = (err: unknown): string => {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string') return err;
  return 'Camera could not be started.';
};

const isPermissionError = (err: unknown): boolean => {
  const name = errorName(err);
  return name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError';
};

const isNotFoundError = (err: unknown): boolean => {
  const name = errorName(err);
  return name === 'NotFoundError' || name === 'DevicesNotFoundError';
};

const isDeviceBusyError = (err: unknown): boolean => {
  const name = errorName(err);
  return name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError';
};

const isIosStandalone = (): boolean => {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const standalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true;
  return isIos && standalone;
};

const dataUrlFromBase64 = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:')) return trimmed;
  return 'data:image/jpeg;base64,' + trimmed;
};

const approxBytesFromDataUrl = (dataUrl: string): number => {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return Math.round(dataUrl.length * 0.75);
  return Math.round((dataUrl.length - comma - 1) * 0.75);
};

const getVideoDeviceId = (stream: MediaStream | null): string | undefined => {
  try {
    return stream?.getVideoTracks()[0]?.getSettings().deviceId;
  } catch {
    return undefined;
  }
};

const stopStream = (stream: MediaStream | null): void => {
  stream?.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch {
      /* already stopped */
    }
  });
};

export interface DualCaptureEngineOptions {
  /** Injected for tests: override getUserMedia. */
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  /** Injected for tests: override device enumeration. */
  enumerateVideoInputs?: () => Promise<VideoInputInfo[]>;
  /** Injected for tests: native capture override. */
  nativeCapture?: typeof NativeDualCamera.capturePair;
  /** Injected for tests: use this capability report instead of probing. */
  capabilityOverride?: DualCameraCapabilities;
  /** Injected for tests/lab: skip the real capability probe. */
  skipCapabilityProbe?: boolean;
}

export class DualCaptureEngine {
  private listener: ((snapshot: DualCameraSnapshot) => void) | null = null;
  private stage: EngineStage = 'idle';
  private mode: CaptureMode | null = null;
  private source: DualCameraSnapshot['source'] = null;
  private frontStream: MediaStream | null = null;
  private rearStream: MediaStream | null = null;
  private capabilities: DualCameraCapabilities | null = null;
  private error: string | null = null;
  private isTorchOn = false;
  private previewFacing: 'front' | 'rear' = 'front';
  private progress = 0;
  private hint = '';
  private warnings: string[] = [];

  private frontVideo: HTMLVideoElement | null = null;
  private rearVideo: HTMLVideoElement | null = null;

  private generation = 0;
  private captureInFlight: Promise<DualCaptureResult> | null = null;
  private frontLabel: string | undefined;
  private rearLabel: string | undefined;
  private rearDeviceId: string | undefined;
  private lastStartOptions: StartOptions = {};
  private disposed = false;

  private readonly injected: DualCaptureEngineOptions;

  constructor(options: DualCaptureEngineOptions = {}) {
    this.injected = options;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  onStateChange(listener: ((snapshot: DualCameraSnapshot) => void) | null): void {
    this.listener = listener;
    this.notify();
  }

  getSnapshot(): DualCameraSnapshot {
    return {
      stage: this.stage,
      mode: this.mode,
      source: this.source,
      frontStream: this.frontStream,
      rearStream: this.rearStream,
      capabilities: this.capabilities,
      error: this.error,
      isTorchOn: this.isTorchOn,
      previewFacing: this.previewFacing,
      progress: this.progress,
      hint: this.hint,
      warnings: [...this.warnings],
    };
  }

  getMode(): CaptureMode | null {
    return this.mode;
  }

  getCapabilities(): DualCameraCapabilities | null {
    return this.capabilities;
  }

  /** True while a live stream exists; used to decide if the punch can proceed. */
  hasLivePreview(): boolean {
    return !!this.frontStream;
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────

  async start(options: StartOptions = {}): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.generation;
    this.lastStartOptions = options;
    this.teardownStreams();
    this.stage = 'starting';
    this.error = null;
    this.warnings = [];
    this.progress = 0;
    this.hint = 'Starting cameras…';
    this.previewFacing = 'front';
    this.mode = null;
    this.source = null;
    this.notify();

    let capabilities: DualCameraCapabilities;
    try {
      capabilities =
        this.injected.capabilityOverride ??
        (this.injected.skipCapabilityProbe && this.capabilities
          ? this.capabilities
          : await detectDualCameraCapabilities({
              forceNativeReport: options.forceMode !== undefined,
            }));
    } catch (err) {
      this.fail(errorMessage(err));
      return;
    }
    if (generation !== this.generation || this.disposed) return;

    const inputs = this.injected.enumerateVideoInputs
      ? await this.injected.enumerateVideoInputs()
      : capabilities.videoInputs;
    capabilities = buildCapabilities({
      nativeReport: capabilities.nativeReport,
      videoInputs: inputs,
      isMobile: capabilities.isMobile,
      secureContext: capabilities.secureContext,
      mediaDevicesAvailable: capabilities.mediaDevicesAvailable,
      environment: capabilities.environment,
      probedAt: Date.now(),
    });
    this.capabilities = capabilities;

    // The Camera Lab can force the manual picker on every platform, including
    // Android, to exercise the no-live-stream fallback.
    if (options.forceMode === 'MANUAL') {
      this.mode = 'MANUAL';
      this.source = null;
      this.stage = 'manual';
      this.hint = 'Manual camera mode selected.';
      this.notify();
      return;
    }

    if (capabilities.native && capabilities.nativeReport?.available) {
      await this.startNativePreview(generation, capabilities, options);
      return;
    }

    this.source = 'webcam';
    if (!capabilities.mediaDevicesAvailable) {
      this.mode = 'MANUAL';
      this.stage = 'manual';
      this.hint = 'Use the camera buttons below to take your photos.';
      this.notify();
      return;
    }

    let front: MediaStream | null;
    try {
      front = await this.openFrontStream(generation, options.frontDeviceId);
    } catch (err) {
      if (generation !== this.generation || this.disposed) return;
      const message = errorMessage(err);
      if (isIosStandalone()) {
        this.mode = 'MANUAL';
        this.stage = 'manual';
        this.hint = 'Live preview is unavailable here. Use the camera buttons below.';
        this.warnings.push(message);
        this.notify();
      } else {
        this.fail(message);
      }
      return;
    }
    if (!front) return;
    if (generation !== this.generation || this.disposed) {
      stopStream(front);
      return;
    }
    this.frontStream = front;
    const frontTrackId = getVideoDeviceId(front);
    await this.attachToVideo(this.ensureFrontVideo(), front);
    if (generation !== this.generation || this.disposed) return;

    // Labels are only populated after permission, so refresh the device list now.
    let inputsAfter: VideoInputInfo[] = inputs;
    try {
      inputsAfter = this.injected.enumerateVideoInputs
        ? await this.injected.enumerateVideoInputs()
        : await listVideoInputs();
    } catch {
      /* keep the pre-permission list */
    }
    if (generation !== this.generation || this.disposed) return;
    if (inputsAfter.length === 0) inputsAfter = inputs;
    this.capabilities = buildCapabilities({
      nativeReport: capabilities.nativeReport,
      videoInputs: inputsAfter,
      isMobile: capabilities.isMobile,
      secureContext: capabilities.secureContext,
      mediaDevicesAvailable: capabilities.mediaDevicesAvailable,
      environment: capabilities.environment,
      probedAt: Date.now(),
    });

    const preferred = pickFrontAndRear(inputsAfter, options.frontDeviceId || frontTrackId);
    this.frontLabel = preferred.front?.label || undefined;
    // Use the labelled pair rather than comparing against the live track's
    // device id: browsers can report a synthetic/hashed deviceId for the open
    // stream (canvas captures, some Android WebViews) which would otherwise
    // make the front camera look like a second, distinct camera.
    const rearCandidate =
      preferred.rear && preferred.rear.deviceId !== preferred.front?.deviceId
        ? preferred.rear
        : undefined;
    this.rearDeviceId = rearCandidate?.deviceId;
    this.rearLabel = rearCandidate?.label || undefined;

    const force = options.forceMode;
    if (force === 'SINGLE') {
      this.mode = 'SINGLE';
    } else if (force === 'CONCURRENT') {
      const ok = await this.tryStartConcurrent(generation, frontTrackId, rearCandidate);
      this.mode = ok ? 'CONCURRENT' : rearCandidate ? 'SEQUENTIAL' : 'SINGLE';
    } else if (force === 'SEQUENTIAL') {
      this.mode = rearCandidate || capabilities.isMobile ? 'SEQUENTIAL' : 'SINGLE';
    } else if (!capabilities.isMobile && rearCandidate) {
      // Desktop/laptop with two cameras: try true concurrent capture first.
      const ok = await this.tryStartConcurrent(generation, frontTrackId, rearCandidate);
      if (!ok) {
        this.mode = 'SEQUENTIAL';
        this.warnings.push('Simultaneous capture was unavailable; using sequential capture.');
      } else {
        this.mode = 'CONCURRENT';
      }
    } else if (capabilities.isMobile) {
      this.mode = 'SEQUENTIAL';
    } else if (rearCandidate) {
      this.mode = 'SEQUENTIAL';
    } else {
      this.mode = 'SINGLE';
    }

    if (generation !== this.generation || this.disposed) return;
    this.stage = 'preview';
    this.hint =
      this.mode === 'CONCURRENT'
        ? 'Both cameras are live — they will capture together.'
        : this.mode === 'SEQUENTIAL'
          ? 'The rear photo is taken automatically after the front photo.'
          : 'Only one camera is available on this device.';
    this.progress = 0;
    this.notify();
  }

  stop(): void {
    this.generation += 1;
    this.teardownStreams();
    this.stage = 'idle';
    this.mode = null;
    this.source = null;
    this.error = null;
    this.warnings = [];
    this.progress = 0;
    this.hint = '';
    this.previewFacing = 'front';
    this.notify();
  }

  dispose(): void {
    this.disposed = true;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.stop();
    if (this.frontVideo) this.frontVideo.srcObject = null;
    if (this.rearVideo) this.rearVideo.srcObject = null;
  }

  // ── capture ───────────────────────────────────────────────────────────────

  async capturePair(options: CaptureOptions = {}): Promise<DualCaptureResult> {
    if (this.captureInFlight) return this.captureInFlight;
    const generation = this.generation;
    this.captureInFlight = this.doCapture(options, generation).finally(() => {
      this.captureInFlight = null;
    });
    return this.captureInFlight;
  }

  private async doCapture(options: CaptureOptions, generation: number): Promise<DualCaptureResult> {
    if (this.stage !== 'preview') {
      throw new DualCameraError('The camera is not ready to capture yet.', 'NOT_READY');
    }
    if (this.mode === 'MANUAL') {
      throw new DualCameraError('Use the manual photo buttons.', 'MANUAL_REQUIRED');
    }

    try {
      if (this.mode === 'CONCURRENT' && this.source === 'native') {
        return await this.captureNative(options, generation);
      }
      if (this.mode === 'CONCURRENT' && this.frontVideo && this.rearVideo) {
        return this.captureConcurrentWeb(options, generation);
      }
      if (this.mode === 'SEQUENTIAL') {
        return await this.captureSequentialWeb(options, generation);
      }
      return this.captureSingleWeb(options, generation);
    } catch (err) {
      if (generation !== this.generation) {
        throw new DualCameraError('Capture was cancelled.', 'CANCELLED');
      }
      const message = errorMessage(err);
      this.stage = 'error';
      this.error = message;
      this.hint = '';
      this.progress = 0;
      this.notify();
      throw err instanceof DualCameraError ? err : new DualCameraError(message, 'CAPTURE_FAILED');
    }
  }

  private captureConcurrentWeb(options: CaptureOptions, generation: number): DualCaptureResult {
    const frontVideo = this.ensureFrontVideo();
    const rearVideo = this.ensureRearVideo();
    if (!this.frontStream || !this.rearStream) {
      throw new DualCameraError('Both camera streams are required for simultaneous capture.', 'STREAM_LOST');
    }
    this.stage = 'capturing';
    this.hint = 'Capturing both cameras…';
    this.notify();

    // Same animation frame: both <video> elements expose the frame that is
    // currently being displayed, so the two snapshots belong to one moment.
    const capturedAt = Date.now();
    const front = this.takeSnapshot(frontVideo, options, options.mirrorFront !== false);
    const rear = this.takeSnapshot(rearVideo, options, false);
    if (generation !== this.generation) throw new DualCameraError('Capture was cancelled.', 'CANCELLED');

    const result: DualCaptureResult = {
      mode: 'CONCURRENT',
      source: 'webcam',
      front: front.dataUrl,
      rear: rear.dataUrl,
      skewMs: 0,
      skewSource: 'same-frame',
      frontCapturedAt: capturedAt,
      rearCapturedAt: capturedAt,
      frontWidth: front.width,
      frontHeight: front.height,
      rearWidth: rear.width,
      rearHeight: rear.height,
      frontBytes: front.bytes,
      rearBytes: rear.bytes,
      sourceDeviceLabels: { front: this.frontLabel, rear: this.rearLabel },
      warnings: [...this.warnings],
    };
    this.finishCapture();
    return result;
  }

  private captureSingleWeb(options: CaptureOptions, generation: number): DualCaptureResult {
    const frontVideo = this.ensureFrontVideo();
    this.stage = 'capturing';
    this.hint = 'Capturing your photo…';
    this.notify();
    const capturedAt = Date.now();
    const front = this.takeSnapshot(frontVideo, options, options.mirrorFront !== false);
    if (generation !== this.generation) throw new DualCameraError('Capture was cancelled.', 'CANCELLED');
    const result: DualCaptureResult = {
      mode: 'SINGLE',
      source: 'webcam',
      front: front.dataUrl,
      rear: null,
      skewMs: 0,
      skewSource: 'unknown',
      frontCapturedAt: capturedAt,
      rearCapturedAt: 0,
      frontWidth: front.width,
      frontHeight: front.height,
      rearWidth: 0,
      rearHeight: 0,
      frontBytes: front.bytes,
      rearBytes: 0,
      sourceDeviceLabels: { front: this.frontLabel },
      warnings: [...this.warnings, 'This device exposes a single camera; only the front photo was captured.'],
    };
    this.finishCapture();
    return result;
  }

  private async captureSequentialWeb(
    options: CaptureOptions,
    generation: number,
  ): Promise<DualCaptureResult> {
    const frontVideo = this.ensureFrontVideo();
    this.stage = 'capturing';
    this.hint = 'Capturing your face…';
    this.notify();
    const frontCapturedAt = Date.now();
    const front = this.takeSnapshot(frontVideo, options, options.mirrorFront !== false);

    const rear = await this.captureRearAfterSwitch(options, generation);
    if (generation !== this.generation) throw new DualCameraError('Capture was cancelled.', 'CANCELLED');

    const warnings = [...this.warnings];
    if (!rear) {
      warnings.push('The rear camera could not be started; only the front photo was captured.');
      this.mode = 'SINGLE';
    }
    const result: DualCaptureResult = {
      mode: rear ? 'SEQUENTIAL' : 'SINGLE',
      source: 'webcam',
      front: front.dataUrl,
      rear: rear?.dataUrl ?? null,
      skewMs: rear ? Math.max(0, rear.capturedAt - frontCapturedAt) : 0,
      skewSource: rear ? 'sequential' : 'unknown',
      frontCapturedAt,
      rearCapturedAt: rear?.capturedAt ?? 0,
      frontWidth: front.width,
      frontHeight: front.height,
      rearWidth: rear?.width ?? 0,
      rearHeight: rear?.height ?? 0,
      frontBytes: front.bytes,
      rearBytes: rear?.bytes ?? 0,
      sourceDeviceLabels: { front: this.frontLabel, rear: this.rearLabel },
      warnings,
    };
    this.finishCapture();
    return result;
  }

  private async captureRearAfterSwitch(
    options: CaptureOptions,
    generation: number,
  ): Promise<{ dataUrl: string; width: number; height: number; bytes: number; capturedAt: number } | null> {
    this.stage = 'switching';
    this.previewFacing = 'rear';
    this.hint = 'Now point the rear camera at your surroundings…';
    this.progress = 0;
    this.notify();

    // The front camera must be fully released before the rear opens on most
    // phones; Android will otherwise fail with NotReadableError.
    this.releaseFrontStream();
    await sleep(120);
    if (generation !== this.generation) return null;

    let rearStream: MediaStream | null = null;
    const attempts: MediaStreamConstraints[] = [];
    if (this.rearDeviceId) {
      attempts.push({
        video: {
          deviceId: { exact: this.rearDeviceId },
          width: { ideal: 1080 },
          height: { ideal: 1440 },
        },
        audio: false,
      });
    }
    attempts.push({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1080 }, height: { ideal: 1440 } },
      audio: false,
    });

    for (const constraints of attempts) {
      try {
        rearStream = await this.getUserMedia(constraints);
        if (rearStream) break;
      } catch (err) {
        if (isPermissionError(err)) {
          this.warnings.push('Camera permission was denied for the rear camera.');
          break;
        }
        if (generation !== this.generation) return null;
      }
    }

    if (!rearStream) {
      this.mode = 'SINGLE';
      this.previewFacing = 'front';
      this.progress = 0;
      this.notify();
      return null;
    }
    if (generation !== this.generation || this.disposed) {
      stopStream(rearStream);
      return null;
    }

    this.rearStream = rearStream;
    const rearTrackId = getVideoDeviceId(rearStream);
    if (rearTrackId) {
      const match = this.capabilities?.videoInputs.find((input) => input.deviceId === rearTrackId);
      if (match?.label) this.rearLabel = match.label;
    }
    await this.attachToVideo(this.ensureRearVideo(), rearStream);
    if (generation !== this.generation || this.disposed) return null;

    const settleMs = Math.max(0, options.sequentialSettleMs ?? DEFAULT_REAR_SETTLE_MS);
    const startedAt = Date.now();
    while (Date.now() - startedAt < settleMs) {
      if (generation !== this.generation) return null;
      this.progress = Math.min(1, (Date.now() - startedAt) / Math.max(1, settleMs));
      this.notify();
      await sleep(Math.min(120, Math.max(30, settleMs / 8)));
    }
    if (generation !== this.generation) return null;

    this.stage = 'capturing';
    this.progress = 1;
    this.hint = 'Capturing the rear camera…';
    this.notify();
    const capturedAt = Date.now();
    const shot = this.takeSnapshot(this.ensureRearVideo(), options, false);
    return { ...shot, capturedAt };
  }

  private async captureNative(options: CaptureOptions, generation: number): Promise<DualCaptureResult> {
    if (!this.capabilities?.nativeReport?.available) {
      throw new DualCameraError('The native dual-camera plugin is unavailable.', 'NATIVE_UNAVAILABLE');
    }
    this.stage = 'capturing';
    this.hint = 'Capturing both cameras…';
    this.progress = 0;
    this.notify();

    // Camera2 cannot open a camera the WebView is still holding.
    this.releaseAllStreams();
    await sleep(NATIVE_RELEASE_MS);
    if (generation !== this.generation) throw new DualCameraError('Capture was cancelled.', 'CANCELLED');

    const capture = this.injected.nativeCapture ?? NativeDualCamera.capturePair.bind(NativeDualCamera);
    const strategy =
      this.lastStartOptions.forceMode === 'SINGLE'
        ? 'single'
        : this.lastStartOptions.forceMode === 'SEQUENTIAL'
          ? 'sequential'
          : this.lastStartOptions.forceMode === 'CONCURRENT'
            ? 'concurrent'
            : 'auto';
    const capturePromise = capture({
      maxDimension: options.maxDimension ?? DEFAULT_MAX_DIMENSION,
      quality: Math.round((options.quality ?? DEFAULT_QUALITY) * 100),
      mirrorFront: options.mirrorFront !== false,
      strategy,
    });
    // The plugin has per-step Camera2 timeouts, but a wedged HAL must never
    // leave the attendance screen stuck on "Capturing both" indefinitely.
    // Recover the UI after a generous budget; the native call may still finish
    // in the background and is simply ignored.
    capturePromise.catch(() => undefined);
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const raw = await Promise.race([
      capturePromise,
      new Promise<never>((_resolve, reject) => {
        timeoutHandle = setTimeout(
          () => reject(new DualCameraError('The cameras did not finish capturing in time. Please try again.', 'NATIVE_TIMEOUT')),
          NATIVE_CAPTURE_TIMEOUT_MS,
        );
      }),
    ]).finally(() => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    });
    if (generation !== this.generation) throw new DualCameraError('Capture was cancelled.', 'CANCELLED');
    if (raw?.error) throw new DualCameraError(raw.error, 'NATIVE_CAPTURE_FAILED');

    const front = dataUrlFromBase64(raw?.front);
    if (!front) throw new DualCameraError('The front camera returned no image.', 'NATIVE_EMPTY');
    const rear = dataUrlFromBase64(raw?.rear);
    const nativeWarnings = Array.isArray(raw?.warnings) ? raw.warnings.map(String) : [];
    const result: DualCaptureResult = {
      mode: raw?.mode === 'CONCURRENT' ? 'CONCURRENT' : raw?.mode === 'SEQUENTIAL' ? 'SEQUENTIAL' : 'SINGLE',
      source: 'native',
      front,
      rear,
      skewMs: Math.max(0, Number(raw?.skewMs) || 0),
      skewSource: raw?.mode === 'CONCURRENT' ? 'trigger' : raw?.mode === 'SEQUENTIAL' ? 'sequential' : 'unknown',
      frontCapturedAt: Number(raw?.frontCapturedAt) || Date.now(),
      rearCapturedAt: Number(raw?.rearCapturedAt) || 0,
      frontWidth: Number(raw?.frontWidth) || 0,
      frontHeight: Number(raw?.frontHeight) || 0,
      rearWidth: Number(raw?.rearWidth) || 0,
      rearHeight: Number(raw?.rearHeight) || 0,
      frontBytes: Number(raw?.frontBytes) || approxBytesFromDataUrl(front),
      rearBytes: Number(raw?.rearBytes) || (rear ? approxBytesFromDataUrl(rear) : 0),
      sourceDeviceLabels: { front: this.frontLabel, rear: this.rearLabel },
      warnings: nativeWarnings,
      native: {
        apiLevel: Number(raw?.apiLevel) || 0,
        concurrentSupported: raw?.concurrentSupported === true,
        frontBytes: Number(raw?.frontBytes) || approxBytesFromDataUrl(front),
        rearBytes: Number(raw?.rearBytes) || (rear ? approxBytesFromDataUrl(rear) : 0),
      },
    };
    // The native plugin reports the strategy it actually used; keep the
    // visible mode truthful when a concurrent pair fell back to sequential.
    this.mode = result.mode;
    this.finishCapture();
    return result;
  }

  // ── stream helpers ────────────────────────────────────────────────────────

  private async startNativePreview(
    generation: number,
    capabilities: DualCameraCapabilities,
    options: StartOptions,
  ): Promise<void> {
    this.source = 'native';
    const report = capabilities.nativeReport;
    this.mode = report?.concurrentSupported
      ? 'CONCURRENT'
      : report?.hasFront && report?.hasBack
        ? 'SEQUENTIAL'
        : 'SINGLE';
    if (options.forceMode) {
      // The native plugin chooses (and reports) its own strategy; the forced
      // mode is still honoured for the visible capture strategy.
      this.warnings.push('Native capture uses the device Camera2 strategy reported at capture time.');
    }
    try {
      const stream = await this.openFrontStream(generation, options.frontDeviceId);
      if (!stream) return;
      if (generation !== this.generation || this.disposed) {
        stopStream(stream);
        return;
      }
      this.frontStream = stream;
      this.frontLabel = 'Android front camera';
      this.rearLabel = 'Android rear camera';
      await this.attachToVideo(this.ensureFrontVideo(), stream);
    } catch (err) {
      // The native capture can still work without a WebView preview, so this is
      // a warning rather than a hard failure.
      this.warnings.push('Preview unavailable: ' + errorMessage(err));
    }
    if (generation !== this.generation || this.disposed) return;
    this.stage = 'preview';
    this.hint =
      this.mode === 'CONCURRENT'
        ? 'Both cameras will fire together when you check in.'
        : 'Front and rear photos will be captured back-to-back.';
    this.notify();
  }

  private async openFrontStream(
    generation: number,
    preferredDeviceId?: string,
  ): Promise<MediaStream | null> {
    const variants: MediaStreamConstraints[] = [];
    if (preferredDeviceId) {
      variants.push({
        video: { deviceId: { exact: preferredDeviceId }, width: { ideal: 1080 }, height: { ideal: 1440 } },
        audio: false,
      });
    }
    variants.push({
      video: { facingMode: { ideal: 'user' }, width: { ideal: 1080 }, height: { ideal: 1440 } },
      audio: false,
    });
    variants.push({ video: { facingMode: 'user' }, audio: false });
    variants.push({ video: true, audio: false });

    let lastError: unknown = null;
    for (const constraints of variants) {
      if (generation !== this.generation) return null;
      try {
        return await this.getUserMedia(constraints);
      } catch (err) {
        lastError = err;
        if (isPermissionError(err)) break;
      }
    }
    if (isNotFoundError(lastError)) {
      throw new DualCameraError('No camera was found on this device.', 'NO_CAMERA');
    }
    if (isDeviceBusyError(lastError)) {
      throw new DualCameraError('The camera is in use by another app. Close it and try again.', 'CAMERA_BUSY');
    }
    if (isPermissionError(lastError)) {
      throw new DualCameraError('Camera permission was denied.', 'PERMISSION_DENIED');
    }
    throw new DualCameraError(errorMessage(lastError), 'CAMERA_FAILED');
  }

  private async tryStartConcurrent(
    generation: number,
    frontTrackId: string | undefined,
    rearCandidate: VideoInputInfo | undefined,
  ): Promise<boolean> {
    if (!rearCandidate?.deviceId) return false;
    if (generation !== this.generation) return false;
    try {
      const rear = await this.getUserMedia({
        video: {
          deviceId: { exact: rearCandidate.deviceId },
          width: { ideal: 1080 },
          height: { ideal: 1440 },
        },
        audio: false,
      });
      if (!rear) return false;
      if (generation !== this.generation || this.disposed) {
        stopStream(rear);
        return false;
      }
      // Some browsers hand back the same physical camera for both constraints;
      // a duplicate stream is not a dual capture.
      const rearTrackId = getVideoDeviceId(rear);
      if (frontTrackId && rearTrackId && frontTrackId === rearTrackId) {
        stopStream(rear);
        this.warnings.push('The browser returned the same camera twice; using sequential capture.');
        return false;
      }
      this.rearStream = rear;
      this.rearDeviceId = rearCandidate.deviceId;
      this.rearLabel = rearCandidate.label || this.rearLabel;
      await this.attachToVideo(this.ensureRearVideo(), rear);
      if (generation !== this.generation || this.disposed) return false;
      return true;
    } catch (err) {
      if (isPermissionError(err)) throw err;
      return false;
    }
  }

  private getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream> {
    if (this.injected.getUserMedia) return this.injected.getUserMedia(constraints);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return Promise.reject(new DualCameraError('Camera API is unavailable.', 'UNSUPPORTED'));
    }
    return navigator.mediaDevices.getUserMedia(constraints);
  }

  private ensureFrontVideo(): HTMLVideoElement {
    if (!this.frontVideo) this.frontVideo = this.createVideoElement();
    return this.frontVideo;
  }

  private ensureRearVideo(): HTMLVideoElement {
    if (!this.rearVideo) this.rearVideo = this.createVideoElement();
    return this.rearVideo;
  }

  private createVideoElement(): HTMLVideoElement {
    const video = document.createElement('video');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    return video;
  }

  private async attachToVideo(video: HTMLVideoElement, stream: MediaStream): Promise<void> {
    try {
      video.srcObject = stream;
      await video.play().catch(() => undefined);
    } catch {
      /* play() can reject before user activation; autoplay retries */
    }
    await this.waitForFrame(video);
  }

  private async waitForFrame(video: HTMLVideoElement, timeoutMs = FRAME_READY_TIMEOUT_MS): Promise<void> {
    if (video.readyState >= 2 && video.videoWidth > 0) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeEventListener('loadeddata', finish);
        video.removeEventListener('canplay', finish);
        video.removeEventListener('playing', finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      video.addEventListener('loadeddata', finish);
      video.addEventListener('canplay', finish);
      video.addEventListener('playing', finish);
    });
  }

  private takeSnapshot(
    video: HTMLVideoElement,
    options: CaptureOptions,
    mirror: boolean,
  ): { dataUrl: string; width: number; height: number; bytes: number } {
    const sourceWidth = video.videoWidth;
    const sourceHeight = video.videoHeight;
    if (!sourceWidth || !sourceHeight) {
      throw new DualCameraError('The camera frame is not ready yet. Please try again.', 'FRAME_NOT_READY');
    }
    const maxDimension = Math.max(160, options.maxDimension ?? DEFAULT_MAX_DIMENSION);
    const scale = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new DualCameraError('Canvas is unavailable in this browser.', 'CANVAS_UNAVAILABLE');
    if (mirror) {
      context.translate(width, 0);
      context.scale(-1, 1);
    }
    context.drawImage(video, 0, 0, width, height);
    const quality = Math.min(0.98, Math.max(0.4, options.quality ?? DEFAULT_QUALITY));
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (!dataUrl || dataUrl.length < 32) {
      throw new DualCameraError('The camera returned an empty frame.', 'EMPTY_FRAME');
    }
    return { dataUrl, width, height, bytes: approxBytesFromDataUrl(dataUrl) };
  }

  private releaseFrontStream(): void {
    stopStream(this.frontStream);
    this.frontStream = null;
    if (this.frontVideo) this.frontVideo.srcObject = null;
    this.isTorchOn = false;
  }

  private releaseAllStreams(): void {
    stopStream(this.frontStream);
    stopStream(this.rearStream);
    this.frontStream = null;
    this.rearStream = null;
    this.isTorchOn = false;
    if (this.frontVideo) this.frontVideo.srcObject = null;
    if (this.rearVideo) this.rearVideo.srcObject = null;
  }

  private teardownStreams(): void {
    this.releaseAllStreams();
    this.progress = 0;
  }

  private finishCapture(): void {
    this.releaseAllStreams();
    this.stage = 'review';
    this.previewFacing = 'front';
    this.progress = 0;
    this.hint = '';
    this.notify();
  }

  private fail(message: string): void {
    this.stage = 'error';
    this.error = message;
    this.hint = '';
    this.progress = 0;
    this.notify();
  }

  /** Public hook for the Camera Lab to inspect the result without capturing. */
  async toggleTorch(): Promise<boolean> {
    const target = this.rearStream ?? this.frontStream;
    const track = target?.getVideoTracks()[0];
    const torchTrack = track as unknown as {
      getCapabilities?: () => { torch?: boolean };
    } | undefined;
    const capabilities = torchTrack?.getCapabilities?.();
    if (!track || !capabilities?.torch) return false;
    const next = !this.isTorchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as unknown as MediaTrackConstraintSet] });
      this.isTorchOn = next;
      this.notify();
      return true;
    } catch {
      return false;
    }
  }

  /** Restart the preview if the OS reclaimed the camera while backgrounded. */
  private handleVisibilityChange = (): void => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    if (this.stage !== 'preview') return;
    const tracks = this.frontStream?.getVideoTracks() ?? [];
    const allEnded = tracks.length === 0 || tracks.every((track) => track.readyState === 'ended');
    if (!allEnded) return;
    void this.start(this.lastStartOptions).catch(() => undefined);
  };

  private notify(): void {
    this.listener?.(this.getSnapshot());
  }
}

/** Build the compact object persisted alongside the photos. */
export const buildCaptureMetadata = (
  result: DualCaptureResult,
  capabilities: DualCameraCapabilities | null,
): CaptureMetadata => ({
  mode: result.mode,
  source: result.source,
  skewMs: Math.round(result.skewMs),
  skewSource: result.skewSource,
  frontCapturedAt: result.frontCapturedAt,
  rearCapturedAt: result.rearCapturedAt,
  environment: capabilities?.environment ?? (typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown'),
  capabilities: {
    native: capabilities?.native ?? false,
    simultaneous: capabilities?.supportsSimultaneous ?? false,
    sequential: capabilities?.supportsSequential ?? false,
    videoInputs: capabilities?.videoInputs.length ?? 0,
  },
  devices: result.sourceDeviceLabels,
  nativeApiLevel: result.native?.apiLevel,
  warnings: result.warnings,
});

export { isNativePlatform, isMobileEnvironment };
