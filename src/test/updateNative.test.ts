import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Android update channel only activates on a native platform, so
 * @capacitor/core is mocked to behave like an Android WebView. This exercises
 * the whole native state machine (check → download → ready → install) without
 * a device.
 */
const nativeMock = vi.hoisted(() => ({
  getInfo: vi.fn(),
  check: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
  cancelDownload: vi.fn(),
  openInstallSettings: vi.fn(),
  addListener: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
  },
  registerPlugin: () => nativeMock,
}));

import {
  checkForUpdates,
  downloadNativeUpdate,
  getUpdateState,
  installNativeUpdate,
  refreshInstallPermission,
  resetUpdateStateForTests,
} from '../services/updates/updateStore';

const SHA = 'c'.repeat(64);

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    schema: 1,
    web: { version: '1.1.0', buildId: 'abc1234', builtAt: null },
    android: {
      versionCode: 2,
      versionName: '1.1.0',
      url: '/downloads/android/gracewood-hr-1.1.0-2.apk',
      sha256: SHA,
      size: 15_000_000,
      notes: 'Fixes check-in',
      mandatory: false,
      minSupportedVersionCode: 1,
      publishedAt: null,
      ...overrides,
    },
  };
}

function nativeCheck(manifestValue = manifest(), versionCode = 1) {
  return {
    versionCode,
    versionName: '1.0.0',
    packageName: 'com.gracewood.industry',
    canInstall: true,
    manifest: manifestValue,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetUpdateStateForTests();
  vi.clearAllMocks();
  nativeMock.getInfo.mockResolvedValue({
    versionCode: 1,
    versionName: '1.0.0',
    packageName: 'com.gracewood.industry',
    canInstall: true,
  });
  nativeMock.addListener.mockResolvedValue({ remove: vi.fn() });
  nativeMock.openInstallSettings.mockResolvedValue(undefined);
});

describe('native update channel', () => {
  it('checks through the native plugin (no CORS-prone browser fetch)', async () => {
    nativeMock.check.mockResolvedValue(nativeCheck());

    const state = await checkForUpdates({ force: true });
    expect(nativeMock.check).toHaveBeenCalledTimes(1);
    expect(state.native.supported).toBe(true);
    expect(state.native.updateAvailable).toBe(true);
    expect(state.native.release?.versionCode).toBe(2);
    expect(state.native.phase).toBe('available');
    expect(state.native.currentVersionCode).toBe(1);
  });

  it('does not offer an update when the installed build is current', async () => {
    nativeMock.check.mockResolvedValue(nativeCheck(manifest(), 2));
    const state = await checkForUpdates({ force: true });
    expect(state.native.updateAvailable).toBe(false);
    expect(state.native.release).toBeNull();
    expect(state.native.phase).toBe('idle');
  });

  it('marks a mandatory update when the installed build is below the minimum', async () => {
    nativeMock.check.mockResolvedValue(nativeCheck(manifest({ minSupportedVersionCode: 3 }), 1));
    const state = await checkForUpdates({ force: true });
    expect(state.native.mandatory).toBe(true);
  });

  it('downloads, becomes ready, then installs', async () => {
    nativeMock.check.mockResolvedValue(nativeCheck());
    nativeMock.download.mockResolvedValue({ path: '/data/updates/app.apk', bytes: 15_000_000 });
    nativeMock.install.mockResolvedValue({ launched: true });

    await checkForUpdates({ force: true });
    await downloadNativeUpdate();
    expect(getUpdateState().native.phase).toBe('ready');
    expect(getUpdateState().native.progress).toBe(100);
    expect(nativeMock.download).toHaveBeenCalledWith(
      expect.objectContaining({
        url: expect.stringMatching(
          /^https?:\/\/.+\/downloads\/android\/gracewood-hr-1\.1\.0-2\.apk$/,
        ),
        sha256: SHA,
        size: 15_000_000,
      }),
    );

    await installNativeUpdate();
    expect(nativeMock.install).toHaveBeenCalledWith({ path: '/data/updates/app.apk' });
    expect(getUpdateState().native.phase).toBe('installing');
  });

  it('asks for the install permission when the OS blocks unknown apps', async () => {
    nativeMock.check.mockResolvedValue(nativeCheck());
    nativeMock.download.mockResolvedValue({ path: '/data/updates/app.apk', bytes: 1 });
    await checkForUpdates({ force: true });
    await downloadNativeUpdate();

    // The permission was revoked between the check and the install tap.
    nativeMock.getInfo.mockResolvedValue({
      versionCode: 1,
      versionName: '1.0.0',
      packageName: 'com.gracewood.industry',
      canInstall: false,
    });
    await refreshInstallPermission();
    await installNativeUpdate();

    expect(nativeMock.openInstallSettings).toHaveBeenCalled();
    expect(nativeMock.install).not.toHaveBeenCalled();
    expect(getUpdateState().native.error).toMatch(/Install unknown apps/i);
  });

  it('recovers when the user cancels the system installer', async () => {
    nativeMock.check.mockResolvedValue(nativeCheck());
    nativeMock.download.mockResolvedValue({ path: '/data/updates/app.apk', bytes: 1 });
    nativeMock.install.mockResolvedValue({ launched: true });
    await checkForUpdates({ force: true });
    await downloadNativeUpdate();
    await installNativeUpdate();
    expect(getUpdateState().native.phase).toBe('installing');

    // Still the same versionCode when the app comes back to the foreground.
    await refreshInstallPermission();
    expect(getUpdateState().native.phase).toBe('ready');
    expect(getUpdateState().native.error).toMatch(/did not complete/i);
  });

  it('drops the native channel when the installed APK predates the plugin', async () => {
    nativeMock.check.mockRejectedValue(new Error('"AppUpdater" plugin is not implemented on android'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 503 })),
    );

    const state = await checkForUpdates({ force: true });
    expect(state.native.supported).toBe(false);
    expect(state.native.phase).toBe('unsupported');
    vi.unstubAllGlobals();
  });
});
