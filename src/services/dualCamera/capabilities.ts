import type {
  CaptureMode,
  DualCameraCapabilities,
  NativeDualCameraReport,
  VideoInputInfo,
} from './types';
import { getNativeDualCameraReport, isNativePlatform } from './native';

export const MOBILE_UA_RE = /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i;

/** iPadOS 13+ reports a Macintosh UA; touch points reveal it. */
export const isMobileEnvironment = (ua: string, maxTouchPoints = 0): boolean => {
  if (MOBILE_UA_RE.test(ua)) return true;
  return /Macintosh/i.test(ua) && maxTouchPoints > 1;
};

export const classifyFacing = (label: string): VideoInputInfo['facing'] => {
  const value = label.toLowerCase();
  if (/back|rear|environment|world|outward/.test(value)) return 'back';
  if (/front|user|face|selfie|integrated|built-?in|internal/.test(value)) return 'front';
  if (/usb|external|hdmi|capture|virtual|obs|droidcam/.test(value)) return 'external';
  return 'unknown';
};

const describeUserAgent = (ua: string, native: boolean): string => {
  let browser = 'Browser';
  const edge = ua.match(/Edg\/(\d+)/);
  const chrome = ua.match(/(?:Chrome|CriOS)\/(\d+)/);
  const firefox = ua.match(/(?:Firefox|FxiOS)\/(\d+)/);
  const safari = ua.match(/Version\/(\d+)[\d.]* Safari/);
  if (edge) browser = 'Edge ' + edge[1];
  else if (chrome) browser = 'Chrome ' + chrome[1];
  else if (firefox) browser = 'Firefox ' + firefox[1];
  else if (safari) browser = 'Safari ' + safari[1];
  else if (/wv\)/.test(ua)) browser = 'Android WebView';

  let os = 'Unknown OS';
  if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  void native;
  return browser + ' · ' + os;
};

/** Enumerate cameras. Labels require permission but counts are available before it. */
export const listVideoInputs = async (): Promise<VideoInputInfo[]> => {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((device) => device.kind === 'videoinput' && device.deviceId !== '')
      .map((device) => ({
        deviceId: device.deviceId,
        label: device.label || '',
        groupId: device.groupId || '',
        facing: classifyFacing(device.label || ''),
      }));
  } catch {
    return [];
  }
};

export interface CapabilityInput {
  nativeReport: NativeDualCameraReport | null;
  videoInputs: VideoInputInfo[];
  isMobile: boolean;
  secureContext: boolean;
  mediaDevicesAvailable: boolean;
  environment: string;
  probedAt?: number;
}

/**
 * Pure decision table (exported for unit tests).
 *
 * Order of preference:
 *   1. A real native concurrent camera pair.
 *   2. Native front+back (captured back-to-back by Camera2).
 *   3. Two browser video inputs on a desktop/laptop → try concurrent streams.
 *   4. Phone browser → sequential front/rear.
 *   5. Exactly one camera → single photo.
 *   6. No MediaDevices → manual camera/file picker.
 */
