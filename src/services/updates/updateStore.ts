/**
 * Update state machine (framework-agnostic; the React layer just subscribes).
 *
 * Two update channels are reconciled from one release manifest:
 *
 *   web    — a new bundle is already downloaded by the service worker; the
 *            page only has to reload (see useServiceWorker).
 *   native — an installed Android APK is behind the published one. The APK is
 *            downloaded, SHA-256 verified and handed to the system installer.
 *
 * Nothing here runs on its own: the provider starts the monitor, and every
 * check is throttled so a resumed phone does not hammer the server.
 */
import { getApiBaseUrl } from '../api';
import {
  fetchReleaseManifest,
  normalizeReleaseManifest,
  RELEASE_MANIFEST_PATH,
} from './manifest';
import type { AndroidReleaseInfo, ReleaseManifest } from './types';
import {
  AppUpdater,
  isNativeUpdaterAvailable,
  isPluginMissingError,
  type NativeUpdateCheckResult,
} from './native';
import {
  APP_BUILD_ID,
  APP_VERSION,
  APP_VERSION_CODE,
  isNewerVersion,
} from './version';

const LAST_CHECK_KEY = 'gw-update-checked-at';
const MIN_CHECK_INTERVAL_MS = 60 * 1000;
const VISIBLE_CHECK_THROTTLE_MS = 30 * 60 * 1000;
const BACKGROUND_REFRESH_MS = 6 * 60 * 60 * 1000;
const MAX_AUTO_DOWNLOAD_BYTES = 80 * 1024 * 1024;

export type NativeUpdatePhase =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'error';

export interface WebUpdateState {
  currentVersion: string;
  currentBuildId: string;
  latestVersion: string | null;
  latestBuildId: string | null;
  updateAvailable: boolean;
}

export interface NativeUpdateState {
  supported: boolean;
  phase: NativeUpdatePhase;
  currentVersionCode: number | null;
  currentVersionName: string | null;
  release: AndroidReleaseInfo | null;
  updateAvailable: boolean;
  mandatory: boolean;
  progress: number;
  bytes: number;
  totalBytes: number;
  downloadedPath: string | null;
  canInstall: boolean;
  error: string | null;
}

export interface UpdateState {
  checking: boolean;
  checkedAt: number | null;
  error: string | null;
  web: WebUpdateState;
  native: NativeUpdateState;
}

function readPersistedCheckTime(): number | null {
  try {
    const raw = localStorage.getItem(LAST_CHECK_KEY);
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function persistCheckTime(value: number): void {
  try {
    localStorage.setItem(LAST_CHECK_KEY, String(value));
  } catch {
    /* private mode — throttling just falls back to the in-memory value */
  }
}

function initialState(): UpdateState {
  const supported = isNativeUpdaterAvailable();
  return {
    checking: false,
    checkedAt: readPersistedCheckTime(),
    error: null,
    web: {
      currentVersion: APP_VERSION,
      currentBuildId: APP_BUILD_ID,
      latestVersion: null,
      latestBuildId: null,
      updateAvailable: false,
    },
    native: {
      supported,
      phase: supported ? 'idle' : 'unsupported',
      // The Android code is only meaningful when the native updater exists;
      // showing it on the web would label a browser build with an APK code.
      currentVersionCode: supported && APP_VERSION_CODE > 0 ? APP_VERSION_CODE : null,
      currentVersionName: APP_VERSION,
      release: null,
      updateAvailable: false,
      mandatory: false,
      progress: 0,
      bytes: 0,
      totalBytes: 0,
      downloadedPath: null,
      canInstall: false,
      error: null,
    },
  };
}

let state: UpdateState = initialState();
const listeners = new Set<() => void>();

export function getUpdateState(): UpdateState {
  return state;
}

export function subscribeUpdates(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setState(next: UpdateState): void {
  state = next;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* never let a UI listener break the update flow */
    }
  }
}

function patch(patchFn: (current: UpdateState) => UpdateState): void {
  setState(patchFn(state));
}

function apiBase(): string {
  return (
    getApiBaseUrl() ||
    (typeof window !== 'undefined' ? window.location.origin : '')
  );
}

export function manifestUrl(): string {
  return new URL(RELEASE_MANIFEST_PATH, apiBase() || 'http://127.0.0.1').toString();
}

function describeError(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message?: unknown }).message ?? '');
    if (message) return message;
  }
  return 'Could not check for updates.';
}

