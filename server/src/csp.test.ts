import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildContentSecurityPolicy, CONTENT_SECURITY_POLICY, MAP_TILE_ORIGINS } from './csp';

const directive = (policy: string, name: string): string => {
  const hit = policy
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(name + ' '));
  return hit ?? '';
};

/** Directive order is irrelevant in CSP; sort directives and their tokens. */
const normalizePolicy = (policy: string): string =>
  policy
    .split(';')
    .map((part) => part.trim().split(/\s+/).sort().join(' '))
    .sort()
    .join('; ');

describe('content security policy', () => {
  it('allows the OpenStreetMap tile hosts in img-src', () => {
    const imgSrc = directive(CONTENT_SECURITY_POLICY, 'img-src');
    expect(imgSrc).toBe("img-src 'self' data: blob: " + MAP_TILE_ORIGINS.join(' '));
    expect(imgSrc).toContain('https://tile.openstreetmap.org');
    expect(imgSrc).toContain('https://*.tile.openstreetmap.org');
    expect(imgSrc).not.toMatch(/(^|\s)\*(\s|$)/);
  });

  it('keeps script-src strict and only appends configured connect-src origins', () => {
    expect(directive(CONTENT_SECURITY_POLICY, 'script-src')).toBe("script-src 'self'");
    expect(directive(CONTENT_SECURITY_POLICY, 'object-src')).toBe("object-src 'none'");
    expect(directive(CONTENT_SECURITY_POLICY, 'frame-ancestors')).toBe("frame-ancestors 'none'");
    const custom = buildContentSecurityPolicy(['https://api.example.test']);
    expect(directive(custom, 'connect-src')).toBe("connect-src 'self' https://api.example.test");
  });

  it('keeps the Caddy edge CSP in sync with the Express policy', () => {
    const caddy = readFileSync(
      fileURLToPath(new URL('../../deploy/Caddyfile', import.meta.url)),
      'utf8',
    );
    const line = caddy.split('\n').find((l) => l.trim().startsWith('Content-Security-Policy "'));
    expect(line).toBeTruthy();
    const caddyPolicy = line!.trim().match(/^Content-Security-Policy "(.*)"$/)?.[1] ?? '';
    for (const origin of MAP_TILE_ORIGINS) expect(caddyPolicy).toContain(origin);
    expect(normalizePolicy(caddyPolicy)).toBe(normalizePolicy(buildContentSecurityPolicy([])));
  });
});
