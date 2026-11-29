import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { env } from './env';

export const pool = new Pool({
  connectionString: env.databaseUrl,
  max: 10,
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