/**
 * Auto-download policy: never burn mobile data on a large APK without asking.
 * Wi-Fi (or an unknown connection) downloads in the background. Cellular also
 * downloads when the release opts in via `autoDownloadOnCellular`; otherwise
 * the user can press "Download" on cellular.
 */
export function shouldAutoDownload(input: {
  connectionType?: string | null;
  size: number;
  autoDownloadOnCellular?: boolean;
}): boolean {
  if (!Number.isFinite(input.size) || input.size <= 0) return false;
  if (input.size > MAX_AUTO_DOWNLOAD_BYTES) return false;
  const type = (input.connectionType ?? '').toLowerCase();
  if (type === 'cellular' || type === '2g' || type === '3g' || type === '4g' || type === '5g') {
    return input.autoDownloadOnCellular === true;
  }
  return true;
}

function currentConnectionType(): string | null {
  const connection = (navigator as unknown as {
    connection?: { type?: string; effectiveType?: string };
  }).connection;
  return connection?.type ?? connection?.effectiveType ?? null;
}

interface CheckOptions {
  /** Ignore the 60 s de-duplication window (the "Check now" button). */
  force?: boolean;
  /** Start downloading an available native update (background checks). */
  autoDownload?: boolean;
}

let inFlightCheck: Promise<UpdateState> | null = null;

/** Refresh the release manifest and reconcile both update channels. */
export async function checkForUpdates(options: CheckOptions = {}): Promise<UpdateState> {
  if (inFlightCheck) return inFlightCheck;

  const now = Date.now();
  if (
    !options.force &&
    state.checkedAt !== null &&
    now - state.checkedAt < MIN_CHECK_INTERVAL_MS
  ) {
    return state;
  }

  inFlightCheck = runCheck(options).finally(() => {
    inFlightCheck = null;
  });
  return inFlightCheck;
}

