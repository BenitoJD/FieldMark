import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { configureLogFile, logJson, logJsonError } from './util';

const created: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-logs-'));
  created.push(dir);
  return dir;
}

afterEach(() => {
  configureLogFile(null);
  for (const dir of created.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('log file sink', () => {
  it('mirrors structured lines into app.log as one JSON object per line', async () => {
    const dir = tmpDir();
    configureLogFile(dir);
    logJson({ event: 'request', status: 200 });
    logJsonError({ event: 'request_failed', stack: 'boom' });
    configureLogFile(null); // closes the stream so pending writes flush
    await new Promise((resolve) => setTimeout(resolve, 60));

    const lines = fs.readFileSync(path.join(dir, 'app.log'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);

    const first = JSON.parse(lines[0]);
    expect(first.event).toBe('request');
    expect(first.app).toBe('gracewood-hr');
    expect(first.status).toBe(200);
    expect(typeof first.time).toBe('string');

    const second = JSON.parse(lines[1]);
    expect(second.event).toBe('request_failed');
    expect(second.level).toBe('error');
    expect(second.stack).toBe('boom');
  });

  it('creates a missing log directory', () => {
    const dir = path.join(tmpDir(), 'nested', 'logs');
    configureLogFile(dir);
    logJson({ event: 'boot' });
    configureLogFile(null);
    expect(fs.existsSync(dir)).toBe(true);
  });

  it('writes nothing when the sink is disabled', async () => {
    const dir = tmpDir();
    configureLogFile(null);
    logJson({ event: 'silent' });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(fs.existsSync(path.join(dir, 'app.log'))).toBe(false);
  });

  it('appends across re-configuration instead of truncating', async () => {
    const dir = tmpDir();
    configureLogFile(dir);
    logJson({ event: 'first_run' });
    configureLogFile(null);
    await new Promise((resolve) => setTimeout(resolve, 40));

    configureLogFile(dir);
    logJson({ event: 'second_run' });
    configureLogFile(null);
    await new Promise((resolve) => setTimeout(resolve, 40));

    const lines = fs.readFileSync(path.join(dir, 'app.log'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]).event).toBe('first_run');
    expect(JSON.parse(lines[1]).event).toBe('second_run');
  });
});
