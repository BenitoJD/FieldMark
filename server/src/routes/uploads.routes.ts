import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { env } from '../env';
import { requireAuth, requireRole, ADMIN_OR_HR, signFileToken, verifyToken, verifyFileToken, isTokenRevoked } from '../auth';
import { asyncHandler, badRequest, notFound, unauthorized, createRateLimiter, HttpError, logJsonError } from '../util';
import { query, getOrgId, runWithAuditContext } from '../db';
import {
  CAPTURE_META_COLUMNS,
  PHOTO_COLUMNS,
  isCaptureMode,
  isCapturePhotoKind,
  isCaptureStage,
  parseCaptureMeta,
  parseCaptureSkew,
  type CapturePhotoKind,
  type CaptureStageKind,
} from '../dualCapture';

const router = Router();

/**
 * True when the caller may read this attendance record.
 *
 * Mirrors the scope of GET /api/attendance (attendance.routes.ts): ADMIN/HR see
 * the whole org, a MANAGER only their team / direct reports, everyone else only
 * themselves. The old check let ANY manager read ANY employee's face and GPS
 * photos org-wide while the attendance API itself was correctly team-scoped.
 */
async function canReadAttendanceRecord(
  user: { id: string; role: string; organizationId: string | null },
  record: { profile_id?: string | null; employee_id?: string | null },
): Promise<boolean> {
  if (ADMIN_OR_HR.includes(user.role)) return true;
  const profileId = record.profile_id ?? record.employee_id ?? null;
  if (!profileId) return false;
  if (profileId === user.id) return true;
  if (user.role !== 'MANAGER' && user.role !== 'TEAM_LEAD' && user.role !== 'MANAGEMENT') return false;
  try {
    const { rows } = await query<{ allowed: boolean }>(
      `select exists (
         select 1 from profiles target
          where target.id = $1
            and (
              target.line_manager_id = $2
              or target.team_id in (select team_id from profiles where id = $2 and team_id is not null)
            )
       ) as allowed`,
      [profileId, user.id],
    );
    return rows[0]?.allowed === true;
  } catch {
    return false;
  }
}

/**
 * Multer consumes the multipart body between requireAuth and the handler. The
 * AsyncLocalStorage audit context entered by requireAuth does not survive that
 * async boundary, so photo/avatar writes were audited as "System" (actor_id
 * NULL). requireAuth now stores the context on the request; this middleware
 * re-enters it for the handler.
 */
const restoreAuditContext: import('express').RequestHandler = (req, _res, next) => {
  const ctx = (req as any).auditContext;
  if (!ctx) return next();
  return runWithAuditContext(ctx, () => next());
};

// ── storage layout ──────────────────────────────────────────────────────────
// data/
//   avatars/<profileId>/avatar.webp   (public via /files/avatars/...)
//   logos/org.<ext>                   (public via /files/logos/...)
//   selfies/<attendanceId>/checkin-selfie.webp    (private — auth-gated download only)
//   selfies/<attendanceId>/checkin-context.webp   (rear/environment proof)
//   selfies/<attendanceId>/checkout-selfie.webp
//   selfies/<attendanceId>/checkout-context.webp

const AVATAR_DIR = path.join(env.dataDir, 'avatars');
const LOGO_DIR = path.join(env.dataDir, 'logos');
const SELFIE_DIR = path.join(env.dataDir, 'selfies');

// Create the storage tree at boot with sane permissions: selfie captures are
// private (0700), avatars/logos are public-ish (0750). Existing directories are
// tightened by ensureDataDirs() in index.ts (git checkouts ship them 0755).
for (const [dir, mode] of [
  [env.dataDir, 0o750],
  [AVATAR_DIR, 0o750],
  [LOGO_DIR, 0o750],
  [SELFIE_DIR, 0o700],
] as Array<[string, number]>) {
  fs.mkdirSync(dir, { recursive: true, mode });
}

