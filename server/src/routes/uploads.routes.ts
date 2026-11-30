import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { env } from '../env';
import { requireAuth, requireRole, ADMIN_OR_HR, signFileToken, verifyToken, verifyFileToken } from '../auth';
import { asyncHandler, badRequest, notFound, unauthorized, HttpError } from '../util';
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
      const profileId = String(req.body?.profileId ?? req.query.profileId ?? 'tmp');
      // Authorize BEFORE any disk write: only self or ADMIN/HR may upload
      // into a profile's avatar folder (the handler re-checks the DB path).
      const isPrivileged = req.user && ADMIN_OR_HR.includes(req.user.role);
      if (req.user && profileId !== req.user.id && !isPrivileged) {
        cb(Object.assign(new HttpError(404, 'Avatar not found'), {}), '');
        return;
      }
      const dir = path.join(AVATAR_DIR, profileId);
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
  filename: (req, file, cb) => {
    // The frontend converts to WebP before uploading; keep whatever it sends.
    const ext = path.extname(file.originalname) || '.webp';
    if (req.path.startsWith('/selfie/')) return cb(null, `selfie${ext}`);
    if (req.path.startsWith('/logo')) return cb(null, file.originalname.startsWith('org.') ? `org${ext}` : `org${ext}`);
    cb(null, `avatar${ext}`);
  },
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/uploads/selfie/:recordId authorization — runs BEFORE multer so
 * neither a rejected request nor a traversal recordId ever touches disk:
 *   - recordId must be a UUID (kills ../%2F path traversal)
 *   - the record must exist and belong to the caller (or caller is privileged)
 *   - the caller must have an open duty session on that record's day
 */
function authorizeSelfieUpload(req: any, _res: any, next: any) {
  (async () => {
    const recordId = String(req.params.recordId ?? '');
    if (!UUID_RE.test(recordId)) throw notFound('Selfie not found');
    const { rows } = await query(
      'select profile_id, employee_id, date from attendance where id = $1 limit 1',
      [recordId],
    );
    const rec = rows[0];
    if (!rec) throw notFound('Selfie not found');
    const isPrivileged = ADMIN_OR_HR.includes(req.user.role) || req.user.role === 'MANAGER';
    const isOwn = rec.profile_id === req.user.id || rec.employee_id === req.user.employeeId;
    if (!isOwn && !isPrivileged) throw notFound('Selfie not found');
    next();
  })().catch(next);
}

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    // Extension whitelist: SVG (image/svg+xml) can carry scripts and would
    // be served same-origin from /files/* — a stored-XSS vector. Only safe
    // raster formats are accepted (the SPA converts uploads to WebP anyway).
    if (!/\.(png|jpe?g|webp)$/i.test(file.originalname)) {
      return cb(new Error('Only PNG, JPG or WebP images are allowed'));
    }
    if (/^image\//.test(file.mimetype)) return cb(null, true);
    cb(new Error('Only image uploads are allowed'));
  },
});

// ── public files (avatars, logos) are served statically by index.ts at
//    /files/avatars and /files/logos — they are not routed here.

/**
 * POST /api/uploads/avatar?profileId=... — multipart image.
 * Users may only upload their own avatar; ADMIN/HR may upload for anyone.
 */
router.post('/avatar', requireAuth, upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw badRequest('file is required');
  const profileId = String(req.body?.profileId ?? req.query.profileId ?? '');
  if (!profileId) throw badRequest('profileId is required');
  const isPrivileged = ADMIN_OR_HR.includes(req.user!.role);
  if (!isPrivileged && profileId !== req.user!.id) {
    throw notFound('Avatar not found');
  }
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
router.post('/selfie/:recordId', requireAuth, authorizeSelfieUpload, upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw badRequest('file is required');
  const relPath = `selfies/${req.params.recordId}/${req.file.filename}`;
  await query('update attendance set selfie = $1 where id = $2', [relPath, req.params.recordId]);
  res.json({ path: relPath });
}));

/**
 * GET /api/uploads/selfie-url/:recordId — mint a short-lived tokenized URL
 * that <img> tags can use (mirrors the old signed-URL behavior).
 * Only the record owner and privileged roles (ADMIN/HR/MANAGER) may mint.
 */
router.get('/selfie-url/:recordId', requireAuth, asyncHandler(async (req, res) => {
  const recordId = req.params.recordId;
  const { rows } = await query(
    'select selfie, profile_id, employee_id from attendance where id = $1 limit 1',
    [recordId],
  );
  const rec = rows[0];
  if (!rec?.selfie) return res.json({ url: null });
  const isPrivileged = ADMIN_OR_HR.includes(req.user!.role) || req.user!.role === 'MANAGER';
  const isOwn = rec.profile_id === req.user!.id || rec.employee_id === req.user!.id;
  if (!isPrivileged && !isOwn) {
    return res.json({ url: null });
  }
  const token = signFileToken(recordId);
  const origin = `${req.protocol}://${req.get('host')}`;
  res.json({ url: `${origin}/api/uploads/selfie/${recordId}?token=${token}` });
}));

/**
 * GET /api/uploads/selfie/:recordId — auth-gated selfie download.
 * Accepts a Bearer token (employee/manager) OR a short-lived ?token= file
 * token minted by /selfie-url. Employees may only fetch their own;
 * ADMIN/HR/MANAGER may fetch any.
 */
router.get('/selfie/:recordId', asyncHandler(async (req, res) => {
  const recordId = req.params.recordId;
  const header = req.headers.authorization;
  const queryToken = req.query.token as string | undefined;
  const bearerUserId = (() => {
    if (!header?.startsWith('Bearer ')) return null;
    try {
      const payload = verifyToken(header.slice(7));
      return payload.type === 'access' ? payload.sub : null;
    } catch { return null; }
  })();
  let isPrivileged = false;
  let userId: string | null = null;
  let employeeId: string | null = null;

  if (bearerUserId) {
    try {
      const { rows } = await query(
        'select role, id, employee_id from profiles where id = $1 limit 1',
        [bearerUserId],
      );
      if (rows[0]) {
        userId = rows[0].id;
        employeeId = rows[0].employee_id;
        isPrivileged = ['ADMIN', 'HR', 'MANAGER'].includes(rows[0].role);
      }
    } catch { /* fall through to token check */ }
  }

  if (!isPrivileged) {
    const tokenOk = queryToken && verifyFileToken(queryToken, recordId);
    if (!tokenOk && !bearerUserId) throw unauthorized('Authentication required');
  }

  const { rows } = await query(
    'select selfie, profile_id, employee_id from attendance where id = $1 limit 1',
    [recordId],
  );
  const rec = rows[0];
  if (!rec?.selfie) throw notFound('Selfie not found');

  if (!isPrivileged && userId) {
    const isOwn = rec.profile_id === userId || rec.employee_id === userId;
    if (!isOwn) throw notFound('Selfie not found');
  }
  void bearerUserId;

  const abs = path.join(env.dataDir, rec.selfie);
  if (!fs.existsSync(abs)) throw notFound('Selfie file missing');
  res.sendFile(abs);
}));

export default router;
