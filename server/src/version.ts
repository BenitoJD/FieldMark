import fs from 'fs';
import path from 'path';
import { env } from './env';

/** Stable service name used in logs and health responses. */
export const APP_NAME = 'gracewood-hr';

/**
 * Version of the running server/web build.
 *
 * Order: explicit APP_VERSION (CI) → version.json (repo root in development,
 * /app/version.json in the image) → the server package version. Sharing
 * version.json with the SPA and the APK keeps GET /api/app/release honest:
 * it reports exactly what this image was built from.
 */
function readAppVersion(): string {
  if (env.appVersion) return env.appVersion;

  const candidates = [
    path.join(__dirname, '..', 'version.json'), // image: /app/server-dist/../version.json
    path.join(__dirname, '..', '..', 'version.json'), // dev: server/src/../../version.json
  ];
  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(candidate, 'utf-8')) as { version?: string };
      if (typeof raw.version === 'string' && raw.version.trim()) return raw.version.trim();
    } catch {
      // try the next location
    }
  }

  try {
    const pkgPath = path.join(__dirname, '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string };
    return pkg.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export const APP_VERSION = readAppVersion();

/**
 * Commit SHA of the deployed image (set by CI as GIT_SHA) and its build time.
 * Both are optional: a local dev server simply reports null.
 */
export const APP_BUILD_ID = env.gitSha || null;
export const APP_BUILD_TIME = env.buildTime || null;