const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    if (req.path.startsWith('/avatar')) {
      // authorizeAvatarUpload has already validated the target profile; only
      // write to its folder once that check passed (no orphan files for
      // missing/foreign profileIds).
      const profileId = String((req as any).avatarProfileId ?? '');
      if (!UUID_RE.test(profileId)) {
        cb(new HttpError(400, 'profileId is required'), '');
        return;
      }
      const dir = path.join(AVATAR_DIR, profileId);
      fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
      cb(null, dir);
    } else if (req.path.startsWith('/logo')) {
      cb(null, LOGO_DIR);
    } else if (req.path.startsWith('/selfie/')) {
      const dir = path.join(SELFIE_DIR, String(req.params.recordId));
      // Private captures: only the app user may traverse into this folder.
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      cb(null, dir);
    } else if (req.path.startsWith('/photo/')) {
      // The pre-flight already validated recordId/stage/kind, so this path is
      // built only from whitelisted values.
      const recordId = String((req as any).photoRecordId ?? '');
      const dir = path.join(SELFIE_DIR, recordId);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      cb(null, dir);
    } else {
      cb(new HttpError(400, 'Unknown upload kind'), '');
    }
  },
  filename: (req, file, cb) => {
    // The frontend converts to WebP before uploading; keep whatever it sends.
    const ext = path.extname(file.originalname) || '.webp';
    if (req.path.startsWith('/selfie/')) return cb(null, `checkin-selfie${ext}`);
    if (req.path.startsWith('/photo/')) {
      const stage = String((req as any).photoStage ?? '');
      const kind = String((req as any).photoKind ?? '');
      if (!isCaptureStage(stage) || !isCapturePhotoKind(kind)) {
        return cb(new HttpError(400, 'Unknown photo kind'), '');
      }
      return cb(null, `${stage}-${kind}${ext}`);
    }
    if (req.path.startsWith('/logo')) return cb(null, file.originalname.startsWith('org.') ? `org${ext}` : `org${ext}`);
    cb(null, `avatar${ext}`);
  },
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── upload content validation ───────────────────────────────────────────────
// The extension + MIME whitelist is not enough on its own: a renamed text or
// executable file would pass it. After multer has stored the upload, the first
// bytes are checked against the PNG/JPEG/WebP signatures; an invalid file is
// deleted (and its now-empty per-record folder removed) BEFORE the request is
// rejected, so nothing invalid is ever persisted or served.
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

function looksLikePng(header: Buffer): boolean {
  return (
    header.length >= PNG_SIGNATURE.length &&
    header.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  );
}

function looksLikeJpeg(header: Buffer): boolean {
  return (
    header.length >= JPEG_SIGNATURE.length &&
    header.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)
  );
}

function looksLikeWebp(header: Buffer): boolean {
  return (
    header.length >= 12 &&
    header.toString('ascii', 0, 4) === 'RIFF' &&
    header.toString('ascii', 8, 12) === 'WEBP'
  );
}

/** Delete a rejected upload and any per-record folder it created. */
async function removeUploadedFile(file: Express.Multer.File): Promise<void> {
  await fs.promises.unlink(file.path).catch(() => { /* already gone */ });
  const parent = path.dirname(file.path);
  // Only per-profile / per-record folders are ours to remove; the top-level
  // logos/avatars dirs must survive (multer does not create them).
  if (path.dirname(parent) === AVATAR_DIR || path.dirname(parent) === SELFIE_DIR) {
    await fs.promises.rmdir(parent).catch(() => { /* not empty */ });
  }
}

