import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DualCaptureEngine } from '../services/dualCamera/engine';
import type {
  DualCameraCapabilities,
  NativeDualCameraReport,
  VideoInputInfo,
} from '../services/dualCamera/types';

interface FakeCapture {
  stream: MediaStream;
  track: { stop: ReturnType<typeof vi.fn> };
}

const makeStream = (deviceId: string): FakeCapture => {
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId }),
    readyState: 'live',
    getCapabilities: () => ({ torch: false }),
    applyConstraints: vi.fn(async () => undefined),
  };
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, track };
};

const cam = (over: Partial<VideoInputInfo> = {}): VideoInputInfo => ({
  deviceId: 'front',
  label: 'Front Camera',
  groupId: '',
  facing: 'front',
  ...over,
});

const nativeReport = (over: Partial<NativeDualCameraReport> = {}): NativeDualCameraReport => ({
  available: true,
  apiLevel: 34,
  concurrentSupported: true,
  concurrentPairs: [['0', '1']],
  cameras: [
    { id: '0', facing: 'back' },
    { id: '1', facing: 'front' },
  ],
  hasFront: true,
  hasBack: true,
  ...over,
});

const caps = (over: Partial<DualCameraCapabilities> = {}): DualCameraCapabilities => ({
  platform: 'web',
  native: false,
  secureContext: true,
  mediaDevicesAvailable: true,
  isMobile: false,
  videoInputs: [],
  nativeReport: null,
  recommendedMode: 'CONCURRENT',
  supportsSimultaneous: true,
  supportsSequential: true,
  reasons: [],
  environment: 'test',
  probedAt: 0,
  ...over,
});

const constraintsDeviceId = (constraints: MediaStreamConstraints): string | undefined => {
  const video = constraints.video;
  if (!video || typeof video !== 'object') return undefined;
  const deviceId = (video as MediaTrackConstraints).deviceId;
  if (deviceId && typeof deviceId === 'object' && 'exact' in deviceId) {
    return String((deviceId as { exact?: string }).exact);
  }
  return undefined;
};

const constraintsFacing = (constraints: MediaStreamConstraints): string | undefined => {
  const video = constraints.video;
  if (!video || typeof video !== 'object') return undefined;
  const facing = (video as MediaTrackConstraints).facingMode;
  if (typeof facing === 'string') return facing;
  if (facing && typeof facing === 'object' && 'ideal' in facing) return String((facing as { ideal?: string }).ideal);
  return undefined;
};

let activeEngine: DualCaptureEngine | null = null;

beforeAll(() => {
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: vi.fn().mockResolvedValue(undefined),
  });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
    configurable: true,
    get: () => 720,
  });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
    configurable: true,
    get: () => 960,
  });
  Object.defineProperty(HTMLVideoElement.prototype, 'readyState', {
    configurable: true,
    get: () => 4,
  });
});

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    translate: vi.fn(),
    scale: vi.fn(),
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    'data:image/jpeg;base64,' + 'Zm9v'.repeat(80),
  );
});

afterEach(() => {
  activeEngine?.dispose();
  activeEngine = null;
  vi.restoreAllMocks();
});

afterAll(() => {
  delete (HTMLMediaElement.prototype as unknown as { play?: unknown }).play;
});

