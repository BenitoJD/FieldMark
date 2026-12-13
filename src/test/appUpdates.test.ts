import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  compareVersions,
  formatVersion,
  isNewerVersion,
  parseVersion,
  shortBuildId,
} from '../services/updates/version';
import {
  MAX_APK_BYTES,
  normalizeAndroidRelease,
  normalizeReleaseManifest,
} from '../services/updates/manifest';
import {
  getUpdateBlockerCount,
  registerUpdateBlocker,
  resetUpdateBlockersForTests,
  shouldAutoApplyUpdate,
  IDLE_RELOAD_THRESHOLD_MS,
} from '../services/updates/guards';
import {
  checkForUpdates,
  connectionTypeOf,
  resetUpdateStateForTests,
  shouldAutoDownload,
} from '../services/updates/updateStore';

const SHA = 'a'.repeat(64);
const BASE = 'https://hr.example.com';

function androidRelease(overrides: Record<string, unknown> = {}) {
  return {
    versionCode: 7,
    versionName: '1.2.0',
    url: '/downloads/android/gracewood-1.2.0-7.apk',
    sha256: SHA,
    size: 12_345_678,
    notes: 'Fixes check-in',
    mandatory: false,
    minSupportedVersionCode: 1,
    publishedAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetUpdateBlockersForTests();
  resetUpdateStateForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetUpdateBlockersForTests();
});

