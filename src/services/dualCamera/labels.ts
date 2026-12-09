import type { CaptureMode } from './types';

/**
 * One honest sentence about how far apart the two frames were.
 *
 *   same-frame  both live streams sampled together (web concurrent)
 *   trigger     native shutters fired independently; skew is measured
 *   sequential  the real wall-clock gap between front and rear
 */
export const describeCaptureTiming = (
  mode: CaptureMode | null | undefined,
  skewMs: number | undefined,
  skewSource?: 'trigger' | 'same-frame' | 'sequential' | 'unknown',
): string => {
  if (!mode) return 'Legacy capture — no dual-camera metadata';
  if (mode === 'SINGLE') return 'Single camera — no rear photo';
  if (mode === 'MANUAL') return 'Photos chosen from the device';
  const gap = Math.max(0, Math.round(skewMs ?? 0));
  if (mode === 'CONCURRENT') {
    if (skewSource === 'same-frame') return 'Both frames captured together';
    if (gap < 1) return 'Both shutters fired together';
    if (gap < 1000) return 'Shutters fired ' + gap + ' ms apart';
    return 'Shutters fired ' + (gap / 1000).toFixed(1) + ' s apart';
  }
  // SEQUENTIAL
  if (gap < 1000) return 'Captured ' + gap + ' ms apart';
  return 'Captured ' + (gap / 1000).toFixed(1) + ' s apart';
};
