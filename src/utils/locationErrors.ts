/**
 * What the geolocation API's error codes mean in the user's language.
 *
 * Code 2 (POSITION_UNAVAILABLE) is the one users hit most, and the naive copy
 * ("turn Location ON") is wrong half the time: the permission can be granted
 * and the OS location switch on, while the provider still returns no fix —
 * a desktop browser without OS location access, a phone that only has GPS
 * indoors, or their device's location accuracy switch off. The message has to
 * name the actual next step for the platform it is shown on.
 */

export type GeoPlatform = 'android' | 'ios' | 'macos' | 'windows' | 'linux' | 'other';
export type GeoPermissionState = 'granted' | 'denied' | 'prompt' | 'unknown';

export interface LocationErrorContext {
  /** navigator.permissions state at the time of the failure, if known. */
  permission?: GeoPermissionState;
  ua?: string;
  maxTouchPoints?: number;
  /** Running as an installed PWA (display-mode: standalone). */
  standalone?: boolean;
  /** Running inside the Capacitor app shell. */
  native?: boolean;
}

/**
 * iPadOS 13+ reports a desktop "Macintosh" user agent; touch points reveal it.
 */
export const detectGeoPlatform = (ua = '', maxTouchPoints = 0): GeoPlatform => {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Macintosh|Mac OS X/i.test(ua)) return maxTouchPoints > 1 ? 'ios' : 'macos';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Linux|X11|CrOS/i.test(ua)) return 'linux';
  return 'other';
};

const APP_SETTINGS = 'Open your phone Settings > Apps > this app > Permissions > Location, choose Allow, then retry.';
const SITE_SETTINGS = 'Tap the lock icon in the address bar, set Location to Allow, then retry.';

const unavailableWhileAllowed = (platform: GeoPlatform): string => {
  switch (platform) {
    case 'macos':
      return 'Location unavailable: this browser is allowed to use it, but macOS returned no position. Open System Settings > Privacy & Security > Location Services, turn it on and enable this browser, then retry.';
    case 'windows':
      return 'Location unavailable: this browser is allowed to use it, but Windows returned no position. Open Settings > Privacy & security > Location, turn it on, then retry.';
    case 'android':
      return 'Location unavailable: access is allowed, but no position came back. Turn on Google Location Accuracy, and retry near a window or outdoors.';
    case 'ios':
      return 'Location unavailable: access is allowed, but no position came back. In Settings > Privacy & Security > Location Services set this app to Precise Location, then retry.';
    case 'linux':
      return 'Location unavailable: the browser is allowed to use it, but the system returned no position. Check the desktop location setting and retry.';
    default:
      return 'Location unavailable: the browser is allowed to use it, but the device returned no position. Check the system location setting, then retry.';
  }
};

/** Human-readable message for a GeolocationPositionError code. */
export const describeLocationError = (code: number | undefined, ctx: LocationErrorContext = {}): string => {
  const platform = detectGeoPlatform(ctx.ua, ctx.maxTouchPoints);

  switch (code) {
    case 1: // PERMISSION_DENIED
      if (ctx.native || ctx.standalone) return `Location blocked for this app. ${APP_SETTINGS}`;
      return `Location permission denied. ${SITE_SETTINGS}`;

    case 2: // POSITION_UNAVAILABLE
      if (ctx.permission === 'granted') return unavailableWhileAllowed(platform);
      return 'Location unavailable. Allow location for this site and make sure Location/GPS is ON, then retry.';

    case 3: // TIMEOUT
      return 'Location is taking too long. Move outdoors or turn on Wi-Fi for faster positioning, then retry.';

    default:
      return 'Could not detect location. Check that Location is ON for this device and browser, then retry.';
  }
};

/**
 * Permission state, bounded so a browser without the Permissions API (or one
 * that never resolves) cannot stall the error path.
 */
export const getGeolocationPermission = async (timeoutMs = 400): Promise<GeoPermissionState> => {
  try {
    const permissions = typeof navigator !== 'undefined' ? navigator.permissions : undefined;
    if (!permissions?.query) return 'unknown';
    const query = permissions.query({ name: 'geolocation' as PermissionName }).then(result => result.state);
    const timeout = new Promise<GeoPermissionState>(resolve => setTimeout(() => resolve('unknown'), timeoutMs));
    const state = await Promise.race([query, timeout]);
    return state === 'granted' || state === 'denied' || state === 'prompt' ? state : 'unknown';
  } catch {
    return 'unknown';
  }
};
