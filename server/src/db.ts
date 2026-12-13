import { AsyncLocalStorage } from 'async_hooks';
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

// ── request-scoped audit context ───────────────────────────────────────────
/**
 * Who/what is executing the current request, propagated through async calls
 * with AsyncLocalStorage. The per-table audit triggers read the actor from
 * PostgreSQL session settings (app.actor_id, …); this context is what lets
 * db.query() apply those settings to the same session/transaction that runs
 * the statement.
 *
 * Cron jobs, seeds and other out-of-request work simply have no store: their
 * writes are audited with a NULL actor ("System").
 */
export interface AuditContext {
  actorId?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  organizationId?: string | null;
  requestId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

const auditContextStorage = new AsyncLocalStorage<AuditContext>();

/** Run `fn` (usually the rest of an Express middleware chain) with an audit context. */
export function runWithAuditContext<T>(context: AuditContext, fn: () => T): T {
  return auditContextStorage.run(context, fn);
}

/** The audit context of the current async execution, if any. */
export function getAuditContext(): AuditContext | undefined {
  return auditContextStorage.getStore();
}

/**
 * Apply all audit settings to *this* Postgres session with is_local = true, so
 * they live exactly as long as the surrounding transaction (or implicit
 * transaction) and never leak onto another request when the pool reuses the
 * connection.
 *
 * Values are always parameters — never string-interpolated.
 */
async function applyAuditSettings(client: PoolClient, context: AuditContext): Promise<void> {
  await client.query(
    `select set_config('app.actor_id', $1, true),
            set_config('app.actor_email', $2, true),
            set_config('app.actor_role', $3, true),
            set_config('app.organization_id', $4, true),
            set_config('app.request_id', $5, true),
            set_config('app.ip', $6, true),
            set_config('app.user_agent', $7, true)`,
    [
      context.actorId ?? '',
      context.actorEmail ?? '',
      context.actorRole ?? '',
      context.organizationId ?? '',
      context.requestId ?? '',
      context.ip ?? '',
      context.userAgent ?? '',
    ],
  );
}

/**
 * Run one statement with the current audit context applied.
 * A dedicated client + explicit transaction is required: set_config(..., true)
 * is transaction-local, so the statement must share the transaction that sets
 * it. Without a context the fast pool path is byte-for-byte the previous
 * behaviour.
 */
async function queryWithAuditContext<T extends QueryResultRow>(
  text: string,
  params: unknown[],
  context: AuditContext,
): Promise<QueryResult<T>> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await applyAuditSettings(client, context);
    const result = await client.query<T>(text, params as any[]);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* connection already broken — release destroys it below */
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<QueryResult<T>> {
  const context = auditContextStorage.getStore();
  if (!context) return pool.query<T>(text, params as any[]);
  return queryWithAuditContext<T>(text, params, context);
}

/** Run a series of statements on one connection inside a transaction. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  const context = auditContextStorage.getStore();
  try {
    await client.query('BEGIN');
    if (context) await applyAuditSettings(client, context);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // If the connection died mid-transaction the ROLLBACK throws too; never let
    // that replace the real error (and its code mapping).
    try {
      await client.query('ROLLBACK');
    } catch {
      /* connection already gone */
    }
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
