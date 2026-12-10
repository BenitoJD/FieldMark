
import { useState, useCallback, useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { OFFICE_LOCATIONS } from '../../constants';
import { hrService } from '../../services/hrService';
import { OfficeLocation } from '../../types';
import { LocationFailure } from '../../utils/attendanceUtils';
import { collectLocationDiagnostics } from '../../utils/locationDiagnostics';
import { describeLocationError, getGeolocationPermission } from '../../utils/locationErrors';

/**
 * Geolocation hook for attendance check-in/check-out (browser, PWA and the
 * Capacitor WebView).
 *
 * Location labels are resolved entirely on-device: inside a configured office
 * geofence the label is the office name, otherwise a privacy-safe
 * "lat, lng (±accuracy m)" string. No third-party reverse-geocoding service is
 * contacted (privacy, and the check-in must work offline).
 *
 * - Requires HTTPS (or localhost for dev).
 * - PWAs installed via "Add to Home Screen" run in a separate browser context;
 *   permission granted in the browser does NOT carry over — users must grant
 *   again when the PWA prompts.
 * - On Android, location must be enabled at OS level (Settings > Location > On)
 *   AND allowed for the browser (Settings > Apps > Chrome/PWA > Permissions > Location).
 * - On iOS, Settings > Privacy > Location Services > Safari Websites (or PWA name).
 * - If `enableHighAccuracy: true` fails (no GPS / indoors), we automatically
 *   retry with `enableHighAccuracy: false` for network-based location.
 */

/**
 * Error copy depends on WHY the provider failed: a granted permission that
 * still returns no fix needs a different instruction from a blocked one.
 */
const describeFailure = async (err: any): Promise<string> => {
  try {
    return describeLocationError(err?.code, {
      permission: await getGeolocationPermission(),
      ua: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      maxTouchPoints: typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0,
      standalone: !!window.matchMedia?.('(display-mode: standalone)')?.matches,
      native: Capacitor.isNativePlatform(),
    });
  } catch {
    // Never let the explanation itself swallow the failure state.
    return 'Could not detect location. Check that Location is ON for this device and browser, then retry.';
  }
};

const getLocationFailure = (err: any): LocationFailure => {
  switch (err?.code) {
    case 1: return 'denied';
    case 2: return 'unavailable';
    case 3: return 'timeout';
    default: return 'unknown';
  }
};

export const useGeoLocation = () => {
  const [location, setLocation] = useState<{ lat: number; lng: number; address: string } | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<LocationFailure | null>(null);
  const [diagnostics, setDiagnostics] = useState<string | null>(null);
  const [geoFences, setGeoFences] = useState<OfficeLocation[]>(OFFICE_LOCATIONS);
  const watchIdRef = useRef<number | null>(null);

  useEffect(() => {
    const loadConfig = async () => {
      try {
        const config = await hrService.getConfig();
        if (config.officeLocations && config.officeLocations.length > 0) {
          setGeoFences(config.officeLocations);
        }
      } catch (e) {
        // Fallback to constants is already set
      }
    };
    loadConfig();
  }, []);

  const matchOffice = (lat: number, lng: number, fences: OfficeLocation[]): string | null => {
    for (const office of fences) {
      const latDiff = Math.abs(office.lat - lat);
      const lngDiff = Math.abs(office.lng - lng);
      if (latDiff < 0.005 && lngDiff < 0.005) {
        return office.name;
      }
    }
    return null;
  };

  /**
   * Human-readable location label, resolved WITHOUT any network call:
   *   - inside a configured office geofence -> the office name,
   *   - otherwise -> "23.8103, 90.4125 (±25 m)" (coordinates + GPS accuracy).
   * The label is stored as the attendance record's location text.
   */
  const resolveAddress = (lat: number, lng: number, accuracy: number, fences: OfficeLocation[]): string => {
    const officeName = matchOffice(lat, lng, fences);
    if (officeName) return officeName;

    const coords = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    const accuracyM = Number.isFinite(accuracy) && accuracy > 0 ? Math.round(accuracy) : null;
    return accuracyM === null ? coords : `${coords} (±${accuracyM} m)`;
  };

  const getPosition = (options: PositionOptions): Promise<GeolocationPosition> =>
    new Promise<GeolocationPosition>((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, options);
    });

  const detectLocation = useCallback(async (force: boolean = false) => {
    setIsLocating(true);
    setError(null);
    setFailure(null);
    setDiagnostics(null);

    try {
      if (!navigator.geolocation) {
        setError('Geolocation is not supported by this browser. Please use Chrome, Safari, or Firefox.');
        setFailure('unsupported');
        setDiagnostics(await collectLocationDiagnostics());
        setIsLocating(false);
        return;
      }

      let pos: GeolocationPosition;
      try {
        // High accuracy first (GPS)
        pos = await getPosition({
          enableHighAccuracy: true,
          timeout: 30000,
          maximumAge: force ? 0 : 60000,
        });
      } catch (highAccErr: any) {
        // Retry with network-based location on timeout / unavailable
        if (highAccErr?.code === 2 || highAccErr?.code === 3) {
          pos = await getPosition({
            enableHighAccuracy: false,
            timeout: 20000,
            maximumAge: force ? 0 : 60000,
          });
        } else {
          throw highAccErr;
        }
      }

      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const address = resolveAddress(lat, lng, pos.coords.accuracy, geoFences);
      setLocation({ lat, lng, address });
    } catch (err: any) {
      const failureKind = getLocationFailure(err);
      const message = await describeFailure(err);
      // A user declining the permission prompt is an expected path, not an app
      // error — keep it out of the error-level console stream.
      if (failureKind === 'denied' || failureKind === 'unsupported') {
        console.warn('Geolocation unavailable:', message);
      } else {
        console.error('Geolocation detection failed:', err);
      }
      setError(message);
      setFailure(failureKind);
      setDiagnostics(await collectLocationDiagnostics(err));
    } finally {
      setIsLocating(false);
    }
  }, [geoFences]);

  const watchLocation = useCallback(async () => {
    if (watchIdRef.current !== null) return;
    if (!navigator.geolocation) {
      setError('Geolocation is not supported by this browser.');
      return;
    }

    watchIdRef.current = navigator.geolocation.watchPosition(
      pos => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        setLocation({ lat, lng, address: resolveAddress(lat, lng, pos.coords.accuracy, geoFences) });
      },
      () => {
        console.warn('Geolocation watch error');
        setError('Location watch error.');
      },
      { enableHighAccuracy: true }
    );
  }, [geoFences]);

  const clearWatch = useCallback(async () => {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }, []);

  return { location, isLocating, error, failure, diagnostics, detectLocation, watchLocation, clearWatch };
};