describe('DualCaptureEngine', () => {
  it('captures both webcams in the same frame on a desktop with two cameras', async () => {
    const calls: FakeCapture[] = [];
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      const deviceId = constraintsDeviceId(constraints) ?? (constraintsFacing(constraints) === 'environment' ? 'back' : 'front');
      const made = makeStream(deviceId);
      calls.push(made);
      return made.stream;
    });

    activeEngine = new DualCaptureEngine({
      capabilityOverride: caps(),
      enumerateVideoInputs: async () => [
        cam({ deviceId: 'front', label: 'FaceTime HD Camera' }),
        cam({ deviceId: 'back', label: 'Logitech BRIO USB', facing: 'external' }),
      ],
      getUserMedia,
    });

    await activeEngine.start();
    expect(activeEngine.getMode()).toBe('CONCURRENT');
    const started = activeEngine.getSnapshot();
    expect(started.frontStream).not.toBeNull();
    expect(started.rearStream).not.toBeNull();
    expect(started.stage).toBe('preview');

    const result = await activeEngine.capturePair({ maxDimension: 640 });
    expect(result.mode).toBe('CONCURRENT');
    expect(result.source).toBe('webcam');
    expect(result.front.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(result.rear?.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(result.skewMs).toBe(0);
    expect(result.skewSource).toBe('same-frame');
    // 720×960 scaled to the 640 long-edge requested by the test.
    expect(result.frontWidth).toBe(480);
    expect(result.frontHeight).toBe(640);
    expect(calls).toHaveLength(2);
    expect(calls[0].track.stop).toHaveBeenCalled();
    expect(calls[1].track.stop).toHaveBeenCalled();
    expect(activeEngine.getSnapshot().stage).toBe('review');
    expect(activeEngine.getSnapshot().frontStream).toBeNull();
  });

  it('captures the front and then switches to the rear on a phone', async () => {
    const calls: FakeCapture[] = [];
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      const deviceId = constraintsDeviceId(constraints) ?? (constraintsFacing(constraints) === 'environment' ? 'back' : 'front');
      const made = makeStream(deviceId);
      calls.push(made);
      return made.stream;
    });

    activeEngine = new DualCaptureEngine({
      capabilityOverride: caps({ isMobile: true, recommendedMode: 'SEQUENTIAL', supportsSimultaneous: false }),
      enumerateVideoInputs: async () => [
        cam({ deviceId: 'front', label: 'camera 1, facing front', facing: 'front' }),
        cam({ deviceId: 'back', label: 'camera 0, facing back', facing: 'back' }),
      ],
      getUserMedia,
    });

    await activeEngine.start();
    expect(activeEngine.getMode()).toBe('SEQUENTIAL');

    const result = await activeEngine.capturePair({ sequentialSettleMs: 0, maxDimension: 640 });
    expect(result.mode).toBe('SEQUENTIAL');
    expect(result.rear).not.toBeNull();
    expect(result.skewSource).toBe('sequential');
    expect(result.skewMs).toBeGreaterThan(0);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    // The front stream is released before the rear camera opens.
    expect(calls[0].track.stop).toHaveBeenCalled();
    expect(activeEngine.getSnapshot().stage).toBe('review');
  });

  it('reports single-camera mode when only one webcam exists', async () => {
    const getUserMedia = vi.fn(async () => makeStream('front').stream);
    activeEngine = new DualCaptureEngine({
      capabilityOverride: caps({ recommendedMode: 'SINGLE', supportsSimultaneous: false, supportsSequential: false }),
      enumerateVideoInputs: async () => [cam({ deviceId: 'front' })],
      getUserMedia,
    });

    await activeEngine.start();
    expect(activeEngine.getMode()).toBe('SINGLE');

    const result = await activeEngine.capturePair({ maxDimension: 640 });
    expect(result.mode).toBe('SINGLE');
    expect(result.rear).toBeNull();
    expect(result.front).toContain('data:image/jpeg');
  });

  it('uses the native Camera2 plugin and decodes both base64 photos', async () => {
    const preview = makeStream('front');
    const nativeCapture = vi.fn(async () => {
      // The WebView preview must be released before Camera2 opens the cameras.
      expect(preview.track.stop).toHaveBeenCalled();
      return {
        available: true,
        mode: 'CONCURRENT' as const,
        front: 'ZnJvbnQ=',
        rear: 'cmVhcg==',
        skewMs: 6,
        frontCapturedAt: 1111,
        rearCapturedAt: 1117,
        frontWidth: 720,
        frontHeight: 960,
        rearWidth: 720,
        rearHeight: 960,
        frontBytes: 5,
        rearBytes: 4,
        apiLevel: 34,
        concurrentSupported: true,
        warnings: [],
      };
    });

    activeEngine = new DualCaptureEngine({
      capabilityOverride: caps({
        platform: 'android-native',
        native: true,
        nativeReport: nativeReport(),
      }),
      enumerateVideoInputs: async () => [],
      getUserMedia: vi.fn(async () => preview.stream),
      nativeCapture,
    });

    await activeEngine.start();
    expect(activeEngine.getMode()).toBe('CONCURRENT');
    expect(activeEngine.getSnapshot().source).toBe('native');

    const result = await activeEngine.capturePair({ maxDimension: 640 });
    expect(nativeCapture).toHaveBeenCalledTimes(1);
    expect(result.source).toBe('native');
    expect(result.mode).toBe('CONCURRENT');
    expect(result.front).toBe('data:image/jpeg;base64,ZnJvbnQ=');
    expect(result.rear).toBe('data:image/jpeg;base64,cmVhcg==');
    expect(result.skewMs).toBe(6);
    expect(result.skewSource).toBe('trigger');
    expect(result.native?.apiLevel).toBe(34);
    expect(result.native?.concurrentSupported).toBe(true);
  });

  it('surfaces a friendly error when no camera can be opened', async () => {
    const notFound = Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' });
    activeEngine = new DualCaptureEngine({
      capabilityOverride: caps(),
      enumerateVideoInputs: async () => [],
      getUserMedia: vi.fn(async () => {
        throw notFound;
      }),
    });

    await activeEngine.start();
    const snapshot = activeEngine.getSnapshot();
    expect(snapshot.stage).toBe('error');
    expect(snapshot.error).toMatch(/No camera/i);
  });
});
