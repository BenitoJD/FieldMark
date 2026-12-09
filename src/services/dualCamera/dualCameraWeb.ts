import { WebPlugin } from '@capacitor/core';
import type { NativeCaptureOptions, NativeCaptureResponse, NativeDualCameraPlugin } from './native';
import type { NativeDualCameraReport } from './types';

/**
 * Web stand-in for the Android plugin. It always reports unavailable so the
 * engine selects the getUserMedia path; the Capacitor proxy needs an
 * implementation to avoid "not implemented" noise at import time.
 */
export class DualCameraWeb extends WebPlugin implements NativeDualCameraPlugin {
  async getCapabilities(): Promise<NativeDualCameraReport> {
    return {
      available: false,
      reason: 'Native Camera2 plugin is Android-only',
      apiLevel: 0,
      concurrentSupported: false,
      concurrentPairs: [],
      cameras: [],
      hasFront: false,
      hasBack: false,
    };
  }

  async capturePair(_options: NativeCaptureOptions): Promise<NativeCaptureResponse> {
    throw this.unavailable('Native dual-camera capture is not available on the web.');
  }

  async checkPermissions(): Promise<{ camera: string }> {
    return { camera: 'prompt' };
  }

  async requestPermissions(): Promise<{ camera: string }> {
    return { camera: 'denied' };
  }
}
