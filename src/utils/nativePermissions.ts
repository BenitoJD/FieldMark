import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import { Camera } from '@capacitor/camera';

/**
 * Pre-flight Android runtime permissions BEFORE any web API that would fire a
 * WebView PermissionRequest (navigator.geolocation / getUserMedia).
 *
 * Why this exists: inside the Capacitor WebView, navigator.geolocation and
 * getUserMedia each trigger a WebView PermissionRequest. Capacitor's
 * BridgeWebChromeClient keeps a single pending-request slot, so when two
 * requests are in flight at once (check-in asks for camera AND location
 * together), the second grant() lands on an already-answered request and
 * crashes the app with
 *   IllegalStateException: Either grant() or deny() has been already called.
 *
 * Requesting the OS permissions up front — one channel at a time, through the
 * Capacitor plugins — means the WebView requests are auto-granted instantly
 * afterwards, with no dialog and no overlap.
 */
export const preflightNativePermissions = async (
  perms: Array<'location' | 'camera'> = ['location', 'camera'],
): Promise<void> => {
  if (!Capacitor.isNativePlatform()) return;

  for (const perm of perms) {
    try {
      if (perm === 'location') {
        const status = await Geolocation.checkPermissions();
        if (status.location !== 'granted' && status.coarseLocation !== 'granted') {
          await Geolocation.requestPermissions({ permissions: ['location', 'coarseLocation'] });
        }
      } else if (perm === 'camera') {
        const status = await Camera.checkPermissions();
        if (status.camera !== 'granted') {
          await Camera.requestPermissions({ permissions: ['camera'] });
        }
      }
    } catch (e) {
      // Denied or unavailable — the web API will surface its own error path.
      console.warn(`[nativePermissions] pre-flight for ${perm} failed:`, e);
    }
  }
};