/** Reject (400) anything whose bytes are not a real PNG, JPEG or WebP image. */
async function assertImageContent(file: Express.Multer.File | undefined): Promise<void> {
  if (!file) throw badRequest('file is required');
  let header = Buffer.alloc(0);
  try {
    const handle = await fs.promises.open(file.path, 'r');
    try {
      const buffer = Buffer.alloc(12);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      header = buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    await removeUploadedFile(file);
    throw badRequest('Uploaded file could not be read');
  }
  if (!looksLikePng(header) && !looksLikeJpeg(header) && !looksLikeWebp(header)) {
    await removeUploadedFile(file);
    throw badRequest('Uploaded file is not a valid PNG, JPEG or WebP image');
  }
}

/**
 * POST /api/uploads/selfie/:recordId authorization — runs BEFORE multer so
 * neither a rejected request nor a traversal recordId ever touches disk:
 *   - recordId must be a UUID (kills ../%2F path traversal)
 *   - the record must exist and belong to the caller (or caller is privileged)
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

/**
 * POST /api/uploads/photo/:recordId/:stage/:kind pre-flight.
 * Validates every path segment BEFORE multer so neither a traversal recordId
 * nor an unknown stage/kind can create a directory or file.
 */
function authorizePhotoUpload(req: any, _res: any, next: any) {
  (async () => {
    const recordId = String(req.params.recordId ?? '');
    const stage = String(req.params.stage ?? '');
    const kind = String(req.params.kind ?? '');
    if (!UUID_RE.test(recordId) || !isCaptureStage(stage) || !isCapturePhotoKind(kind)) {
      throw notFound('Photo not found');
    }
    const { rows } = await query(
      'select profile_id, employee_id from attendance where id = $1 limit 1',
      [recordId],
    );
    const rec = rows[0];
    if (!rec) throw notFound('Photo not found');
    const isPrivileged = ADMIN_OR_HR.includes(req.user.role) || req.user.role === 'MANAGER';
    const isOwn = rec.profile_id === req.user.id || rec.employee_id === req.user.employeeId;
    if (!isOwn && !isPrivileged) throw notFound('Photo not found');
    req.photoRecordId = recordId;
    req.photoStage = stage;
    req.photoKind = kind;
    next();
  })().catch(next);
}

/**
 * Per-user upload budget, applied after authentication in addition to the
 * per-IP limiter in index.ts. A whole factory floor can share one NAT, so the
 * IP budget alone must not let one account starve everyone else; 40/min is
 * 10 complete dual-camera punches (4 uploads each).
 */
const perUserUploadLimiter = createRateLimiter({
  name: 'api-uploads-user',
  windowMs: env.rateLimitWindowMs,
  max: 40,
  key: (req: any) => String(req.user?.id || req.ip || 'unknown'),
  skip: (req: any) => !env.rateLimitEnabled || req.method !== 'POST',
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    // Extension whitelist: SVG (image/svg+xml) can carry scripts and would
    // be served same-origin from /files/* — a stored-XSS vector. Only safe
    // raster formats are accepted (the SPA converts uploads to WebP anyway).
    // These used to be plain Errors, so multer forwarded them to the generic
    // 500 branch: a non-image with a .png filename returned HTTP 500 with
    // "Only image uploads are allowed" (and the dev-mode raw message). They are
    // client errors: a typed HttpError maps to a clean 400 JSON response.
    if (!/\.(png|jpe?g|webp)$/i.test(file.originalname)) {
      return cb(new HttpError(400, 'Only PNG, JPG or WebP images are allowed'));
    }
    if (/^image\//.test(file.mimetype)) return cb(null, true);
    cb(new HttpError(400, 'Only image uploads are allowed (content-type must be image/*)'));
  },
});


/**
 * POST /api/uploads/avatar pre-flight — runs BEFORE multer so not a single
 * byte is written for a missing/foreign profileId (previously the file landed
 * on disk and a 200 was returned for a profile that did not exist).
 */
async function authorizeAvatarUpload(req: any, _res: any, next: any) {
  try {
    const raw = req.query?.profileId ?? req.body?.profileId;
    const profileId = typeof raw === 'string'
      ? raw.trim()
      : Array.isArray(raw) ? String(raw[0] ?? '').trim() : '';
    if (!profileId) throw badRequest('profileId is required');
    if (!UUID_RE.test(profileId)) throw notFound('Avatar not found');
    const isPrivileged = !!req.user && ADMIN_OR_HR.includes(req.user.role);
    if (!isPrivileged && profileId !== req.user?.id) throw notFound('Avatar not found');
    const orgId = await getOrgId();
    const { rows } = await query(
      'select id from profiles where id = $1 and organization_id = $2 limit 1',
      [profileId, orgId],
    );
    if (!rows[0]) throw notFound('Avatar not found');
    req.avatarProfileId = profileId;
    next();
  } catch (err) {
    next(err);
  }
}

// ── public files (avatars, logos) are served statically by index.ts at
//    /files/avatars and /files/logos — they are not routed here.

/**
 * POST /api/uploads/avatar?profileId=... — multipart image.
 * Users may only upload their own avatar; ADMIN/HR may upload for anyone.
 */
router.post('/avatar', requireAuth, authorizeAvatarUpload, upload.single('file'), restoreAuditContext, asyncHandler(async (req, res) => {
  const profileId = String((req as any).avatarProfileId ?? '');
  await assertImageContent(req.file);
  const uploaded = req.file!;
  if (!profileId) {
    await removeUploadedFile(uploaded);
    throw notFound('Avatar not found');
  }
  // Remove the freshly written file (and the now-empty folder) if the row
  // disappeared between the pre-flight check and here — never leave orphans.
  const cleanupOrphan = async () => {
    await fs.promises.unlink(uploaded.path).catch(() => { /* already gone */ });
    await fs.promises.rmdir(path.dirname(uploaded.path)).catch(() => { /* not empty */ });
  };
  const relPath = 'avatars/' + profileId + '/' + uploaded.filename;
  const orgId = await getOrgId();
  const { rowCount } = await query(
    'update profiles set avatar = $1 where id = $2 and organization_id = $3',
    [relPath, profileId, orgId],
  );
  if (rowCount === 0) {
    await cleanupOrphan();
    throw notFound('Avatar not found');
  }
  res.json({ path: relPath });
}));

/**
 * POST /api/uploads/logo — multipart image (ADMIN/HR).
 * Returns the storage path for the org logo.
 */
router.post('/logo', requireAuth, requireRole(...ADMIN_OR_HR), upload.single('file'), asyncHandler(async (req, res) => {
  await assertImageContent(req.file);
  const file = req.file!;
  const relPath = `logos/${file.filename}`;
  const orgId = (await query('select id from organizations order by created limit 1')).rows[0]?.id;
  if (!orgId) {
    await removeUploadedFile(file);
    throw new HttpError(500, 'Organization is not configured');
  }
  try {
    await query('update organizations set logo = $1 where id = $2', [relPath, orgId]);
  } catch (err) {
    // Never leave an orphan file behind when the row update fails.
    await removeUploadedFile(file);
    throw err;
  }
  res.json({ path: relPath });
}));

/**
 * Persist one upload and attach it to the attendance row.
 *
 * The column is selected from PHOTO_COLUMNS (never from user input). Optional
 * multipart fields captureMode / skewMs / captureMeta are written alongside the
 * image so the pair can be audited: how were the frames obtained and how far
 * apart were they?
 */
async function saveAttendancePhoto(
  req: any,
  res: any,
  stage: CaptureStageKind,
  kind: CapturePhotoKind,
): Promise<void> {
  await assertImageContent(req.file);
  const file: Express.Multer.File = req.file!;
  const recordId = String(req.photoRecordId ?? req.params.recordId ?? '');
  const relPath = `selfies/${recordId}/${file.filename}`;
  const photoColumn = PHOTO_COLUMNS[stage][kind];
  const metaColumns = CAPTURE_META_COLUMNS[stage];

  let captureMode: string | null = null;
  let skewMs: number | null = null;
  let meta: Record<string, unknown> | null = null;
  try {
    const rawMode = req.body?.captureMode;
    if (rawMode !== undefined && rawMode !== '') {
      if (!isCaptureMode(rawMode)) throw new Error('Invalid captureMode');
      captureMode = rawMode;
    }
    skewMs = parseCaptureSkew(req.body?.skewMs);
    meta = parseCaptureMeta(req.body?.captureMeta);
  } catch (err) {
    await removeUploadedFile(file);
    throw badRequest(err instanceof Error ? err.message : 'Invalid capture metadata');
  }

  const sets = [`${photoColumn} = $1`];
  const params: unknown[] = [relPath];
  if (captureMode !== null) {
    params.push(captureMode);
    sets.push(`${metaColumns.mode} = $${params.length}`);
  }
  if (skewMs !== null) {
    params.push(skewMs);
    sets.push(`${metaColumns.skew} = $${params.length}`);
  }
  if (meta !== null) {
    params.push(JSON.stringify(meta));
    sets.push(`${metaColumns.meta} = $${params.length}::jsonb`);
  }
  params.push(recordId);

  let updated = 0;
  try {
    const result = await query(
      `update attendance set ${sets.join(', ')} where id = $${params.length}`,
      params,
    );
    updated = result.rowCount ?? 0;
  } catch (err) {
    await removeUploadedFile(file);
    throw err;
  }
  if (updated === 0) {
    await removeUploadedFile(file);
    throw notFound('Photo not found');
  }

  // A retake can upload the same slot with a different extension (e.g. WebP on
  // one browser, JPEG on another). Keep only the file the row now points at,
  // and remove the legacy selfie.webp alias for check-in/selfie.
  const dir = path.dirname(file.path);
  const keep = path.basename(file.path);
  for (const ext of ['.webp', '.jpg', '.jpeg', '.png']) {
    const candidate = path.join(dir, `${stage}-${kind}${ext}`);
    if (path.basename(candidate) !== keep) {
      await fs.promises.unlink(candidate).catch(() => { /* not present */ });
    }
  }
  if (stage === 'checkin' && kind === 'selfie') {
    await fs.promises.unlink(path.join(dir, 'selfie.webp')).catch(() => { /* legacy file */ });
  }

  res.json({ path: relPath, stage, kind });
}

/**
 * POST /api/uploads/photo/:recordId/:stage/:kind — the dual-camera endpoint.
 * stage = checkin | checkout, kind = selfie | context.
 */
router.post(
  '/photo/:recordId/:stage/:kind',
  requireAuth,
  perUserUploadLimiter,
  authorizePhotoUpload,
  upload.single('file'),
  restoreAuditContext,
  asyncHandler(async (req, res) => {
    await saveAttendancePhoto(
      req,
      res,
      (req as any).photoStage as CaptureStageKind,
      (req as any).photoKind as CapturePhotoKind,
    );
  }),
);

/**
 * POST /api/uploads/selfie/:recordId — legacy alias for
 * checkin/selfie; kept so an older client keeps working after the upgrade.
 */
router.post('/selfie/:recordId', requireAuth, perUserUploadLimiter, authorizeSelfieUpload, upload.single('file'), restoreAuditContext, asyncHandler(async (req, res) => {
  await saveAttendancePhoto(req, res, 'checkin', 'selfie');
}));

/**
 * GET /api/uploads/selfie-url/:recordId — mint short-lived tokenized URLs for
 * every photo on the record.
 *
 * Backward compatible: `url` is still the check-in selfie. The additional
 * contextUrl / checkoutUrl / checkoutContextUrl fields let the UI render the
 * rear photo and both check-out photos without extra round trips.
 * Only the record owner and privileged roles (ADMIN/HR/MANAGER) may mint.
 */
router.get('/selfie-url/:recordId', requireAuth, asyncHandler(async (req, res) => {
  const recordId = req.params.recordId;
  // Non-UUID ids would make Postgres throw 22P02 and surface as a 500.
  if (!UUID_RE.test(recordId)) {
    return res.json({ url: null, contextUrl: null, checkoutUrl: null, checkoutContextUrl: null });
  }
  const { rows } = await query(
    `select selfie, context_photo, checkout_selfie, checkout_context_photo,
            profile_id, employee_id
       from attendance where id = $1 limit 1`,
    [recordId],
  );
  const rec = rows[0];
  if (!rec) {
    return res.json({ url: null, contextUrl: null, checkoutUrl: null, checkoutContextUrl: null });
  }
  const allowed = await canReadAttendanceRecord(
    { id: req.user!.id, role: req.user!.role, organizationId: req.user!.organizationId },
    rec,
  );
  if (!allowed) {
    return res.json({ url: null, contextUrl: null, checkoutUrl: null, checkoutContextUrl: null });
  }
  const token = signFileToken(recordId);
  const origin = `${req.protocol}://${req.get('host')}`;
  const mint = (stage: CaptureStageKind, kind: CapturePhotoKind) =>
    `${origin}/api/uploads/photo/${recordId}/${stage}/${kind}?token=${token}`;
  res.json({
    url: rec.selfie ? mint('checkin', 'selfie') : null,
    contextUrl: rec.context_photo ? mint('checkin', 'context') : null,
    checkoutUrl: rec.checkout_selfie ? mint('checkout', 'selfie') : null,
    checkoutContextUrl: rec.checkout_context_photo ? mint('checkout', 'context') : null,
  });
}));

/**
 * Auth-gated attendance photo download (private; never static).
 * Accepts a Bearer access token OR a short-lived ?token= file token minted by
 * /selfie-url. Employees may only fetch their own record; ADMIN/HR/MANAGER
 * may fetch any. A valid file token is sufficient on its own.
 */
async function serveAttendancePhoto(
  req: any,
  res: any,
  stage: CaptureStageKind,
  kind: CapturePhotoKind,
): Promise<void> {
  const recordId = String(req.params.recordId ?? '');
  if (!UUID_RE.test(recordId) || !isCaptureStage(stage) || !isCapturePhotoKind(kind)) {
    throw notFound('Photo not found');
  }

  const header = req.headers.authorization;
  const queryToken = req.query.token as string | undefined;
  let bearerUserId: string | null = null;
  if (header?.startsWith('Bearer ')) {
    try {
      const payload = verifyToken(header.slice(7));
      // A logged-out (revoked) access token must not keep fetching private files.
      if (payload.type === 'access' && !(await isTokenRevoked(payload.jti))) {
        bearerUserId = payload.sub;
      }
    } catch { /* fall through to the scoped file token */ }
  }
  const tokenOk = typeof queryToken === 'string' && verifyFileToken(queryToken, recordId);
  if (!bearerUserId && !tokenOk) throw unauthorized('Authentication required');

  let isPrivileged = false;
  let userId: string | null = null;
  let bearerRole: string | null = null;
  if (bearerUserId) {
    try {
      const { rows } = await query(
        'select role, id, status, verified from profiles where id = $1 limit 1',
        [bearerUserId],
      );
      // This route bypasses requireAuth (file tokens must work without a
      // session), so it must apply the same account-state checks itself: an
      // offboarded/unverified account's still-unexpired token must not keep
      // fetching private attendance photos.
      if (rows[0] && rows[0].status !== 'INACTIVE' && rows[0].verified) {
        userId = rows[0].id;
        bearerRole = rows[0].role;
        // MANAGER is deliberately NOT privileged here: managers only see their
        // own team (checked below), matching GET /api/attendance scoping.
        isPrivileged = ADMIN_OR_HR.includes(rows[0].role);
      }
    } catch { /* fall through to token check */ }
  }

  const column = PHOTO_COLUMNS[stage][kind];
  const { rows } = await query(
    `select ${column} as photo, profile_id, employee_id from attendance where id = $1 limit 1`,
    [recordId],
  );
  const rec = rows[0];
  if (!rec?.photo) throw notFound('Photo not found');

  if (!isPrivileged && !tokenOk) {
    const allowed =
      !!userId &&
      !!bearerRole &&
      (await canReadAttendanceRecord(
        { id: userId, role: bearerRole, organizationId: null },
        rec,
      ));
    if (!allowed) throw notFound('Photo not found');
  }

  const abs = path.resolve(env.dataDir, String(rec.photo));
  const root = path.resolve(SELFIE_DIR);
  // Defence in depth: the DB path must stay inside the private selfie tree.
  if (abs !== root && !abs.startsWith(root + path.sep)) throw notFound('Photo not found');
  if (!fs.existsSync(abs)) {
    // A DB row pointing at a file that is not on disk means the data volume
    // lost uploads (bad restore, manual rm). Log it loudly with the record id
    // so the gap is visible in app.log instead of surfacing as a silent 404.
    logJsonError({
      event: 'photo_file_missing',
      record_id: recordId,
      stage,
      kind,
      path: String(rec.photo),
    });
    throw notFound('Photo file missing');
  }
  res.sendFile(abs);
}

/**
 * GET /api/uploads/photo/:recordId/:stage/:kind — searchable/downloadable
 * attendance photo (checkin or checkout, selfie or context).
 */
router.get('/photo/:recordId/:stage/:kind', asyncHandler(async (req, res) => {
  const stage = req.params.stage;
  const kind = req.params.kind;
  if (!isCaptureStage(stage) || !isCapturePhotoKind(kind)) throw notFound('Photo not found');
  await serveAttendancePhoto(req, res, stage, kind);
}));

/**
 * GET /api/uploads/selfie/:recordId — legacy alias for checkin/selfie.
 */
router.get('/selfie/:recordId', asyncHandler(async (req, res) => {
  await serveAttendancePhoto(req, res, 'checkin', 'selfie');
}));

export default router;
