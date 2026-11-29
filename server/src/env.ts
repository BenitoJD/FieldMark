import path from 'path';

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const env = {
  port: parseInt(process.env.PORT ?? '8080', 10),
  databaseUrl: required('DATABASE_URL', 'postgres://gracewood:gracewood@localhost:5432/gracewood'),
  jwtSecret: required('JWT_SECRET', 'dev-only-secret-change-me'),
  jwtAccessTtl: process.env.JWT_ACCESS_TTL ?? '15m',
  jwtRefreshTtl: process.env.JWT_REFRESH_TTL ?? '30d',
  corsOrigins: (process.env.CORS_ORIGINS ?? '*').split(',').map(s => s.trim()),
  // Where uploaded files live (selfies/avatars/logos). Docker mounts this as a volume.
  dataDir: path.resolve(process.env.DATA_DIR ?? path.join(__dirname, '..', 'data')),
  // Bootstrap admin created by the seed script
  seedAdminEmail: process.env.SEED_ADMIN_EMAIL ?? 'admin@gracewood.example',
  seedAdminPassword: process.env.SEED_ADMIN_PASSWORD ?? 'gracewood123',
  orgName: process.env.ORG_NAME ?? 'Grace Wood Industry',
  // Serve the built SPA from dist/public when present (production mode)
  staticDir: process.env.STATIC_DIR ?? path.join(__dirname, '..', '..', 'dist'),
};

export type Env = typeof env;
