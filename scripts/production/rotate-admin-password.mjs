#!/usr/bin/env node
/**
 * Rotate (set) the password of an ADMIN account with a bcrypt hash.
 *
 *   node scripts/production/rotate-admin-password.mjs admin@example.com
 *   node scripts/production/rotate-admin-password.mjs admin@example.com --stdin
 *   FM_NEW_PASSWORD=... node scripts/production/rotate-admin-password.mjs admin@example.com --yes
 *
 * The password is NEVER printed or logged. Interactive mode prompts twice with
 * hidden input; --stdin reads one line from stdin; env var FM_NEW_PASSWORD is
 * for automation (prefer --stdin in scripts so it does not land in the
 * process environment of other users).
 *
 * Options:
 *   --url <DATABASE_URL>  connection string (default: DATABASE_URL or .env)
 *   --stdin               read the new password from stdin (one line)
 *   --yes                 skip the interactive confirmation prompt
 *   --dry-run             validate the account but do not write
 *
 * Existing JWT sessions are NOT invalidated by a password change (tokens are
 * stateless and signed); they expire on their own. To revoke every session at
 * once, rotate JWT_SECRET — see docs/production/SECURITY.md.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const require = createRequire(path.join(REPO_ROOT, 'server', 'package.json'));
const { Client } = require('pg');
const bcrypt = require('bcryptjs');

const MIN_LENGTH = 8;

function usage() {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
}

function parseArgs(argv) {
  const opts = { email: '', url: '', stdin: false, yes: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') opts.url = argv[++i];
    else if (a === '--stdin') opts.stdin = true;
    else if (a === '--yes') opts.yes = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '-h' || a === '--help') { usage(); process.exit(0); }
    else if (a.startsWith('--')) { console.error('Unknown option: ' + a); process.exit(2); }
    else if (!opts.email) opts.email = a;
    else { console.error('Unexpected argument: ' + a); process.exit(2); }
  }
  if (!opts.email || !opts.email.includes('@')) {
    console.error('Usage: node scripts/production/rotate-admin-password.mjs <admin-email> [options]');
    process.exit(2);
  }
  return opts;
}

function readEnvDatabaseUrl() {
  try {
    const env = readFileSync(path.join(REPO_ROOT, '.env'), 'utf8');
    for (const line of env.split(/\r?\n/)) {
      const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+)\s*$/);
      if (m) return m[1].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env */ }
  return '';
}

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('No TTY for a hidden prompt — use --stdin or FM_NEW_PASSWORD.'));
      return;
    }
    process.stdout.write(question);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\n' || ch === '\r' || ch === '\u0004') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

function readLineFromStdin() {
  return new Promise((resolve) => {
    let value = '';
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => { value = line; rl.close(); });
    rl.on('close', () => resolve(value.replace(/\r$/, '')));
  });
}

async function confirm(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => { rl.close(); resolve(answer.trim().toLowerCase()); });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const url = opts.url || process.env.DATABASE_URL || readEnvDatabaseUrl();
  if (!url) {
    console.error('No DATABASE_URL. Pass --url, set DATABASE_URL, or add it to .env.');
    process.exit(2);
  }

  let password = process.env.FM_NEW_PASSWORD || '';
  if (!password) password = opts.stdin ? await readLineFromStdin() : await promptHidden('New password: ');
  if (password.length < MIN_LENGTH) {
    console.error('Password must be at least ' + MIN_LENGTH + ' characters.');
    process.exit(1);
  }
  if (!opts.stdin && !process.env.FM_NEW_PASSWORD) {
    const again = await promptHidden('Repeat password: ');
    if (again !== password) {
      console.error('Passwords do not match.');
      process.exit(1);
    }
  }

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const found = await client.query(
      'select id, email, role, status from profiles where lower(email) = lower($1) limit 1',
      [opts.email],
    );
    if (found.rows.length === 0) {
      console.error('No profile with email ' + opts.email);
      process.exit(1);
    }
    const profile = found.rows[0];
    if (profile.role !== 'ADMIN') {
      console.error('Refusing: ' + profile.email + ' is ' + profile.role + ', not ADMIN.');
      console.error('(This script is for admin password rotation; use the in-app reset for staff.)');
      process.exit(1);
    }
    console.log('Admin account: ' + profile.email + ' [' + profile.status + ']');

    if (!opts.yes) {
      const answer = await confirm('Set a new password for this admin? Type "yes" to continue: ');
      if (answer !== 'yes') {
        console.log('Aborted.');
        process.exit(1);
      }
    }

    const hash = await bcrypt.hash(password, 10);
    if (opts.dryRun) {
      console.log('DRY RUN — hash computed (bcrypt cost 10), nothing written.');
      return;
    }
    const updated = await client.query(
      'update profiles set password_hash = $1, updated = now() where id = $2',
      [hash, profile.id],
    );
    console.log('Password updated for ' + profile.email + ' (' + updated.rowCount + ' row).');
    console.log('The new password is not printed. Existing JWT sessions stay valid until they expire.');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('rotate-admin-password failed: ' + (err && err.message ? err.message : err));
  process.exit(1);
});
