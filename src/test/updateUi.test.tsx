import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { UpdateContextValue } from '../context/UpdateContext';

const contextRef = vi.hoisted(() => ({ current: null as unknown as UpdateContextValue }));

vi.mock('../context/UpdateContext', () => ({
  useAppUpdateContext: () => contextRef.current,
}));

import { AppUpdatesCard } from '../components/updates/AppUpdatesCard';
import { PWAUpdateBanner } from '../components/PWAUpdateBanner';

function makeContext(overrides: Partial<UpdateContextValue> = {}): UpdateContextValue {
  const native = {
    supported: false,
    phase: 'unsupported' as const,
    currentVersionCode: null,
    currentVersionName: null,
    release: null,
    updateAvailable: false,
    mandatory: false,
    progress: 0,
    bytes: 0,
    totalBytes: 0,
    downloadedPath: null,
    canInstall: false,
    error: null,
    errorKind: null,
  };
  return {
    web: {
      needRefresh: false,
      offlineReady: false,
      isUpdating: false,
      applyUpdate: vi.fn(),
      dismiss: vi.fn(),
    },
    native,
    state: {
      checking: false,
      checkedAt: Date.now(),
      error: null,
      web: {
        currentVersion: '1.1.0',
        currentBuildId: 'abcdef0123456789',
        latestVersion: '1.1.0',
        latestBuildId: 'abcdef0123456789',
        updateAvailable: false,
      },
      native,
    },
    checkNow: vi.fn(async () => {}),
    downloadNative: vi.fn(async () => {}),
    installNative: vi.fn(async () => {}),
    openInstallSettings: vi.fn(async () => {}),
    refreshPermission: vi.fn(async () => {}),
    ...overrides,
  };
}

function nativeRelease() {
  return {
    versionCode: 2,
    versionName: '1.1.0',
    url: 'https://hr.example.com/downloads/android/gracewood-hr-1.1.0-2.apk',
    sha256: 'd'.repeat(64),
    size: 15_000_000,
    notes: 'Fixes check-in',
    mandatory: false,
    minSupportedVersionCode: 1,
    autoDownloadOnCellular: false,
    publishedAt: null,
  };
}

describe('AppUpdatesCard', () => {
  it('shows the installed and published versions on the web', () => {
    contextRef.current = makeContext();
    render(<AppUpdatesCard />);
    expect(screen.getByText('App Updates')).toBeInTheDocument();
    // Installed + published are both 1.1.0.
    expect(screen.getAllByText('v1.1.0')).toHaveLength(2);
    expect(screen.getByText('abcdef0')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /check now/i })).toBeInTheDocument();
  });

  it('reports the installer step instead of a stale "latest version"', () => {
    const base = makeContext();
    contextRef.current = makeContext({
      native: {
        ...base.native,
        supported: true,
        phase: 'installing',
        release: nativeRelease(),
        updateAvailable: true,
        downloadedPath: '/data/updates/app.apk',
      },
    });
    render(<AppUpdatesCard />);
    expect(screen.getByText(/installing update/i)).toBeInTheDocument();
    expect(screen.queryByText(/latest version/i)).not.toBeInTheDocument();
  });

  it('offers the one-tap install when an APK is downloaded', () => {
    const base = makeContext();
    contextRef.current = makeContext({
      native: {
        ...base.native,
        supported: true,
        phase: 'ready',
        canInstall: true,
        currentVersionCode: 1,
        currentVersionName: '1.0.0',
        release: nativeRelease(),
        updateAvailable: true,
        downloadedPath: '/data/updates/app.apk',
      },
    });
    render(<AppUpdatesCard />);
    expect(screen.getByText(/Android 1\.1\.0 \(2\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /install update/i })).toBeInTheDocument();
  });
});

describe('PWAUpdateBanner', () => {
  it('renders nothing when there is nothing to report', () => {
    contextRef.current = makeContext();
    const { container } = render(<PWAUpdateBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('prompts for a downloaded Android update and installs on tap', () => {
    const base = makeContext();
    const installNative = vi.fn(async () => {});
    contextRef.current = makeContext({
      installNative,
      native: {
        ...base.native,
        supported: true,
        phase: 'ready',
        canInstall: true,
        currentVersionCode: 1,
        release: nativeRelease(),
        updateAvailable: true,
        bytes: 15_000_000,
        downloadedPath: '/data/updates/app.apk',
      },
    });
    render(<PWAUpdateBanner />);
    expect(screen.getByText(/update ready to install/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^install$/i }));
    expect(installNative).toHaveBeenCalledTimes(1);
  });

  it('shows the installer step instead of the offline notice', () => {
    const base = makeContext();
    contextRef.current = makeContext({
      web: { ...base.web, offlineReady: true },
      native: {
        ...base.native,
        supported: true,
        phase: 'installing',
        release: nativeRelease(),
        updateAvailable: true,
      },
    });
    render(<PWAUpdateBanner />);
    expect(screen.getByText(/installing update/i)).toBeInTheDocument();
    expect(screen.queryByText(/ready for offline use/i)).not.toBeInTheDocument();
  });

  it('surfaces a cancelled install and keeps the retry action', () => {
    const base = makeContext();
    contextRef.current = makeContext({
      native: {
        ...base.native,
        supported: true,
        phase: 'ready',
        canInstall: true,
        release: nativeRelease(),
        updateAvailable: true,
        error: 'The install was cancelled. Tap Install to try again.',
        errorKind: 'install',
      },
    });
    render(<PWAUpdateBanner />);
    expect(screen.getByText(/install was cancelled/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^install$/i })).toBeInTheDocument();
  });

  it('does not offer a pointless retry when the signing key does not match', () => {
    const base = makeContext();
    contextRef.current = makeContext({
      native: {
        ...base.native,
        supported: true,
        phase: 'error',
        release: nativeRelease(),
        updateAvailable: true,
        error: 'Android rejected this update because it is signed with a different key.',
        errorKind: 'install',
      },
    });
    render(<PWAUpdateBanner />);
    expect(screen.getByText(/could not be installed/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
  });

  it('shows the manual update escape hatch for a web build', () => {
    const applyUpdate = vi.fn();
    const base = makeContext();
    contextRef.current = makeContext({
      web: { ...base.web, needRefresh: true, applyUpdate },
    });
    render(<PWAUpdateBanner />);
    fireEvent.click(screen.getByRole('button', { name: /update now/i }));
    expect(applyUpdate).toHaveBeenCalledTimes(1);
  });
});
