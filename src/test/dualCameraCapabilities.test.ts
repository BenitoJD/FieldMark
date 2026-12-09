import { describe, expect, it } from 'vitest';
import {
  buildCapabilities,
  classifyFacing,
  isMobileEnvironment,
  pickFrontAndRear,
  type CapabilityInput,
} from '../services/dualCamera/capabilities';
import type { NativeDualCameraReport, VideoInputInfo } from '../services/dualCamera/types';
import { describeCaptureTiming } from '../services/dualCamera/labels';

const nativeReport = (over: Partial<NativeDualCameraReport> = {}): NativeDualCameraReport => ({
  available: true,
  apiLevel: 34,
  concurrentSupported: false,
  concurrentPairs: [],
  cameras: [
    { id: '0', facing: 'back' },
    { id: '1', facing: 'front' },
  ],
  hasFront: true,
  hasBack: true,
  ...over,
});

const input = (over: Partial<CapabilityInput> = {}): CapabilityInput => ({
  nativeReport: null,
  videoInputs: [],
  isMobile: false,
  secureContext: true,
  mediaDevicesAvailable: true,
  environment: 'Chrome 131 · macOS',
  ...over,
});

const cam = (over: Partial<VideoInputInfo> = {}): VideoInputInfo => ({
  deviceId: 'cam',
  label: 'Camera',
  groupId: '',
  facing: 'unknown',
  ...over,
});

describe('dual camera capability decision table', () => {
  it('prefers a native concurrent pair', () => {
    const caps = buildCapabilities(input({
      nativeReport: nativeReport({ concurrentSupported: true, concurrentPairs: [['0', '1']] }),
    }));
    expect(caps.recommendedMode).toBe('CONCURRENT');
    expect(caps.supportsSimultaneous).toBe(true);
    expect(caps.platform).toBe('android-native');
    expect(caps.reasons.join(' ')).toMatch(/concurrent/i);
  });

  it('uses native sequential when the device has front and back but no concurrent pair', () => {
    const caps = buildCapabilities(input({ nativeReport: nativeReport() }));
    expect(caps.recommendedMode).toBe('SEQUENTIAL');
    expect(caps.supportsSimultaneous).toBe(false);
    expect(caps.supportsSequential).toBe(true);
  });

  it('uses single mode for a native device with one camera', () => {
    const caps = buildCapabilities(input({
      nativeReport: nativeReport({ hasBack: false, cameras: [{ id: '1', facing: 'front' }] }),
    }));
    expect(caps.recommendedMode).toBe('SINGLE');
  });

  it('attempts simultaneous on a desktop with two video inputs', () => {
    const caps = buildCapabilities(input({
      videoInputs: [cam({ deviceId: 'a', label: 'FaceTime HD Camera', facing: 'front' }), cam({ deviceId: 'b', label: 'Logitech BRIO', facing: 'external' })],
    }));
    expect(caps.recommendedMode).toBe('CONCURRENT');
    expect(caps.supportsSimultaneous).toBe(true);
  });

  it('falls back to single on a laptop with one webcam', () => {
    const caps = buildCapabilities(input({
      videoInputs: [cam({ deviceId: 'a', label: 'FaceTime HD Camera', facing: 'front' })],
    }));
    expect(caps.recommendedMode).toBe('SINGLE');
    expect(caps.supportsSequential).toBe(false);
  });

  it('always sequences on a phone, even if only one input is enumerated', () => {
    const caps = buildCapabilities(input({
      isMobile: true,
      videoInputs: [cam({ deviceId: 'a', label: 'camera 0, facing back', facing: 'back' })],
    }));
    expect(caps.recommendedMode).toBe('SEQUENTIAL');
    expect(caps.supportsSequential).toBe(true);
  });

  it('goes manual when MediaDevices is unavailable or the page is insecure', () => {
    expect(buildCapabilities(input({ mediaDevicesAvailable: false })).recommendedMode).toBe('MANUAL');
    expect(buildCapabilities(input({ secureContext: false })).recommendedMode).toBe('MANUAL');
  });
});

describe('camera labelling and selection', () => {
  it('classifies common camera labels', () => {
    expect(classifyFacing('camera 0, facing back')).toBe('back');
    expect(classifyFacing('Front Camera')).toBe('front');
    expect(classifyFacing('Integrated Webcam')).toBe('front');
    expect(classifyFacing('Logitech BRIO Ultra HD USB')).toBe('external');
    expect(classifyFacing('camera 2')).toBe('unknown');
  });

  it('detects phones including iPadOS desktop UA', () => {
    expect(isMobileEnvironment('Mozilla/5.0 (Linux; Android 14)')).toBe(true);
    expect(isMobileEnvironment('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe(true);
    expect(isMobileEnvironment('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', 5)).toBe(true);
    expect(isMobileEnvironment('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', 0)).toBe(false);
  });

  it('picks a distinct rear camera and honours a preferred front', () => {
    const inputs = [
      cam({ deviceId: 'front', label: 'FaceTime HD', facing: 'front' }),
      cam({ deviceId: 'rear', label: 'USB Camera', facing: 'external' }),
      cam({ deviceId: 'other', label: 'Back Camera', facing: 'back' }),
    ];
    expect(pickFrontAndRear(inputs).front?.deviceId).toBe('front');
    expect(pickFrontAndRear(inputs).rear?.deviceId).toBe('other');
    expect(pickFrontAndRear(inputs, 'rear').front?.deviceId).toBe('rear');
    expect(pickFrontAndRear([inputs[0]]).rear).toBeNull();
  });
});

describe('capture timing copy', () => {
  it('describes simultaneous and sequential honestly', () => {
    expect(describeCaptureTiming('CONCURRENT', 0, 'same-frame')).toBe('Both frames captured together');
    expect(describeCaptureTiming('CONCURRENT', 12, 'trigger')).toBe('Shutters fired 12 ms apart');
    expect(describeCaptureTiming('SEQUENTIAL', 1840, 'sequential')).toBe('Captured 1.8 s apart');
    expect(describeCaptureTiming('SINGLE', 0, 'unknown')).toBe('Single camera — no rear photo');
    expect(describeCaptureTiming(null, 0)).toMatch(/Legacy/);
  });
});
