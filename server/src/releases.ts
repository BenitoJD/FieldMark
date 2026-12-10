/**
 * Android release metadata.
 *
 * The deploy pipeline drops two sibling files into RELEASES_DIR:
 *
 *   android.json                       ← this manifest
 *   gracewood-hr-<version>-<code>.apk  ← the signed APK it points at
 *
 * The manifest is only ever written by scripts/publish-release.mjs, but it is
 * re-validated here before being served: a typo or a half-finished upload must
 * never turn into an update prompt on every installed phone.
 */
import fs from 'fs';
import path from 'path';

export interface AndroidRelease {
  versionCode: number;
  versionName: string;
  /** Server-relative download path, e.g. /downloads/android/app-1.2.0-7.apk. */
  url: string;
  sha256: string;
  size: number;
  notes: string | null;
  mandatory: boolean;
  minSupportedVersionCode: number | null;
  /** Allow the app to auto-download this APK over cellular data. */
  autoDownloadOnCellular: boolean;
  publishedAt: string | null;
}

export const ANDROID_MANIFEST_FILE = 'android.json';
export const MAX_APK_BYTES = 200 * 1024 * 1024;

/** Filenames the download route will serve (no slashes, no traversal). */
export const APK_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.apk$/;
const DOWNLOAD_PREFIX = '/downloads/android/';
const MAX_VERSION_CODE = 2_000_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readVersionCode(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_VERSION_CODE
    ? value
    : null;
}

export function androidManifestPath(releasesDir: string): string {
  return path.join(releasesDir, ANDROID_MANIFEST_FILE);
}

/** Resolve an APK filename to a path that is guaranteed to stay in releasesDir. */
export function resolveApkFile(releasesDir: string, fileName: string): string | null {
  if (!APK_FILE_PATTERN.test(fileName)) return null;
  const dir = path.resolve(releasesDir);
  const full = path.resolve(dir, fileName);
  return path.dirname(full) === dir ? full : null;
}

/**
 * Validate the published Android release document.
 * Returns the typed release plus the list of problems (for logs).
 */
export function validateAndroidRelease(raw: unknown): {
  release: AndroidRelease | null;
  errors: string[];
} {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { release: null, errors: ['manifest is not a JSON object'] };
  }

  const versionCode = readVersionCode(raw.versionCode);
  if (!versionCode) errors.push('versionCode must be a positive integer');

  const versionName =
    typeof raw.versionName === 'string' && raw.versionName.trim() && raw.versionName.length <= 64
      ? raw.versionName.trim()
      : null;
  if (!versionName) errors.push('versionName must be a non-empty string');

  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  const urlFile = url.startsWith(DOWNLOAD_PREFIX) ? url.slice(DOWNLOAD_PREFIX.length) : '';
  if (!urlFile || !APK_FILE_PATTERN.test(urlFile)) {
    errors.push('url must be /downloads/android/<name>.apk');
  }

  const sha256 = typeof raw.sha256 === 'string' ? raw.sha256.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(sha256)) errors.push('sha256 must be 64 hex characters');

  const size = raw.size;
  if (
    typeof size !== 'number' ||
    !Number.isInteger(size) ||
    size <= 0 ||
    size > MAX_APK_BYTES
  ) {
    errors.push('size must be a positive integer below ' + MAX_APK_BYTES + ' bytes');
  }

  const minSupportedVersionCode =
    raw.minSupportedVersionCode == null ? null : readVersionCode(raw.minSupportedVersionCode);
  if (
    raw.minSupportedVersionCode != null &&
    (minSupportedVersionCode === null || (versionCode && minSupportedVersionCode > versionCode))
  ) {
    errors.push('minSupportedVersionCode must be a versionCode <= versionCode');
  }

  const notes =
    typeof raw.notes === 'string' && raw.notes.trim()
      ? raw.notes.trim().slice(0, 2000)
      : null;
  const publishedAt =
    typeof raw.publishedAt === 'string' && raw.publishedAt.trim()
      ? raw.publishedAt.trim().slice(0, 64)
      : null;
  const mandatory = raw.mandatory === true;
  const autoDownloadOnCellular = raw.autoDownloadOnCellular === true;

  if (errors.length > 0) return { release: null, errors };

  return {
    release: {
      versionCode: versionCode as number,
      versionName: versionName as string,
      url,
      sha256,
      size: size as number,
      notes,
      mandatory,
      minSupportedVersionCode,
      autoDownloadOnCellular,
      publishedAt,
    },
    errors,
  };
}

let cache: { dir: string; at: number; value: AndroidRelease | null } | null = null;
const CACHE_TTL_MS = 5_000;

/** Read + validate RELEASES_DIR/android.json (cached briefly; null when absent). */
export async function readAndroidRelease(releasesDir: string): Promise<AndroidRelease | null> {
  const dir = path.resolve(releasesDir);
  if (cache && cache.dir === dir && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.value;
  }

  let value: AndroidRelease | null = null;
  try {
    const raw = await fs.promises.readFile(androidManifestPath(dir), 'utf-8');
    const { release, errors } = validateAndroidRelease(JSON.parse(raw));
    if (release) {
      value = release;
    } else {
      console.warn(
        '[releases] ignoring invalid ' + ANDROID_MANIFEST_FILE + ': ' + errors.join('; '),
      );
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      console.warn(
        '[releases] could not read ' + ANDROID_MANIFEST_FILE + ': ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  cache = { dir, at: Date.now(), value };
  return value;
}

/** Test hook: drop the cached manifest between cases. */
export function clearReleaseCache(): void {
  cache = null;
}
