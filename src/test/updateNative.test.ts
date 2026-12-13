import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
  listeners: {} as Record<string, (data: { status: number; message: string }) => void>,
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
import type { InstallStatusEvent } from '../services/updates/native';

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
  nativeMock.listeners = {};
  nativeMock.addListener.mockImplementation(
    async (eventName: string, listener: (data: InstallStatusEvent) => void) => {
      nativeMock.listeners[eventName] = listener;
      return { remove: vi.fn() };
    },
  );
  nativeMock.openInstallSettings.mockResolvedValue(undefined);
});

afterEach(() => {
  resetUpdateStateForTests();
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

  it('recovers when the system installer reports a cancellation', async () => {
    nativeMock.check.mockResolvedValue(nativeCheck());
    nativeMock.download.mockResolvedValue({ path: '/data/updates/app.apk', bytes: 1 });
    nativeMock.install.mockResolvedValue({ launched: true });

    await checkForUpdates({ force: true });
    await downloadNativeUpdate();
    await installNativeUpdate();
    expect(getUpdateState().native.phase).toBe('installing');

    // This is exactly what the plugin broadcasts when the user taps Cancel
    // (the WebView itself never sees a visibility change for the dialog).
    nativeMock.listeners.installStatus?.({
      status: 3,
      message: 'INSTALL_FAILED_ABORTED: User rejected permissions',
    });

    const state = getUpdateState().native;
    expect(state.phase).toBe('ready');
    expect(state.errorKind).toBe('install');
    expect(state.error).toMatch(/cancelled/i);
    expect(state.downloadedPath).toBe('/data/updates/app.apk');
  });

  it('treats a signing-key mismatch as a hard, actionable failure', async () => {
    nativeMock.check.mockResolvedValue(nativeCheck());
    nativeMock.download.mockResolvedValue({ path: '/data/updates/app.apk', bytes: 1 });
    nativeMock.install.mockRejectedValue(
      Object.assign(
        new Error(
          'Android rejected this update because it is signed with a different key than the installed app.',
        ),
        { code: 'SIGNATURE_MISMATCH' },
      ),
    );

    await checkForUpdates({ force: true });
    await downloadNativeUpdate();
    await installNativeUpdate();

    const state = getUpdateState().native;
    expect(state.phase).toBe('error');
    expect(state.errorKind).toBe('install');
    expect(state.error).toMatch(/different key/i);
    expect(state.error).toMatch(/uninstall/i);
  });

  it('maps an incompatible installer status to the reinstall guidance', async () => {
    nativeMock.check.mockResolvedValue(nativeCheck());
    nativeMock.download.mockResolvedValue({ path: '/data/updates/app.apk', bytes: 1 });
    nativeMock.install.mockResolvedValue({ launched: true });

    await checkForUpdates({ force: true });
    await downloadNativeUpdate();
    await installNativeUpdate();

    nativeMock.listeners.installStatus?.({
      status: 7,
      message: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match',
    });

    const state = getUpdateState().native;
    expect(state.phase).toBe('error');
    expect(state.errorKind).toBe('install');
    expect(state.error).toMatch(/different key/i);
  });

  it('re-checks the installed version if the installer never reports back', async () => {
    vi.useFakeTimers();
    try {
      nativeMock.check.mockResolvedValue(nativeCheck());
      nativeMock.download.mockResolvedValue({ path: '/data/updates/app.apk', bytes: 1 });
      nativeMock.install.mockResolvedValue({ launched: true });

      await checkForUpdates({ force: true });
      await downloadNativeUpdate();
      await installNativeUpdate();
      expect(getUpdateState().native.phase).toBe('installing');

      await vi.advanceTimersByTimeAsync(90_000);

      const state = getUpdateState().native;
      expect(state.phase).toBe('ready');
      expect(state.error).toMatch(/did not complete/i);
    } finally {
      vi.useRealTimers();
    }
  });
});
