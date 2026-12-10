/**
 * Version utilities shared by the web app, the update UI and its tests.
 *
 * The app version is stamped at build time from version.json (see
 * vite.config.ts). Everything the updater decides boils down to comparing two
 * version strings, so the comparison is deliberately strict semver: a garbled
 * version is treated as "older" rather than "newer", which fails safe (we do
 * not prompt an update that does not exist).
 */

declare const __APP_VERSION__: string | undefined;
declare const __APP_VERSION_CODE__: number | undefined;
declare const __APP_BUILD_ID__: string | undefined;
declare const __APP_BUILD_TIME__: string | undefined;

/** Version baked into this bundle (e.g. "1.1.0"). */
export const APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : '0.0.0-dev';

/** Android versionCode baked into this bundle (0 outside a release build). */
export const APP_VERSION_CODE: number =
  typeof __APP_VERSION_CODE__ === 'number' && Number.isFinite(__APP_VERSION_CODE__)
    ? __APP_VERSION_CODE__
    : 0;

/** Commit SHA (CI) or build timestamp (local) baked into this bundle. */
export const APP_BUILD_ID: string =
  typeof __APP_BUILD_ID__ === 'string' && __APP_BUILD_ID__ ? __APP_BUILD_ID__ : 'dev';

/** ISO timestamp of when this bundle was built. */
export const APP_BUILD_TIME: string =
  typeof __APP_BUILD_TIME__ === 'string' && __APP_BUILD_TIME__ ? __APP_BUILD_TIME__ : '';

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const VERSION_PATTERN =
  /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z.-]{1,64}))?(?:\+[0-9A-Za-z.-]{1,64})?$/;

export function parseVersion(input: string | null | undefined): ParsedVersion | null {
  if (typeof input !== 'string') return null;
  const match = VERSION_PATTERN.exec(input.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function comparePrerelease(left: string[], right: string[]): number {
  // No prerelease (a release) outranks any prerelease (1.0.0 > 1.0.0-rc.1).
  if (left.length === 0 && right.length === 0) return 0;
  if (left.length === 0) return 1;
  if (right.length === 0) return -1;

  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      const diff = Number(a) - Number(b);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (aNumeric !== bNumeric) {
      // Numeric identifiers rank below alphanumeric ones (semver 2.0.0).
      return aNumeric ? -1 : 1;
    } else if (a !== b) {
      return a > b ? 1 : -1;
    }
  }
  return 0;
}

/**
 * Compare two semver strings.
 *
 * @returns -1 when `left < right`, 0 when equal, 1 when `left > right`.
 *          Unparsable versions rank below parsable ones; two unparsable
 *          versions fall back to a stable string comparison.
 */
export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a && !b) {
    if (left === right) return 0;
    return left > right ? 1 : -1;
  }
  if (!a) return -1;
  if (!b) return 1;

  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
  return comparePrerelease(a.prerelease, b.prerelease);
}

/** True when `candidate` is strictly newer than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

/** Human label such as "v1.1.0" (build metadata stays out of the label). */
export function formatVersion(version: string, versionCode?: number | null): string {
  const base = `v${version}`;
  return versionCode && versionCode > 0 ? `${base} (${versionCode})` : base;
}

/** Short, stable build label for diagnostics (first 7 chars of a SHA). */
export function shortBuildId(buildId: string): string {
  if (!buildId || buildId === 'dev') return 'dev';
  return buildId.length > 12 ? buildId.slice(0, 7) : buildId;
}
