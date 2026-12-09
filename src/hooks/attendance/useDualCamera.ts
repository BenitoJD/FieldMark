import { useCallback, useEffect, useRef, useState } from 'react';
import { DualCaptureEngine } from '../../services/dualCamera/engine';
import {
  DualCameraError,
  type CaptureOptions,
  type DualCaptureResult,
  type DualCameraSnapshot,
  type StartOptions,
} from '../../services/dualCamera/types';
import { blobToDataURL, convertToWebP } from '../../utils/imageConvert';
import { pickImageFile } from '../../utils/pickImageFile';

const initialSnapshot: DualCameraSnapshot = {
  stage: 'idle',
  mode: null,
  source: null,
  frontStream: null,
  rearStream: null,
  capabilities: null,
  error: null,
  isTorchOn: false,
  previewFacing: 'front',
  progress: 0,
  hint: '',
  warnings: [],
};

const approxBytes = (dataUrl: string): number => {
  const comma = dataUrl.indexOf(',');
  return comma < 0 ? Math.round(dataUrl.length * 0.75) : Math.round((dataUrl.length - comma - 1) * 0.75);
};

export interface UseDualCameraResult extends DualCameraSnapshot {
  /** Increments when the engine instance is (re)created (StrictMode-safe). */
  engineId: number;
  manualFront: string | null;
  manualRear: string | null;
  manualBusy: boolean;
  canCapture: boolean;
  start: (options?: StartOptions) => Promise<void>;
  stop: () => void;
  capture: (options?: CaptureOptions) => Promise<DualCaptureResult>;
  retake: (options?: StartOptions) => Promise<void>;
  toggleTorch: () => Promise<boolean>;
  takeManualPhoto: (kind: 'front' | 'rear') => Promise<string | null>;
  clearManualPhoto: (kind: 'front' | 'rear') => void;
}

/**
 * React adapter around DualCaptureEngine.
 *
 * Also owns the manual fallback (OS camera / file picker) used when no live
 * stream exists, so the attendance screen has one uniform "get two photos"
 * contract regardless of device support.
 */
export const useDualCamera = (): UseDualCameraResult => {
  const engineRef = useRef<DualCaptureEngine | null>(null);
  const [engineId, setEngineId] = useState(0);
  const [snapshot, setSnapshot] = useState<DualCameraSnapshot>(initialSnapshot);
  const [manualFront, setManualFront] = useState<string | null>(null);
  const [manualRear, setManualRear] = useState<string | null>(null);
  const [manualBusy, setManualBusy] = useState(false);
  const manualTimes = useRef<{ front: number; rear: number }>({ front: 0, rear: 0 });

  useEffect(() => {
    const engine = new DualCaptureEngine();
    engineRef.current = engine;
    engine.onStateChange(setSnapshot);
    setEngineId((current) => current + 1);
    return () => {
      engine.dispose();
      if (engineRef.current === engine) engineRef.current = null;
    };
  }, []);

  const clearManual = useCallback(() => {
    setManualFront(null);
    setManualRear(null);
    manualTimes.current = { front: 0, rear: 0 };
  }, []);

  const start = useCallback(async (options: StartOptions = {}) => {
    clearManual();
    const engine = engineRef.current;
    if (engine) await engine.start(options);
  }, [clearManual]);

  const stop = useCallback(() => {
    engineRef.current?.stop();
  }, []);

  const retake = useCallback(async (options: StartOptions = {}) => {
    clearManual();
    const engine = engineRef.current;
    if (engine) await engine.start(options);
  }, [clearManual]);

  const takeManualPhoto = useCallback(async (kind: 'front' | 'rear'): Promise<string | null> => {
    setManualBusy(true);
    try {
      const file = await pickImageFile(kind === 'front' ? 'user' : 'environment');
      if (!file) return null;
      const webp = await convertToWebP(file, 0.82, 1280);
      const dataUrl = await blobToDataURL(webp);
      if (kind === 'front') {
        setManualFront(dataUrl);
        manualTimes.current.front = Date.now();
      } else {
        setManualRear(dataUrl);
        manualTimes.current.rear = Date.now();
      }
      return dataUrl;
    } catch {
      return null;
    } finally {
      setManualBusy(false);
    }
  }, []);

  const clearManualPhoto = useCallback((kind: 'front' | 'rear') => {
    if (kind === 'front') {
      setManualFront(null);
      manualTimes.current.front = 0;
    } else {
      setManualRear(null);
      manualTimes.current.rear = 0;
    }
  }, []);

  const capture = useCallback(async (options: CaptureOptions = {}): Promise<DualCaptureResult> => {
    const engine = engineRef.current;
    if (!engine) throw new DualCameraError('Camera engine is not ready.', 'NOT_READY');

    const current = engine.getSnapshot();
    if (current.stage === 'manual' || current.mode === 'MANUAL') {
      if (!manualFront) {
        throw new DualCameraError('Take a front photo first.', 'MANUAL_FRONT_REQUIRED');
      }
      const now = Date.now();
      const frontAt = manualTimes.current.front || now;
      const rearAt = manualTimes.current.rear || 0;
      return {
        mode: manualRear ? 'MANUAL' : 'SINGLE',
        source: 'file',
        front: manualFront,
        rear: manualRear,
        skewMs: manualRear ? Math.max(0, rearAt - frontAt) : 0,
        skewSource: manualRear ? 'sequential' : 'unknown',
        frontCapturedAt: frontAt,
        rearCapturedAt: rearAt,
        frontWidth: 0,
        frontHeight: 0,
        rearWidth: 0,
        rearHeight: 0,
        frontBytes: approxBytes(manualFront),
        rearBytes: manualRear ? approxBytes(manualRear) : 0,
        sourceDeviceLabels: { front: 'Device camera', rear: manualRear ? 'Device camera' : undefined },
        warnings: manualRear ? [] : ['Only the front photo was provided.'],
      };
    }
    return engine.capturePair(options);
  }, [manualFront, manualRear]);

  const toggleTorch = useCallback(async (): Promise<boolean> => {
    return engineRef.current?.toggleTorch() ?? false;
  }, []);

  const canCapture =
    snapshot.stage === 'preview' ||
    (snapshot.stage === 'manual' && !!manualFront) ||
    (snapshot.mode === 'MANUAL' && !!manualFront);

  return {
    ...snapshot,
    engineId,
    manualFront,
    manualRear,
    manualBusy,
    canCapture,
    start,
    stop,
    capture,
    retake,
    toggleTorch,
    takeManualPhoto,
    clearManualPhoto,
  };
};