describe('version comparison', () => {
  it('parses semver with an optional v prefix and prerelease', () => {
    expect(parseVersion('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, prerelease: [] });
    expect(parseVersion('1.2.3-rc.1')).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['rc', '1'],
    });
    expect(parseVersion('1.2')).toBeNull();
    expect(parseVersion('')).toBeNull();
    expect(parseVersion(null)).toBeNull();
  });

  it('orders releases by major, minor and patch', () => {
    expect(compareVersions('1.1.0', '1.0.0')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0);
  });

  it('ranks a prerelease below the matching release', () => {
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0', '1.0.0-rc.1')).toBe(1);
    expect(compareVersions('1.0.0-rc.2', '1.0.0-rc.1')).toBe(1);
    expect(compareVersions('1.0.0-beta', '1.0.0-alpha')).toBe(1);
    expect(compareVersions('1.0.0-rc.1+build.5', '1.0.0-rc.1')).toBe(0);
  });

  it('treats an unparsable version as older (fail safe: no phantom update)', () => {
    expect(compareVersions('garbage', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0', 'garbage')).toBe(1);
    expect(compareVersions('garbage', 'garbage')).toBe(0);
    expect(isNewerVersion('garbage', '1.0.0')).toBe(false);
  });

  it('formats labels and shortened build ids', () => {
    expect(formatVersion('1.1.0')).toBe('v1.1.0');
    expect(formatVersion('1.1.0', 3)).toBe('v1.1.0 (3)');
    expect(shortBuildId('abcdef0123456789')).toBe('abcdef0');
    expect(shortBuildId('dev')).toBe('dev');
  });
});

describe('release manifest validation', () => {
  it('accepts a valid manifest and resolves the APK URL against the API origin', () => {
    const manifest = normalizeReleaseManifest(
      { schema: 1, web: { version: '1.2.0', buildId: 'abc1234' }, android: androidRelease() },
      BASE,
    );
    expect(manifest).not.toBeNull();
    expect(manifest?.web.version).toBe('1.2.0');
    expect(manifest?.android?.url).toBe(
      'https://hr.example.com/downloads/android/gracewood-1.2.0-7.apk',
    );
    expect(manifest?.android?.sha256).toBe(SHA);
    expect(manifest?.android?.mandatory).toBe(false);
  });

  it('rejects a bad checksum, a bad size or a non-http download URL', () => {
    expect(normalizeAndroidRelease(androidRelease({ sha256: 'nope' }), BASE)).toBeNull();
    expect(normalizeAndroidRelease(androidRelease({ size: 0 }), BASE)).toBeNull();
    expect(normalizeAndroidRelease(androidRelease({ size: MAX_APK_BYTES + 1 }), BASE)).toBeNull();
    expect(normalizeAndroidRelease(androidRelease({ url: 'javascript:alert(1)' }), BASE)).toBeNull();
    expect(normalizeAndroidRelease(androidRelease({ versionCode: 0 }), BASE)).toBeNull();
  });

  it('never exposes an android block that failed validation', () => {
    const manifest = normalizeReleaseManifest(
      { schema: 1, web: { version: '1.2.0' }, android: { versionCode: 0 } },
      BASE,
    );
    expect(manifest).toBeNull();
  });

  it('copes with a manifest that has no Android release (web-only deploy)', () => {
    const manifest = normalizeReleaseManifest(
      { schema: 1, web: { version: '1.2.0' }, android: null },
      BASE,
    );
    expect(manifest?.android).toBeNull();
    expect(manifest?.web.version).toBe('1.2.0');
  });
});

describe('automatic reload policy', () => {
  const base = {
    hidden: false,
    route: '#/dashboard',
    idleMs: 0,
    editableFocused: false,
    blockerCount: 0,
  };

  it('always reloads on the login screen (nothing to lose)', () => {
    expect(shouldAutoApplyUpdate({ ...base, route: '#/login' })).toBe(true);
    expect(shouldAutoApplyUpdate({ ...base, route: '' })).toBe(true);
    expect(shouldAutoApplyUpdate({ ...base, route: '/' })).toBe(true);
  });

  it('reloads a hidden tab immediately', () => {
    expect(shouldAutoApplyUpdate({ ...base, hidden: true, idleMs: 0 })).toBe(true);
    expect(
      shouldAutoApplyUpdate({ ...base, hidden: true, editableFocused: true }),
    ).toBe(true);
  });

  it('waits for the app to be idle and unfocused', () => {
    expect(shouldAutoApplyUpdate(base)).toBe(false);
    expect(shouldAutoApplyUpdate({ ...base, idleMs: IDLE_RELOAD_THRESHOLD_MS })).toBe(true);
    expect(
      shouldAutoApplyUpdate({
        ...base,
        idleMs: IDLE_RELOAD_THRESHOLD_MS,
        editableFocused: true,
      }),
    ).toBe(false);
  });

  it('never reloads while a screen holds a blocker', () => {
    const release = registerUpdateBlocker();
    expect(getUpdateBlockerCount()).toBe(1);
    expect(
      shouldAutoApplyUpdate({ ...base, hidden: true, blockerCount: getUpdateBlockerCount() }),
    ).toBe(false);
    release();
    expect(getUpdateBlockerCount()).toBe(0);
    // Releasing twice must not make the counter negative.
    release();
    expect(getUpdateBlockerCount()).toBe(0);
  });
});

describe('update download policy', () => {
  it('downloads small APKs on Wi-Fi or an unknown connection', () => {
    expect(shouldAutoDownload({ connectionType: 'wifi', size: 10_000_000 })).toBe(true);
    expect(shouldAutoDownload({ connectionType: null, size: 10_000_000 })).toBe(true);
  });

  it('never auto-downloads on cellular or an oversized APK', () => {
    expect(shouldAutoDownload({ connectionType: 'cellular', size: 10_000_000 })).toBe(false);
    expect(shouldAutoDownload({ connectionType: '4g', size: 10_000_000 })).toBe(false);
    expect(shouldAutoDownload({ connectionType: 'wifi', size: 200 * 1024 * 1024 })).toBe(false);
    expect(shouldAutoDownload({ connectionType: 'wifi', size: 0 })).toBe(false);
  });

  it('auto-downloads on cellular when the release opts in', () => {
    expect(
      shouldAutoDownload({ connectionType: 'cellular', size: 12_000_000, autoDownloadOnCellular: true }),
    ).toBe(true);
    expect(
      shouldAutoDownload({ connectionType: '5g', size: 12_000_000, autoDownloadOnCellular: true }),
    ).toBe(true);
    // The size ceiling still wins, even with the opt-in.
    expect(
      shouldAutoDownload({ connectionType: 'cellular', size: 200 * 1024 * 1024, autoDownloadOnCellular: true }),
    ).toBe(false);
    // Opt-in does not change Wi-Fi behaviour.
    expect(
      shouldAutoDownload({ connectionType: 'wifi', size: 12_000_000, autoDownloadOnCellular: true }),
    ).toBe(true);
  });

  it('defaults to Wi-Fi-only when the release omits the cellular flag', () => {
    expect(shouldAutoDownload({ connectionType: 'cellular', size: 12_000_000 })).toBe(false);
  });

  it('does not mistake a quality estimate for a cellular transport', () => {
    // Chromium reports effectiveType "4g" on Wi-Fi too; only NetworkInformation
    // .type describes the actual transport.
    expect(connectionTypeOf({ effectiveType: '4g' })).toBeNull();
    expect(connectionTypeOf({ type: 'wifi', effectiveType: '4g' })).toBe('wifi');
    expect(connectionTypeOf({ type: 'cellular' })).toBe('cellular');
    expect(connectionTypeOf(null)).toBeNull();
    expect(
      shouldAutoDownload({
        connectionType: connectionTypeOf({ effectiveType: '4g' }),
        size: 12_000_000,
      }),
    ).toBe(true);
  });
});

describe('update store', () => {
  it('detects a newer web release and records the check time', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ schema: 1, web: { version: '9.9.9', buildId: 'abc' }, android: null }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );

    const state = await checkForUpdates({ force: true });
    expect(state.checking).toBe(false);
    expect(state.error).toBeNull();
    expect(state.web.latestVersion).toBe('9.9.9');
    expect(state.web.updateAvailable).toBe(true);
    expect(state.checkedAt).toBeGreaterThan(0);
    expect(localStorage.getItem('gw-update-checked-at')).toBeTruthy();
  });

  it('surfaces a broken manifest as an error instead of pretending there is an update', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ nope: true }), { status: 200 })),
    );

    const state = await checkForUpdates({ force: true });
    expect(state.checking).toBe(false);
    expect(state.error).toMatch(/invalid|malformed/i);
    expect(state.web.updateAvailable).toBe(false);
  });

  it('reports an HTTP failure without throwing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const state = await checkForUpdates({ force: true });
    expect(state.error).toMatch(/503/);
  });
});
