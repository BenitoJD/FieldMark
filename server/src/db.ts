import { Pool, PoolClient, QueryResult, QueryResultRow, PoolConfig } from 'pg';
import { env } from './env';

/**
 * Connection pool (hardened):
 *  - max / idle / connect timeouts are configurable and finite
 *  - allowExitOnIdle lets a drained process exit without hanging
 *  - statement_timeout + idle_in_transaction_session_timeout + application_name
 *    are sent as PostgreSQL startup parameters (race-free — unlike running
 *    "SET" after connect, which can interleave with the first user query)
 *  - optional TLS via DATABASE_SSL / DATABASE_SSL_REJECT_UNAUTHORIZED
 */
const poolConfig: PoolConfig = {
  connectionString: env.databaseUrl,
  max: env.dbPoolMax,
  idleTimeoutMillis: env.dbIdleTimeoutMs,
  connectionTimeoutMillis: env.dbConnectionTimeoutMs,
  allowExitOnIdle: true,
  application_name: 'gracewood-hr',
  statement_timeout: env.dbStatementTimeoutMs,
  idle_in_transaction_session_timeout: env.dbStatementTimeoutMs * 2,
};
if (env.databaseSsl) {
  poolConfig.ssl = { rejectUnauthorized: env.databaseSslRejectUnauthorized };
}

export const pool = new Pool(poolConfig);

/**
 * A pool 'error' event (idle backend killed by the server, network blip,
 * failover) must be logged, never crash the process. The pool reconnects
 * lazily on the next checkout.
 */
pool.on('error', (err) => {
  console.error(
    '[db] idle client error:',
    err instanceof Error ? err.message : String(err),
  );
});

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<QueryResult<T>> {
  return pool.query<T>(text, params as any[]);
}

/** Run a series of statements on one connection inside a transaction. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Readiness probe: a cheap round-trip that must answer quickly even when the
 * database is down (the pool's connect timeout is longer than this budget, so
 * the probe wraps the query in its own timeout instead of hanging a request).
 */
export async function checkDbReady(
  timeoutMs: number = env.dbReadyTimeoutMs,
): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const probe = pool.query('select 1 as ok');
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('database readiness check timed out after ' + timeoutMs + 'ms')),
        timeoutMs,
      );
      timer.unref?.();
    });
    await Promise.race([probe, timeout]);
    return { ok: true, latencyMs: Date.now() - started };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Drain the pool (graceful shutdown). Safe to call more than once. */
export async function closePool(): Promise<void> {
  await pool.end();
}

/** The single company row. The app is single-org; this is cached per process. */
let orgIdCache: string | null = null;

export async function getOrgId(): Promise<string> {
  if (orgIdCache) return orgIdCache;
  const { rows } = await query<{ id: string }>('select id from organizations order by created limit 1');
  if (rows.length === 0) {
    throw new Error('No organization exists — run the seed script first');
  }
  orgIdCache = rows[0].id;
  return orgIdCache;
}

export function resetOrgCache(): void {
  orgIdCache = null;
}

export async function initSchema(): Promise<void> {
  const fs = await import('fs');
  const path = await import('path');
  const sqlPath = path.join(__dirname, 'db', 'init.sql');
  const sql = fs.readFileSync(sqlPath, 'utf-8');
  await pool.query(sql);
}
