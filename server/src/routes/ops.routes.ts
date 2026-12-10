import { Router } from 'express';
import { env } from '../env';
import { requireAuth, requireRole } from '../auth';
import { asyncHandler } from '../util';
import { readBackupHealthReport } from '../backupStatus';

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

export default router;