async function runCheck(options: CheckOptions): Promise<UpdateState> {
  patch(current => ({ ...current, checking: true, error: null }));

  let manifest: ReleaseManifest | null = null;
  let nativeInfo: NativeUpdateCheckResult | null = null;
  let nativeSupported = state.native.supported;

  try {
    if (nativeSupported) {
      try {
        nativeInfo = await AppUpdater.check({ manifestUrl: manifestUrl() });
        manifest = normalizeReleaseManifest(nativeInfo.manifest, apiBase());
        if (!manifest) {
          throw new Error('The server returned an invalid release manifest.');
        }
      } catch (error) {
        if (isPluginMissingError(error)) {
          // An APK installed before the updater existed: everything still
          // works, it just cannot self-update until it is reinstalled once.
          nativeSupported = false;
        } else {
          throw error;
        }
      }
    }

    if (!manifest) {
      manifest = await fetchReleaseManifest({ baseUrl: apiBase() });
    }
  } catch (error) {
    const checkedAt = Date.now();
    persistCheckTime(checkedAt);
    patch(current => ({
      ...current,
      checking: false,
      checkedAt,
      error: describeError(error),
      native: {
        ...current.native,
        // A plugin-less APK (installed before the updater shipped) must not
        // show updater controls it cannot honour.
        supported: nativeSupported,
        phase: nativeSupported
          ? current.native.phase === 'checking'
            ? 'error'
            : current.native.phase
          : 'unsupported',
      },
    }));
    return state;
  }

  const webUpdateAvailable = isNewerVersion(manifest.web.version, APP_VERSION);

  const currentCode = nativeInfo?.versionCode ?? state.native.currentVersionCode;
  const release = manifest.android;
  const nativeUpdateAvailable = Boolean(
    nativeSupported &&
      release &&
      currentCode !== null &&
      currentCode > 0 &&
      release.versionCode > currentCode,
  );
  const mandatory = Boolean(
    nativeUpdateAvailable &&
      release &&
      (release.mandatory ||
        (release.minSupportedVersionCode !== null &&
          currentCode !== null &&
          currentCode < release.minSupportedVersionCode)),
  );

  const checkedAt = Date.now();
  persistCheckTime(checkedAt);

  patch(current => ({
    ...current,
    checking: false,
    checkedAt,
    error: null,
    web: {
      ...current.web,
      currentVersion: APP_VERSION,
      currentBuildId: APP_BUILD_ID,
      latestVersion: manifest.web.version,
      latestBuildId: manifest.web.buildId,
      updateAvailable: webUpdateAvailable,
    },
    native: {
      ...current.native,
      supported: nativeSupported,
      // Preserve an in-flight download or a downloaded file; otherwise move
      // between available/idle based on what the manifest says.
      phase: !nativeSupported
        ? 'unsupported'
        : nativeUpdateAvailable
          ? current.native.phase === 'downloading' ||
            current.native.phase === 'ready' ||
            current.native.phase === 'installing'
            ? current.native.phase
            : current.native.downloadedPath
              ? 'ready'
              : 'available'
          : 'idle',
      currentVersionCode: currentCode ?? current.native.currentVersionCode,
      currentVersionName: nativeInfo?.versionName ?? current.native.currentVersionName,
      canInstall: nativeInfo?.canInstall ?? current.native.canInstall,
      release: nativeUpdateAvailable ? release : null,
      updateAvailable: nativeUpdateAvailable,
      mandatory,
      totalBytes: release?.size ?? current.native.totalBytes,
      downloadedPath: nativeUpdateAvailable ? current.native.downloadedPath : null,
      error: null,
    },
  }));

  // Background check found an APK: fetch it now so the user only has to tap
  // "Install" (the system installer itself always requires a tap).
  if (
    options.autoDownload &&
    nativeUpdateAvailable &&
    state.native.phase === 'available' &&
    shouldAutoDownload({
      connectionType: currentConnectionType(),
      size: release?.size ?? 0,
      autoDownloadOnCellular: release?.autoDownloadOnCellular ?? false,
    })
  ) {
    void downloadNativeUpdate();
  }

  return state;
}

let progressListenerReady = false;

async function ensureProgressListener(): Promise<void> {
  if (progressListenerReady || !isNativeUpdaterAvailable()) return;
  try {
    await AppUpdater.addListener('downloadProgress', data => {
      patch(current => ({
        ...current,
        native: {
          ...current.native,
          progress: Math.max(0, Math.min(100, Math.round(data.progress || 0))),
          bytes: data.bytes || 0,
          totalBytes: data.total || current.native.totalBytes,
        },
      }));
    });
    progressListenerReady = true;
  } catch {
    // Progress is cosmetic — a missing listener must not fail the download.
  }
}

let downloadInFlight: Promise<UpdateState> | null = null;

/** Download (or retry) the available APK. */
export async function downloadNativeUpdate(): Promise<UpdateState> {
  if (downloadInFlight) return downloadInFlight;

  const release = state.native.release;
  if (!state.native.supported || !release) return state;
  if (state.native.phase === 'downloading' || state.native.phase === 'installing') return state;
  if (state.native.phase === 'ready' && state.native.downloadedPath) return state;

  downloadInFlight = (async () => {
    await ensureProgressListener();
    patch(current => ({
      ...current,
      native: {
        ...current.native,
        phase: 'downloading',
        progress: 0,
        bytes: 0,
        error: null,
        downloadedPath: null,
      },
    }));

    try {
      const result = await AppUpdater.download({
        url: release.url,
        sha256: release.sha256,
        size: release.size,
        fileName: `gracewood-hr-${release.versionCode}.apk`,
      });
      patch(current => ({
        ...current,
        native: {
          ...current.native,
          phase: 'ready',
          progress: 100,
          bytes: result.bytes,
          totalBytes: result.bytes || current.native.totalBytes,
          downloadedPath: result.path,
          error: null,
        },
      }));
    } catch (error) {
      patch(current => ({
        ...current,
        native: {
          ...current.native,
          phase: 'error',
          progress: 0,
          error: describeError(error),
        },
      }));
    }
    return state;
  })().finally(() => {
    downloadInFlight = null;
  });

  return downloadInFlight;
}

