import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { env } from './env';
import { initSchema } from './db';
import authRoutes from './routes/auth.routes';
import employeesRoutes from './routes/employees.routes';
import uploadsRoutes from './routes/uploads.routes';
import { HttpError } from './util';

async function main(): Promise<void> {
  await initSchema();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  // CORS: the SPA may live on a different origin in dev; in production the
  // same server usually serves it, making CORS moot.
  app.use(cors({
    origin: env.corsOrigins.includes('*') ? true : env.corsOrigins,
    credentials: false,
  }));

  // Public files (avatars, logos) are auth-gated inside uploads.routes.
  app.use('/api/auth', authRoutes);
  app.use('/api/employees', employeesRoutes);
  app.use('/api/uploads', uploadsRoutes);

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
