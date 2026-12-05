#!/usr/bin/env node
/**
 * Remove the known demo accounts (%@gw.demo) from a Grace Wood Industry HR
 * database — safely.
 *
 * Dry run by default (opens a transaction, deletes, reports, then ROLLBACKs):
 *   node scripts/production/remove-demo-accounts.mjs
 * Apply for real:
 *   node scripts/production/remove-demo-accounts.mjs --apply
 *
 * Options:
 *   --apply              commit the deletion (default: dry run)
 *   --domain <d>         demo email domain (default: gw.demo)
 *   --url <DATABASE_URL> connection string (default: DATABASE_URL env or .env)
 *
 * Safety rules:
 *   • refuses to run when it would leave the organization without an ADMIN;
 *   • runs in ONE transaction — dry run always rolls back, apply commits;
 *   • deletes only accounts on the configured demo domain, never seeded real
 *     staff accounts;
 *   • cascade deletes attendance/notifications/pings (FK ON DELETE CASCADE)
 *     and explicitly cleans revoked_tokens rows for the removed users.
 *
 * No dependencies are added to the root project: pg and bcryptjs are resolved
 * from server/node_modules (the API's own lockfile).
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const require = createRequire(path.join(REPO_ROOT, 'server', 'package.json'));
const { Client } = require('pg');

function parseArgs(argv) {
  const opts = { apply: false, domain: 'gw.demo', url: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opts.apply = true;
    else if (a === '--domain') opts.domain = argv[++i];
    else if (a === '--url') opts.url = argv[++i];
    else if (a === '-h' || a === '--help') {
      console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
      process.exit(0);
    } else {
      console.error('Unknown argument: ' + a + ' (try --help)');
      process.exit(2);
    }
  }
  if (!opts.domain || opts.domain.includes('%')) {
    console.error('--domain must be a plain domain like gw.demo');
    process.exit(2);
  }
  return opts;
}

/** Minimal .env reader — DATABASE_URL only, no dependency on dotenv. */
function readEnvDatabaseUrl() {
  try {
    const env = readFileSync(path.join(REPO_ROOT, '.env'), 'utf8');
    for (const line of env.split(/\r?\n/)) {
      const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+)\s*$/);
      if (m) return m[1].replace(/^["']|["']$/g, '');
    }
  } catch {
    /* no .env — fine */
  }
  return '';
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const url = opts.url || process.env.DATABASE_URL || readEnvDatabaseUrl();
  if (!url) {
    console.error('No DATABASE_URL. Pass --url, set DATABASE_URL, or add it to .env.');
    process.exit(2);
  }

  const client = new Client({ connectionString: url });
  await client.connect();

  const pattern = '%@' + opts.domain;
  try {
    const targets = await client.query(
      'select id, email, role, name from profiles where email ilike $1 order by email',
      [pattern],
    );
    if (targets.rows.length === 0) {
      console.log('No demo accounts found for ' + pattern + ' — nothing to do.');
      return;
    }

    const ids = targets.rows.map((r) => r.id);
    const remainingAdmins = await client.query(
      "select count(*)::int as n from profiles where role = 'ADMIN' and not (id = any($1::uuid[]))",
      [ids],
    );
    const adminCount = remainingAdmins.rows[0].n;
    console.log('Demo accounts to remove (' + targets.rows.length + '):');
    for (const r of targets.rows) {
      console.log('  ' + r.email + '  [' + r.role + ']' + (r.name ? '  ' + r.name : ''));
    }
    console.log('ADMIN accounts remaining after removal: ' + adminCount);
    if (adminCount === 0) {
      console.error('REFUSING: this would delete the last ADMIN account. Create/promote an admin first.');
      process.exit(1);
    }

    await client.query('begin');
    const revoked = await client.query('delete from revoked_tokens where user_id = any($1::uuid[])', [ids]);
    const deleted = await client.query('delete from profiles where id = any($1::uuid[])', [ids]);
    console.log('');
    console.log('Deleted profiles: ' + deleted.rowCount + ' | revoked-token rows: ' + revoked.rowCount);

    if (opts.apply) {
      await client.query('commit');
      console.log('APPLIED — demo accounts removed.');
    } else {
      await client.query('rollback');
      console.log('DRY RUN — rolled back, nothing was changed. Re-run with --apply to commit.');
    }
  } catch (err) {
    try { await client.query('rollback'); } catch { /* ignore */ }
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('remove-demo-accounts failed: ' + (err && err.message ? err.message : err));
  process.exit(1);
});
