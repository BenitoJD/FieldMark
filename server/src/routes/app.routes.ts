/**
 * Public release endpoints used by the auto-updater.
 *
 *   GET /api/app/release          current web build + current Android APK
 *   GET /downloads/android/<apk>  the signed APK itself
 *
 * Both are intentionally unauthenticated: an installed app must be able to
 * learn about and fetch an update before the user signs in (a broken login
 * flow must not strand devices on an old build). They expose nothing but the
 * build number, the APK and its checksum.
 */
import fs from 'fs';
import express from 'express';
import { env } from '../env';
import { APP_BUILD_ID, APP_BUILD_TIME, APP_VERSION } from '../version';
import { asyncHandler } from '../util';
import {
  APK_FILE_PATTERN,
  readAndroidRelease,
  resolveApkFile,
} from '../releases';

const router = express.Router();

router.get(
  '/release',
  asyncHandler(async (_req, res) => {
    const android = await readAndroidRelease(env.releasesDir);
    // Clients must never see a cached manifest: a rollback depends on it.
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.json({
      schema: 1,
      web: {
        version: APP_VERSION,
        buildId: APP_BUILD_ID,
        builtAt: APP_BUILD_TIME,
      },
      android,
    });
  }),
);

export default router;

/** Mounted at /downloads/android — streams the published APK. */
export const androidDownloadRouter = express.Router();

androidDownloadRouter.get('/:file', (req, res) => {
  const fileName = String(req.params.file ?? '');
  if (!APK_FILE_PATTERN.test(fileName)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }

  const filePath = resolveApkFile(env.releasesDir, fileName);
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }

  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  // The publisher names files with the version embedded, so a short cache is
  // safe and still lets a replaced build be picked up quickly.
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  res.sendFile(filePath, { acceptRanges: true }, err => {
    if (err && !res.headersSent) {
      res.status(404).json({ error: 'Not found' });
    }
  });
});
