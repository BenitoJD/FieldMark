import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  detectGeoPlatform,
  describeLocationError,
  getGeolocationPermission,
} from '../utils/locationErrors';

const UA = {
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

const granted = (ua: string, extra: Record<string, unknown> = {}) =>
  describeLocationError(2, { permission: 'granted', ua, ...extra });

describe('detectGeoPlatform', () => {
  it('maps each user agent to its platform', () => {
    expect(detectGeoPlatform(UA.android)).toBe('android');
    expect(detectGeoPlatform(UA.iphone)).toBe('ios');
    expect(detectGeoPlatform(UA.mac)).toBe('macos');
    expect(detectGeoPlatform(UA.windows)).toBe('windows');
    expect(detectGeoPlatform(UA.linux)).toBe('linux');
    expect(detectGeoPlatform('')).toBe('other');
  });

  it('treats an iPad that reports a Macintosh user agent as iOS', () => {
    expect(detectGeoPlatform(UA.mac, 5)).toBe('ios');
    expect(detectGeoPlatform(UA.mac, 0)).toBe('macos');
  });
});

describe('describeLocationError — position unavailable (code 2)', () => {
  it('sends a Mac user to Location Services, not to "turn GPS on"', () => {
    const message = granted(UA.mac);
    expect(message).toContain('Location Services');
    expect(message).toContain('this browser is allowed');
    expect(message).not.toMatch(/airplane/i);
  });

  it('sends a Windows user to the Location privacy setting', () => {
    expect(granted(UA.windows)).toContain('Privacy & security > Location');
  });

  it('explains that Android needs Location Accuracy when the permission is already granted', () => {
    const message = granted(UA.android);
    expect(message).toContain('Location Accuracy');
    expect(message).toContain('access is allowed');
  });

  it('asks iOS users for Precise Location', () => {
    expect(granted(UA.iphone)).toContain('Precise Location');
  });

  it('still asks for access when the permission was never granted', () => {
    const message = describeLocationError(2, { permission: 'prompt', ua: UA.android });
    expect(message).toContain('Location unavailable');
    expect(message).toContain('Allow location for this site');
    expect(message).not.toContain('Location Accuracy');
  });
});

describe('describeLocationError — other codes', () => {
  it('uses installed-app wording when the permission is denied inside an app', () => {
    expect(describeLocationError(1, { ua: UA.android, native: true })).toContain('this app');
    expect(describeLocationError(1, { ua: UA.android, standalone: true })).toContain('this app');
  });

  it('uses browser wording for a denied site permission', () => {
    const message = describeLocationError(1, { ua: UA.android });
    expect(message).toContain('Location permission denied');
    expect(message).toContain('address bar');
    expect(message).not.toContain('this app');
  });

  it('explains timeouts and unknown failures', () => {
    expect(describeLocationError(3, { ua: UA.android })).toContain('taking too long');
    expect(describeLocationError(undefined, { ua: UA.android })).toContain('Could not detect location');
  });
});

describe('getGeolocationPermission', () => {
  const original = navigator.permissions;

  afterEach(() => {
    Object.defineProperty(navigator, 'permissions', { value: original, configurable: true });
    vi.restoreAllMocks();
  });

  it('returns the browser permission state', async () => {
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: vi.fn().mockResolvedValue({ state: 'granted' }) },
    });
    await expect(getGeolocationPermission()).resolves.toBe('granted');
  });

  it('reports unknown when the Permissions API is missing', async () => {
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: undefined });
    await expect(getGeolocationPermission()).resolves.toBe('unknown');
  });

  it('reports unknown instead of hanging when the query never settles', async () => {
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: vi.fn().mockReturnValue(new Promise(() => {})) },
    });
    await expect(getGeolocationPermission(10)).resolves.toBe('unknown');
  });

  it('reports unknown when the query rejects', async () => {
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: vi.fn().mockRejectedValue(new Error('unsupported')) },
    });
    await expect(getGeolocationPermission()).resolves.toBe('unknown');
  });
});