export const buildCapabilities = (input: CapabilityInput): DualCameraCapabilities => {
  const { nativeReport, videoInputs, isMobile, secureContext, mediaDevicesAvailable, environment } = input;
  const native = !!nativeReport?.available;
  const reasons: string[] = [];

  const hasWebcam = videoInputs.length > 0;
  const supportsSimultaneous = native
    ? !!nativeReport?.concurrentSupported
    : mediaDevicesAvailable && !isMobile && videoInputs.length >= 2;

  const webHasTwoCameras = videoInputs.length >= 2;
  const supportsSequential = native
    ? !!(nativeReport?.hasFront && nativeReport?.hasBack) || (nativeReport?.cameras.length ?? 0) >= 2
    : mediaDevicesAvailable && (isMobile || webHasTwoCameras);

  let recommendedMode: CaptureMode;
  if (native) {
    if (nativeReport?.concurrentSupported) {
      recommendedMode = 'CONCURRENT';
      reasons.push('Native Camera2 reports a concurrent front + rear camera pair.');
    } else if (supportsSequential) {
      recommendedMode = 'SEQUENTIAL';
      reasons.push('Native Camera2 has front and rear cameras; it will capture them back-to-back.');
    } else if ((nativeReport?.cameras.length ?? 0) > 0) {
      recommendedMode = 'SINGLE';
      reasons.push('Native Camera2 reports a single camera on this device.');
    } else {
      recommendedMode = 'MANUAL';
      reasons.push('Native camera plugin is available but no camera was reported.');
    }
    if (nativeReport?.concurrentPairs.length) {
      reasons.push(
        'Concurrent combinations: ' +
          nativeReport.concurrentPairs.map((pair) => '[' + pair.join(' + ') + ']').join(' '),
      );
    }
  } else if (!secureContext) {
    recommendedMode = 'MANUAL';
    reasons.push('Camera APIs require HTTPS or localhost; this page is not a secure context.');
  } else if (!mediaDevicesAvailable) {
    recommendedMode = 'MANUAL';
    reasons.push('navigator.mediaDevices is unavailable; falling back to the OS camera picker.');
  } else if (isMobile) {
    recommendedMode = supportsSequential ? 'SEQUENTIAL' : 'SINGLE';
    reasons.push('Phone browser: front and rear cameras are opened one after the other.');
    if (webHasTwoCameras) reasons.push(videoInputs.length + ' video inputs reported.');
  } else if (webHasTwoCameras) {
    recommendedMode = 'CONCURRENT';
    reasons.push('Two video inputs on a desktop/laptop — simultaneous capture will be attempted.');
  } else if (hasWebcam) {
    recommendedMode = 'SINGLE';
    reasons.push('Only one video input is available on this device.');
  } else {
    recommendedMode = 'MANUAL';
    reasons.push('No video input reported; camera permission may not have been granted yet.');
  }

  return {
    platform: native ? 'android-native' : 'web',
    native,
    secureContext,
    mediaDevicesAvailable,
    isMobile,
    videoInputs,
    nativeReport,
    recommendedMode,
    supportsSimultaneous,
    supportsSequential,
    reasons,
    environment,
    probedAt: input.probedAt ?? Date.now(),
  };
};

/**
 * Probe the environment without opening a camera. Enumerating devices does not
 * prompt for permission; labels simply stay blank until one has been granted.
 */
export const detectDualCameraCapabilities = async (
  options: { forceNativeReport?: boolean } = {},
): Promise<DualCameraCapabilities> => {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;
  const nativeReport = await getNativeDualCameraReport({ force: options.forceNativeReport });
  const videoInputs = await listVideoInputs();
  const mediaDevicesAvailable =
    typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  const secureContext = typeof window !== 'undefined' ? window.isSecureContext !== false : true;

  return buildCapabilities({
    nativeReport,
    videoInputs,
    isMobile: isMobileEnvironment(ua, maxTouchPoints),
    secureContext,
    mediaDevicesAvailable,
    environment: describeUserAgent(ua, isNativePlatform()),
  });
};

/** Pick the front camera and a distinct rear/second camera from an enumeration. */
export const pickFrontAndRear = (
  inputs: VideoInputInfo[],
  preferredFrontDeviceId?: string,
): { front: VideoInputInfo | null; rear: VideoInputInfo | null } => {
  if (inputs.length === 0) return { front: null, rear: null };
  const front =
    (preferredFrontDeviceId && inputs.find((input) => input.deviceId === preferredFrontDeviceId)) ||
    inputs.find((input) => input.facing === 'front') ||
    inputs.find((input) => input.facing !== 'back') ||
    inputs[0];
  const rear =
    inputs.find((input) => input.deviceId !== front.deviceId && input.facing === 'back') ||
    inputs.find((input) => input.deviceId !== front.deviceId && input.facing === 'external') ||
    inputs.find((input) => input.deviceId !== front.deviceId) ||
    null;
  return { front, rear };
};
