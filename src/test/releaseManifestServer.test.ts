import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clearReleaseCache,
  readAndroidRelease,
  resolveApkFile,
  validateAndroidRelease,
} from '../../server/src/releases';

const SHA = 'b'.repeat(64);
const tempDirs: string[] = [];

function validRelease(overrides: Record<string, unknown> = {}) {
  return {
    versionCode: 2,
    versionName: '1.1.0',
    url: '/downloads/android/gracewood-hr-1.1.0-2.apk',
    sha256: SHA,
    size: 15_000_000,
    notes: 'Fixes check-in',
    mandatory: false,
    minSupportedVersionCode: 1,
    publishedAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fieldmark-releases-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearReleaseCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('server android release validation', () => {
  it('accepts a well-formed release', () => {
    const { release, errors } = validateAndroidRelease(validRelease());
    expect(errors).toEqual([]);
    expect(release?.versionCode).toBe(2);
    expect(release?.sha256).toBe(SHA);
    expect(release?.notes).toBe('Fixes check-in');
  });

  it('normalises an uppercase checksum', () => {
    const { release } = validateAndroidRelease(validRelease({ sha256: SHA.toUpperCase() }));
    expect(release?.sha256).toBe(SHA);
  });

  it('rejects a release whose download URL escapes the APK directory', () => {
    for (const url of [
      '/downloads/android/../android.json',
      '/downloads/android//evil.apk',
      'https://evil.example.com/app.apk',
      '/downloads/android/app.apk?x=1',
      '/downloads/android/app.txt',
    ]) {
      expect(validateAndroidRelease(validRelease({ url })).release).toBeNull();
    }
  });

  it('rejects bad version, checksum, size and min-version fields', () => {
    expect(validateAndroidRelease(validRelease({ versionCode: 0 })).release).toBeNull();
    expect(validateAndroidRelease(validRelease({ versionCode: 1.5 })).release).toBeNull();
    expect(validateAndroidRelease(validRelease({ versionName: '' })).release).toBeNull();
    expect(validateAndroidRelease(validRelease({ sha256: 'abcd' })).release).toBeNull();
    expect(validateAndroidRelease(validRelease({ size: -1 })).release).toBeNull();
    expect(validateAndroidRelease(validRelease({ size: 500 * 1024 * 1024 })).release).toBeNull();
    expect(
      validateAndroidRelease(validRelease({ minSupportedVersionCode: 9 })).release,
    ).toBeNull();
    expect(validateAndroidRelease(null).release).toBeNull();
  });

  it('keeps APK filenames inside the releases directory', () => {
    const dir = '/srv/releases';
    expect(resolveApkFile(dir, 'gracewood-hr-1.1.0-2.apk')).toBe(
      path.resolve(dir, 'gracewood-hr-1.1.0-2.apk'),
    );
    expect(resolveApkFile(dir, '../android.json')).toBeNull();
    expect(resolveApkFile(dir, 'nested/app.apk')).toBeNull();
    expect(resolveApkFile(dir, 'app.txt')).toBeNull();
    expect(resolveApkFile(dir, '.hidden.apk')).toBeNull();
  });
});

describe('reading the published manifest from disk', () => {
  it('returns the release when android.json is valid', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'android.json'), JSON.stringify(validRelease()));
    const release = await readAndroidRelease(dir);
    expect(release?.versionName).toBe('1.1.0');
  });

  it('returns null when the file is missing (a web-only deployment)', async () => {
    const dir = tempDir();
    expect(await readAndroidRelease(dir)).toBeNull();
  });

  it('returns null for a corrupt manifest instead of serving it', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'android.json'), '{ not json');
    expect(await readAndroidRelease(dir)).toBeNull();
  });

  it('returns null for a manifest that fails validation', async () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'android.json'),
      JSON.stringify(validRelease({ sha256: 'nope' })),
    );
    expect(await readAndroidRelease(dir)).toBeNull();
  });
});
