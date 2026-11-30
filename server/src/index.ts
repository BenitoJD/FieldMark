import express from 'express';
import multer from 'multer';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { env } from './env';
import { initSchema, query } from './db';
import { startCron } from './cron';
import authRoutes from './routes/auth.routes';
import employeesRoutes from './routes/employees.routes';
import uploadsRoutes from './routes/uploads.routes';
import pingsRoutes from './routes/pings.routes';
import attendanceRoutes from './routes/attendance.routes';
import leavesRoutes from './routes/leaves.routes';
import notificationsRoutes from './routes/notifications.routes';
import settingsRoutes from './routes/settings.routes';
import organizationsRoutes from './routes/organizations.routes';
import { shiftsRouter, teamsRouter, announcementsRouter, reviewCyclesRouter, reviewsRouter, auditRouter } from './routes/resources.routes';
import { HttpError } from './util';

async function main(): Promise<void> {
  await initSchema();

  // Auto-seed an empty database (org + admin + defaults) so a fresh
  // `docker compose up` is usable without a manual seed step.
  const { rows: orgRows } = await query('select count(*)::int as count from organizations');
  if (orgRows[0].count === 0) {
    const { seedAll } = await import('./db/seed');
    await seedAll();
    console.log('[server] database was empty — seeded automatically');
  }

  startCron();

  const app = express();
  app.disable('x-powered-by');
  // Behind Caddy (TLS termination): honor X-Forwarded-Proto so minted
  // selfie URLs use https and never become mixed content.
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Baseline security headers (static files included).
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // CORS: the SPA may live on a different origin in dev; in production the
  // same server usually serves it, making CORS moot.
  app.use(cors({
    origin: env.corsOrigins.includes('*') ? true : env.corsOrigins,
    credentials: false,
  }));

  // Public files (avatars, org logos) — non-sensitive, mirror upstream's
  // public buckets. Selfies are NOT exposed here (data/selfies is private,
  // served only via /api/uploads/selfie with auth or a scoped token).
  app.use('/files/avatars', express.static(path.join(env.dataDir, 'avatars')));
  app.use('/files/logos', express.static(path.join(env.dataDir, 'logos')));

  app.use('/api/auth', authRoutes);
  app.use('/api/employees', employeesRoutes);
  app.use('/api/uploads', uploadsRoutes);
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/pings', pingsRoutes);
  app.use('/api/leaves', leavesRoutes);
  app.use('/api/notifications', notificationsRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/organizations', organizationsRoutes);
  app.use('/api/shifts', shiftsRouter);
  app.use('/api/teams', teamsRouter);
  app.use('/api/announcements', announcementsRouter);
  app.use('/api/review-cycles', reviewCyclesRouter);
  app.use('/api/reviews', reviewsRouter);
  app.use('/api/audit', auditRouter);

  app.get('/api/health', (_req, res) => res.json({ ok: true, app: 'gracewood-hr' }));

  // Production: serve the built SPA. Client-side routing is hash-based,
  // so any unknown non-API GET falls through to index.html.
  const spaIndex = path.join(env.staticDir, 'index.html');
  if (fs.existsSync(spaIndex)) {
    app.use(express.static(env.staticDir, { index: false }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(spaIndex);
    });
  }

  // 404 for unknown API routes
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // Error handler
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    const name = (err as any)?.name ?? '';
    const code = (err as any)?.code ?? '';
    // Malformed JWTs → 401; invalid uuid / bad enum casts → 400
    if (err instanceof multer.MulterError || /Only .*images are allowed/.test(String((err as any)?.message ?? ''))) {
      return res.status(400).json({ error: (err as Error).message });
    }
    if (name === 'JsonWebTokenError' || name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    if (code === '22P02' || code === '22007' || code === '22008') {
      return res.status(400).json({ error: 'Invalid identifier or date format' });
    }
    if (code === '23514') {
      return res.status(400).json({ error: 'Invalid value (database constraint)' });
    }
    if (code === '23505') {
      return res.status(400).json({ error: 'A record with this unique value already exists' });
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    console.error('[server] error:', err);
    return res.status(500).json({ error: message });
  });

  app.listen(env.port, () => {
    console.log(`[server] Grace Wood Industry HR listening on http://localhost:${env.port}`);
  });
}

main().catch(err => {
  console.error('[server] fatal:', err);
  process.exit(1);
});
