import { Router } from 'express';
import { env } from '../env';
import { requireAuth, requireRole } from '../auth';
import { asyncHandler } from '../util';
import { readBackupHealthReport } from '../backupStatus';
import { geocodeHealth } from '../geocode';

/**
 * Operator-only infrastructure health. Currently one read-only report built
 * from the files deploy/backup.sh and restore-drill.sh write on the host (the
 * directory is mounted read-only into the app). No user input is used, so
 * there is no path-traversal surface.
 */
const router = Router();
router.use(requireAuth);

router.get('/system-health', requireRole('ADMIN'), asyncHandler(async (_req, res) => {
  res.json(await readBackupHealthReport(env.backupStatusDir));
}));

/**
 * Reverse-geocoding diagnostics: provider circuit state and rate-limit totals,
 * cache size, and how many recent duty pings still lack a specific place name.
 * Lets an admin answer "why does the trail show coordinates?" without log dive.
 */
router.get('/geocode-health', requireRole('ADMIN'), asyncHandler(async (_req, res) => {
  res.json(await geocodeHealth());
}));

export default router;