/** Launch the system installer for the verified APK. */
export async function installNativeUpdate(): Promise<UpdateState> {
  const path = state.native.downloadedPath;
  if (!state.native.supported || !path) return state;

  if (!state.native.canInstall) {
    await openNativeInstallSettings();
    patch(current => ({
      ...current,
      native: {
        ...current.native,
        error:
          'Allow "Install unknown apps" for Grace Wood Industry, then tap Install again.',
      },
    }));
    return state;
  }

  patch(current => ({
    ...current,
    native: { ...current.native, phase: 'installing', error: null },
  }));

  try {
    await AppUpdater.install({ path });
    // The OS replaces the APK and restarts the app; nothing after this point
    // is guaranteed to run, so the phase intentionally stays "installing".
    return state;
  } catch (error) {
    const message = describeError(error);
    patch(current => ({
      ...current,
      native: {
        ...current.native,
        phase: 'ready',
        error: message,
        canInstall: !/permission/i.test(message) ? current.native.canInstall : false,
      },
    }));
    return state;
  }
}

export async function openNativeInstallSettings(): Promise<void> {
  if (!state.native.supported) return;
  try {
    await AppUpdater.openInstallSettings();
  } catch {
    /* the user can still open Settings manually */
  }
}

export async function cancelNativeDownload(): Promise<void> {
  if (!state.native.supported) return;
  try {
    await AppUpdater.cancelDownload();
  } catch {
    /* ignore */
  }
  patch(current => ({
    ...current,
    native: { ...current.native, phase: 'available', progress: 0, bytes: 0 },
  }));
}

/**
 * Re-probe the install permission and recover from a cancelled install.
 *
 * Called when the app returns to the foreground, e.g. after the system
 * installer. If the phase is still "installing" and the installed versionCode
 * has not changed, the user backed out of the installer: go back to "ready"
 * so the Install button works again instead of showing a spinner forever.
 */
export async function refreshInstallPermission(): Promise<void> {
  if (!state.native.supported) return;
  try {
    const info = await AppUpdater.getInfo();
    const previousCode = state.native.currentVersionCode;
    const installCancelled =
      state.native.phase === 'installing' &&
      (previousCode === null || info.versionCode === previousCode);
    patch(current => ({
      ...current,
      native: {
        ...current.native,
        canInstall: info.canInstall,
        currentVersionCode: info.versionCode,
        currentVersionName: info.versionName,
        phase: installCancelled ? 'ready' : current.native.phase,
        error: installCancelled
          ? 'The install did not complete. Tap Install to try again.'
          : info.canInstall && current.native.error
            ? null
            : current.native.error,
      },
    }));
  } catch {
    /* ignore */
  }
}

let monitorCleanup: (() => void) | null = null;

/**
 * Start the background refresher: shortly after launch, when the app returns
 * to the foreground, when connectivity returns, and every six hours.
 */
export function startUpdateMonitor(): () => void {
  if (monitorCleanup) return monitorCleanup;

  const run = (force = false) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void checkForUpdates({ force, autoDownload: true });
  };

  const initialTimer = setTimeout(() => run(), 4000);
  const interval = setInterval(() => run(), BACKGROUND_REFRESH_MS);

  const onVisibilityChange = () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - (state.checkedAt ?? 0) >= VISIBLE_CHECK_THROTTLE_MS) run();
    void refreshInstallPermission();
  };
  const onOnline = () => run(true);

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('online', onOnline);

  monitorCleanup = () => {
    clearTimeout(initialTimer);
    clearInterval(interval);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('online', onOnline);
    monitorCleanup = null;
  };
  return monitorCleanup;
}

/** Reset module state between tests. */
export function resetUpdateStateForTests(): void {
  state = initialState();
  progressListenerReady = false;
  inFlightCheck = null;
  downloadInFlight = null;
  if (monitorCleanup) monitorCleanup();
  listeners.clear();
}
