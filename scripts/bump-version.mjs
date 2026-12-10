#!/usr/bin/env node
/**
 * Bump the app version in one place (version.json).
 *
 * The same file feeds the web bundle (vite define), the Android manifest
 * (gradle reads it), the release publisher and the server's /api/app/release
 * response, so the app and its update manifest can never disagree.
 *
 * Usage:
 *   node scripts/bump-version.mjs patch          # 1.1.0 -> 1.1.1
 *   node scripts/bump-version.mjs minor          # 1.1.0 -> 1.2.0
 *   node scripts/bump-version.mjs major          # 1.1.0 -> 2.0.0
 *   node scripts/bump-version.mjs --set 2.3.4    # explicit version
 *   node scripts/bump-version.mjs --code 42      # explicit Android versionCode
 *
 * Every bump also increments the Android versionCode (unless --code is given):
 * Android only installs an update when versionCode increases, so forgetting it
 * would silently strand every installed device on the old build.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const versionFile = path.join(root, 'version.json');

function fail(message) {
  console.error('bump-version: ' + message);
  process.exit(1);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    fail('cannot read ' + path.relative(root, file) + ': ' + err.message);
  }
}

function parseSemver(value, label) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value || '').trim());
  if (!match) fail(label + ' must be a semver version like 1.2.3 (got "' + value + '")');
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || '',
  };
}

const args = process.argv.slice(2);
const current = readJson(versionFile);
const version = parseSemver(current.version, 'version.json version');
const android = current.android && typeof current.android === 'object' ? current.android : {};

let nextVersion = null;
let nextCode = null;

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--set') {
    nextVersion = parseSemver(args[++i], '--set');
  } else if (arg === '--code') {
    const raw = args[++i];
    if (!/^\d+$/.test(String(raw || '')) || Number(raw) < 1) fail('--code must be a positive integer');
    nextCode = Number(raw);
  } else if (arg === 'patch' || arg === 'minor' || arg === 'major') {
    nextVersion = { ...version };
    if (arg === 'major') {
      nextVersion.major += 1;
      nextVersion.minor = 0;
      nextVersion.patch = 0;
    } else if (arg === 'minor') {
      nextVersion.minor += 1;
      nextVersion.patch = 0;
    } else {
      nextVersion.patch += 1;
    }
    nextVersion.prerelease = '';
  } else if (arg === '--help' || arg === '-h') {
    console.log('Usage: node scripts/bump-version.mjs <patch|minor|major|--set X.Y.Z|--code N>');
    process.exit(0);
  } else {
    fail('unknown argument "' + arg + '" (use --help)');
  }
}

if (!nextVersion && nextCode === null) {
  fail('nothing to do — pass patch, minor, major, --set X.Y.Z or --code N');
}

const versionString = nextVersion
  ? [nextVersion.major, nextVersion.minor, nextVersion.patch].join('.') + (nextVersion.prerelease ? '-' + nextVersion.prerelease : '')
  : current.version;

const currentCode = Number.isInteger(android.versionCode) ? android.versionCode : 0;
const versionCode = nextCode !== null ? nextCode : Math.max(currentCode + 1, 1);

if (versionCode <= currentCode && nextVersion) {
  fail(
    'versionCode must increase for Android to accept the update ' +
      '(current ' + currentCode + ', next ' + versionCode + ')',
  );
}

const next = {
  version: versionString,
  android: {
    versionCode,
    versionName: versionString,
  },
};

fs.writeFileSync(versionFile, JSON.stringify(next, null, 2) + '\n');
console.log('version.json: ' + current.version + ' (' + currentCode + ') -> ' + versionString + ' (' + versionCode + ')');
