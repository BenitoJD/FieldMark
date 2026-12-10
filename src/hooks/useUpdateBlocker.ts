import { useEffect } from 'react';
import { registerUpdateBlocker } from '../services/updates/guards';

/**
 * Holds off the automatic update reload while a critical screen is mounted
 * (camera capture, uploads in flight). Usage:
 *
 *   useUpdateBlocker(isCapturing);
 */
export function useUpdateBlocker(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    return registerUpdateBlocker();
  }, [active]);
}
