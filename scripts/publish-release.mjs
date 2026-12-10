#!/usr/bin/env node
/**
 * Publish an Android release to the update server.
 *
 *   node scripts/publish-release.mjs --apk android/app/build/outputs/apk/release/app-release.apk
 *   node scripts/publish-release.mjs --apk <apk> --host root@hr.example.com --notes "Fixes check-in"
 *   node scripts/publish-release.mjs --apk <apk> --mandatory --min-version-code 1
 *
 * What it does:
 *   1. verifies the APK is signed with the pinned release certificate;
 *   2. checks that the APK's versionCode/versionName match version.json;
 *   3. copies it to a versioned filename and writes android.json;
 *   4. uploads the APK first, then the manifest (so no client can ever see a
 *      manifest pointing at a file that is not there yet).
 *
 * Without --host it only prepares the files locally (releases/publish/) and
 * prints the exact commands to upload them.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_APK_BYTES = 200 * 1024 * 1024;
const PINNED_CERT_FILE = path.join(root, 'android', 'signing-cert.sha256');

function fail(message) {
  console.error('publish-release: ' + message);
  process.exit(1);
}

function parseArgs(argv) {
  const options = {
    apk: null,
    notes: '',
    mandatory: false,
    cellularDownload: false,
    minVersionCode: null,
    host: null,
    remoteDir: '/opt/fieldmark/releases',
    sshKey: null,
    outDir: path.join(root, 'releases', 'publish'),
    dryRun: false,
    requireSignatureCheck: false,
    force: false,
    skipIfPublished: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) fail('missing value for ' + arg);
      return value;
    };
    switch (arg) {
      case '--apk':
        options.apk = path.resolve(root, next());
        break;
      case '--notes':
        options.notes = next();
        break;
      case '--mandatory':
        options.mandatory = true;
        break;
      case '--cellular-download':
        options.cellularDownload = true;
        break;
      case '--min-version-code':
        options.minVersionCode = Number(next());
        if (!Number.isInteger(options.minVersionCode) || options.minVersionCode < 1) {
          fail('--min-version-code must be a positive integer');
        }
        break;
      case '--host':
        options.host = next();
        break;
      case '--remote-dir':
        options.remoteDir = next();
        break;
      case '--ssh-key':
        options.sshKey = path.resolve(next());
        break;
      case '--out':
        options.outDir = path.resolve(next());
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--require-signature-check':
        // CI uses this: never publish an APK whose signature could not be
        // verified against the pinned certificate.
        options.requireSignatureCheck = true;
        break;
      case '--force':
        // Replace an already-published versionCode (hotfix re-publish).
        options.force = true;
        break;
      case '--skip-if-published':
        // CI uses this: pushing a code change without a version bump must not
        // overwrite the release installed phones are already running.
        options.skipIfPublished = true;
        break;
      case '--help':
      case '-h':
        console.log(
          [
            'Usage: node scripts/publish-release.mjs --apk <path> [options]',
            '',
            '  --notes <text>            Release notes shown in the app',
            '  --mandatory               Force the update (no dismiss)',
            '  --cellular-download       Let the app download the APK on mobile data too',
            '  --min-version-code <n>    Installed builds below n must update',
            '  --host <user@host>        Upload over SSH (e.g. root@hr.example.com)',
            '  --remote-dir <path>       Default /opt/fieldmark/releases',
            '  --ssh-key <path>          Private key for ssh/scp',
            '  --out <dir>               Local staging dir (default releases/publish)',
            '  --dry-run                 Validate and write locally, never upload',
            '  --require-signature-check Fail when apksigner is unavailable',
            '  --force                   Replace an already-published versionCode',
            '  --skip-if-published       Exit 0 when this versionCode is already live',
          ].join('\n'),
        );
        process.exit(0);
        break;
      default:
        fail('unknown argument "' + arg + '" (use --help)');
    }
  }
  return options;
}

function findBuildTool(name) {
  const sdkCandidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    readLocalPropertiesSdk(),
    '/opt/homebrew/share/android-commandlinetools',
    '/usr/local/share/android-commandlinetools',
  ].filter(Boolean);

  for (const sdk of sdkCandidates) {
    const buildTools = path.join(sdk, 'build-tools');
    if (!fs.existsSync(buildTools)) continue;
    const versions = fs
      .readdirSync(buildTools)
      .filter(v => /^\d+(\.\d+)+$/.test(v))
      .sort((a, b) => {
        const pa = a.split('.').map(Number);
        const pb = b.split('.').map(Number);
        for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
          const diff = (pb[i] || 0) - (pa[i] || 0);
          if (diff !== 0) return diff;
        }
        return 0;
      });
    for (const version of versions) {
      const candidate = path.join(buildTools, version, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function readLocalPropertiesSdk() {
  try {
    const text = fs.readFileSync(path.join(root, 'android', 'local.properties'), 'utf8');
    const match = /^sdk\.dir=(.+)$/m.exec(text);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

function run(file, args) {
  return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function verifySignature(apk) {
  const apksigner = findBuildTool('apksigner');
  if (!apksigner) {
    console.warn('! apksigner not found — signature could not be verified.');
    return null;
  }
  let output = '';
  try {
    output = run(apksigner, ['verify', '--print-certs', apk]);
  } catch (error) {
    const details = (error.stdout || '') + (error.stderr || '') + (error.message || '');
    fail('the APK is not correctly signed:\n' + details.trim());
  }
  const match = /certificate SHA-256 digest:\s*([0-9a-f]{64})/i.exec(output);
  if (!match) fail('could not read the APK signing certificate.');
  return match[1].toLowerCase();
}

function pinnedCertificate() {
  try {
    const text = fs.readFileSync(PINNED_CERT_FILE, 'utf8');
    const line = text
      .split('\n')
      .map(l => l.trim())
      .find(l => l && !l.startsWith('#'));
    return line ? line.toLowerCase() : null;
  } catch {
    return null;
  }
}

function checkCertificate(cert) {
  if (!cert) return;
  const pinned = pinnedCertificate();
  if (!pinned) {
    fs.writeFileSync(
      PINNED_CERT_FILE,
      '# Release signing certificate (SHA-256) — commit this file.\n' +
        '# Every future APK must be signed with this key or installed devices\n' +
        '# will refuse the update ("App not installed").\n' + cert + '\n',
    );
    console.log('Pinned release certificate: ' + cert);
    console.log('  -> commit android/signing-cert.sha256');
    return;
  }
  if (pinned !== cert) {
    fail(
      'the APK is signed with a DIFFERENT key than the pinned release certificate.\n' +
        '  pinned:  ' + pinned + '\n' +
        '  this APK: ' + cert + '\n' +
        'Installed devices would reject this update. Restore the original keystore.',
    );
  }
}

function verifyVersion(apk, expectedCode, expectedName) {
  const aapt2 = findBuildTool('aapt2');
  if (!aapt2) {
    console.warn('! aapt2 not found — APK version could not be cross-checked.');
    return;
  }
  let output = '';
  try {
    output = run(aapt2, ['dump', 'badging', apk]);
  } catch {
    console.warn('! aapt2 could not read the APK — version not cross-checked.');
    return;
  }
  const codeMatch = /versionCode='(\d+)'/.exec(output);
  const nameMatch = /versionName='([^']*)'/.exec(output);
  const code = codeMatch ? Number(codeMatch[1]) : null;
  const name = nameMatch ? nameMatch[1] : null;
  if (code !== null && code !== expectedCode) {
    fail('APK versionCode is ' + code + ' but version.json says ' + expectedCode + '. Rebuild before publishing.');
  }
  if (name !== null && name !== expectedName) {
    fail('APK versionName is "' + name + '" but version.json says "' + expectedName + '". Rebuild before publishing.');
  }
  console.log('Verified APK version: ' + expectedName + ' (' + expectedCode + ')');
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.apk) fail('--apk <path> is required (use --help)');
  if (!fs.existsSync(options.apk)) fail('APK not found: ' + options.apk);

  const versionInfo = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf8'));
  const versionCode = Number(versionInfo.android?.versionCode ?? 0);
  const versionName = versionInfo.android?.versionName ?? versionInfo.version;
  if (!Number.isInteger(versionCode) || versionCode < 1) {
    fail('version.json is missing android.versionCode — run scripts/bump-version.mjs first');
  }

  const stat = fs.statSync(options.apk);
  if (stat.size <= 0) fail('APK is empty');
  if (stat.size > MAX_APK_BYTES) fail('APK is larger than the 200 MB limit');

  verifyVersion(options.apk, versionCode, versionName);
  const certificate = verifySignature(options.apk);
  if (!certificate && options.requireSignatureCheck) {
    fail('apksigner was not found, so the signing certificate could not be verified.');
  }
  checkCertificate(certificate);

  const fileName = 'gracewood-hr-' + versionName + '-' + versionCode + '.apk';
  const sha256 = await sha256File(options.apk);

  const manifest = {
    versionCode,
    versionName,
    url: '/downloads/android/' + fileName,
    sha256,
    size: stat.size,
    notes: options.notes ? String(options.notes).trim().slice(0, 2000) : null,
    mandatory: options.mandatory,
    autoDownloadOnCellular: options.cellularDownload === true,
    minSupportedVersionCode: options.minVersionCode,
    publishedAt: new Date().toISOString(),
  };

  fs.mkdirSync(options.outDir, { recursive: true });
  const localApk = path.join(options.outDir, fileName);
  fs.copyFileSync(options.apk, localApk);
  const localManifest = path.join(options.outDir, 'android.json');
  fs.writeFileSync(localManifest, JSON.stringify(manifest, null, 2) + '\n');

  console.log('');
  console.log('Release prepared:');
  console.log('  ' + path.relative(root, localApk) + '  (' + (stat.size / (1024 * 1024)).toFixed(1) + ' MB)');
  console.log('  ' + path.relative(root, localManifest));
  console.log('  sha256 ' + sha256);
  console.log('  version ' + versionName + ' (' + versionCode + ')' + (options.mandatory ? ' — mandatory' : ''));

  if (!options.host || options.dryRun) {
    console.log('');
    console.log('Not uploaded (no --host or --dry-run). Upload manually with:');
    console.log(
      '  scp ' + path.relative(root, localApk) + ' ' + (options.host || 'user@host') + ':' + options.remoteDir + '/',
    );
    console.log(
      '  scp ' + path.relative(root, localManifest) + ' ' + (options.host || 'user@host') + ':' + options.remoteDir + '/android.json',
    );
    return;
  }

  const sshTarget = options.host;
  const keyArgs = options.sshKey ? ['-i', options.sshKey] : [];
  const remoteTmp = options.remoteDir + '/.upload-' + Date.now();

  // Never overwrite a release that installed phones are already running.
  // A push without a version bump must not replace the live APK bytes.
  let remoteCode = null;
  try {
    const remote = run('ssh', [
      ...keyArgs,
      sshTarget,
      'cat ' + shellQuote(options.remoteDir + '/android.json'),
    ]);
    const parsed = JSON.parse(remote);
    remoteCode = Number.isInteger(parsed.versionCode) ? parsed.versionCode : null;
  } catch {
    remoteCode = null; // nothing published yet
  }

  if (remoteCode !== null && remoteCode > versionCode) {
    fail(
      'the server already publishes Android versionCode ' + remoteCode +
        ', but version.json says ' + versionCode + '. Bump version.json before publishing.',
    );
  }
  if (remoteCode !== null && remoteCode === versionCode) {
    if (options.skipIfPublished) {
      console.log(
        'Android versionCode ' + versionCode + ' is already published — nothing to upload.',
      );
      return;
    }
    if (!options.force) {
      fail(
        'Android versionCode ' + versionCode + ' is already published. ' +
          'Bump version.json (or pass --force to replace the live build).',
      );
    }
  }

  console.log('');
  console.log('Uploading to ' + sshTarget + ':' + options.remoteDir + ' …');
  run('ssh', [...keyArgs, sshTarget, 'mkdir -p ' + shellQuote(options.remoteDir) + ' /tmp']);
  // APK first: android.json must never be visible before the file it points at.
  run('scp', [...keyArgs, localApk, sshTarget + ':' + remoteTmp + '.apk']);
  run('scp', [...keyArgs, localManifest, sshTarget + ':' + remoteTmp + '.json']);
  run('ssh', [
    ...keyArgs,
    sshTarget,
    [
      'set -e',
      'chmod 644 ' + shellQuote(remoteTmp) + '.apk ' + shellQuote(remoteTmp) + '.json',
      'mv -f ' + shellQuote(remoteTmp) + '.apk ' + shellQuote(options.remoteDir + '/' + fileName),
      'mv -f ' + shellQuote(remoteTmp) + '.json ' + shellQuote(options.remoteDir + '/android.json'),
    ].join(' && '),
  ]);

  console.log('Published. Installed apps will pick it up on their next check.');
}

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

main().catch(error => {
  console.error('publish-release failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
