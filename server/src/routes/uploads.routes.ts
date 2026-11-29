import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { env } from '../env';
import { requireAuth, requireRole, ADMIN_OR_HR } from '../auth';
import { asyncHandler, badRequest, notFound } from '../util';
import { query } from '../db';

const router = Router();

// ── storage layout ──────────────────────────────────────────────────────────
// data/
//   avatars/<profileId>/avatar.webp   (public via /files/avatars/...)
//   logos/org.<ext>                   (public via /files/logos/...)
//   selfies/<attendanceId>/selfie.webp (private — auth-gated download only)

const AVATAR_DIR = path.join(env.dataDir, 'avatars');
const LOGO_DIR = path.join(env.dataDir, 'logos');
const SELFIE_DIR = path.join(env.dataDir, 'selfies');

for (const dir of [AVATAR_DIR, LOGO_DIR, SELFIE_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    if (req.path.startsWith('/avatar')) {
      const dir = path.join(AVATAR_DIR, String(req.body?.profileId ?? req.query.profileId ?? 'tmp'));
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    } else if (req.path.startsWith('/logo')) {
      cb(null, LOGO_DIR);
    } else if (req.path.startsWith('/selfie/')) {
      const dir = path.join(SELFIE_DIR, String(req.params.recordId));
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    } else {
      cb(new Error('Unknown upload kind'), '');
    }
  },
  filename: (_req, file, cb) => {
    // The frontend converts to WebP before uploading; keep whatever it sends.
    const ext = path.extname(file.originalname) || '.webp';
    cb(null, file.originalname.startsWith('org.') ? `org${ext}` : `avatar${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\//.test(file.mimetype)) return cb(null, true);
    cb(new Error('Only image uploads are allowed'));
  },
});

// ── public static files (avatars, org logos) — auth-gated ───────────────────
router.use('/files/avatars', requireAuth);
router.use('/files/logos', requireAuth);

/**
 * POST /api/uploads/avatar?profileId=... — multipart image.
 * Returns the storage path to store on the profile.
 */
router.post('/avatar', requireAuth, upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw badRequest('file is required');
  const profileId = String(req.body?.profileId ?? req.query.profileId ?? '');
  if (!profileId) throw badRequest('profileId is required');
  const relPath = `avatars/${profileId}/${req.file.filename}`;
  await query('update profiles set avatar = $1 where id = $2', [relPath, profileId]);
  res.json({ path: relPath });
}));

/**
 * POST /api/uploads/logo — multipart image (ADMIN/HR).
 * Returns the storage path for the org logo.
 */
router.post('/logo', requireAuth, requireRole(...ADMIN_OR_HR), upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw badRequest('file is required');
  const relPath = `logos/${req.file.filename}`;
  const orgId = (await query('select id from organizations order by created limit 1')).rows[0]?.id;
  if (orgId) await query('update organizations set logo = $1 where id = $2', [relPath, orgId]);
  res.json({ path: relPath });
}));

/**
 * POST /api/uploads/selfie/:recordId — multipart image for an attendance row.
 */
router.post('/selfie/:recordId', requireAuth, upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw badRequest('file is required');
  const relPath = `selfies/${req.params.recordId}/${req.file.filename}`;
  await query('update attendance set selfie = $1 where id = $2', [relPath, req.params.recordId]);
  res.json({ path: relPath });
}));

/**
 * GET /api/uploads/selfie/:recordId — auth-gated selfie download.
 * Employees may only fetch their own; ADMIN/HR may fetch any.
 */
router.get('/selfie/:recordId', requireAuth, asyncHandler(async (req, res) => {
  const { rows } = await query(
    'select selfie, profile_id, employee_id from attendance where id = $1 limit 1',
    [req.params.recordId],
  );
  const rec = rows[0];
  if (!rec?.selfie) throw notFound('Selfie not found');

  const isPrivileged = ADMIN_OR_HR.includes(req.user!.role) || req.user!.role === 'MANAGER';
  const isOwn = rec.profile_id === req.user!.id || rec.employee_id === req.user!.employeeId;
  if (!isPrivileged && !isOwn) throw notFound('Selfie not found');

  const abs = path.join(env.dataDir, rec.selfie);
  if (!fs.existsSync(abs)) throw notFound('Selfie file missing');
  res.sendFile(abs);
}));

export default router;
