/**
 * Release manifest client.
 *
 * The server exposes a single public JSON document describing the current web
 * build and the current Android APK. Every client (browser, PWA, native shell)
 * compares it with what it is running. The payload arrives over the network,
 * so it is validated field by field before anything is downloaded or shown.
 */
import { getApiBaseUrl } from '../api';
import type { AndroidReleaseInfo, ReleaseManifest, WebReleaseInfo } from './types';

export const RELEASE_MANIFEST_PATH = '/api/app/release';
export const MAX_APK_BYTES = 200 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;

export type UpdateErrorCode =
  | 'HTTP_ERROR'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'INVALID_MANIFEST'
  | 'NATIVE_UNAVAILABLE'
  | 'DOWNLOAD_FAILED'
  | 'CHECKSUM_MISMATCH'
  | 'INSTALL_PERMISSION_REQUIRED'
  | 'INSTALL_FAILED';

export class UpdateError extends Error {
  readonly code: UpdateErrorCode | string;

  constructor(code: UpdateErrorCode | string, message: string) {
    super(message);
    this.name = 'UpdateError';
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown, maxLength = 200): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

function readPositiveInt(value: unknown, max = Number.MAX_SAFE_INTEGER): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > max) return null;
  return value;
}

/** Resolve a manifest-relative APK path against the API origin. */
function resolveDownloadUrl(raw: string, baseUrl: string): string | null {
  try {
    const base = baseUrl || (typeof window !== 'undefined' ? window.location.origin : '');
    if (!base) return null;
    const resolved = new URL(raw, base);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

export function normalizeAndroidRelease(
  raw: unknown,
  baseUrl: string,
): AndroidReleaseInfo | null {
  if (!isRecord(raw)) return null;

  const versionCode = readPositiveInt(raw.versionCode, 2_000_000_000);
  const versionName = readString(raw.versionName, 64) ?? (versionCode ? String(versionCode) : null);
  const sha256 = typeof raw.sha256 === 'string' ? raw.sha256.trim().toLowerCase() : '';
  const size = readPositiveInt(raw.size, MAX_APK_BYTES);
  const rawUrl = readString(raw.url, 2048);
  if (!versionCode || !versionName || !size || !rawUrl) return null;
  if (!/^[a-f0-9]{64}$/.test(sha256)) return null;

  const url = resolveDownloadUrl(rawUrl, baseUrl);
  if (!url) return null;

  const notes = readString(raw.notes, 2000);
  const minSupportedVersionCode = readPositiveInt(raw.minSupportedVersionCode, 2_000_000_000);
  const publishedAt = readString(raw.publishedAt, 64);
  const mandatory = raw.mandatory === true;
  const autoDownloadOnCellular = raw.autoDownloadOnCellular === true;

  return {
    versionCode,
    versionName,
    url,
    sha256,
    size,
    notes,
    mandatory,
    minSupportedVersionCode,
    autoDownloadOnCellular,
    publishedAt,
  };
}

function normalizeWebRelease(raw: unknown): WebReleaseInfo | null {
  if (!isRecord(raw)) return null;
  const version = readString(raw.version, 64);
  if (!version) return null;
  return {
    version,
    buildId: readString(raw.buildId, 128),
    builtAt: readString(raw.builtAt, 64),
  };
}

/** Validate the whole manifest; returns null when it cannot be trusted. */
export function normalizeReleaseManifest(
  raw: unknown,
  baseUrl: string,
): ReleaseManifest | null {
  if (!isRecord(raw)) return null;
  const web = normalizeWebRelease(raw.web);
  if (!web) return null;
  const android = raw.android == null ? null : normalizeAndroidRelease(raw.android, baseUrl);
  // An android block that is present but invalid is a broken release: refuse
  // the document instead of silently pretending there is no update.
  if (raw.android != null && android === null) return null;
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    web,
    android,
  };
}

export interface FetchManifestOptions {
  baseUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** GET the release manifest and validate it. Throws UpdateError. */
export async function fetchReleaseManifest(
  options: FetchManifestOptions = {},
): Promise<ReleaseManifest> {
  const baseUrl =
    options.baseUrl ?? getApiBaseUrl() ?? (typeof window !== 'undefined' ? window.location.origin : '');
  if (!baseUrl) throw new UpdateError('INVALID_MANIFEST', 'No API origin configured.');

  let url: string;
  try {
    url = new URL(RELEASE_MANIFEST_PATH, baseUrl).toString();
  } catch {
    throw new UpdateError('INVALID_MANIFEST', 'The API origin is not a valid URL.');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  // Chain an external abort signal (e.g. component unmount) into ours.
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort);

  try {
    const response = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new UpdateError('HTTP_ERROR', `Release manifest returned HTTP ${response.status}.`);
    }
    const raw: unknown = await response.json();
    const manifest = normalizeReleaseManifest(raw, baseUrl);
    if (!manifest) throw new UpdateError('INVALID_MANIFEST', 'Release manifest is malformed.');
    return manifest;
  } catch (error) {
    if (error instanceof UpdateError) throw error;
    if (timedOut) throw new UpdateError('TIMEOUT', 'Timed out checking for updates.');
    throw new UpdateError('NETWORK_ERROR', 'Could not check for updates.');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
