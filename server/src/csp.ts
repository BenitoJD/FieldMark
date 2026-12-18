import { env } from './env';

/**
 * Hosts the duty-trail map loads its raster tiles from (Leaflet, see
 * src/components/attendance/TrailMap.tsx). Keep this list in sync with the
 * Content-Security-Policy in deploy/Caddyfile.
 */
export const MAP_TILE_ORIGINS = [
  'https://tile.openstreetmap.org',
  'https://*.tile.openstreetmap.org',
];

/**
 * Strict CSP that works for the SPA (external /boot.js + /registerSW.js, no
 * inline JS). `connectSrc` exists for a cross-origin API deployment; the map
 * tile origins are required because Leaflet requests them as <img> elements.
 */
export function buildContentSecurityPolicy(connectSrc: string[] = env.cspConnectSrc): string {
  const directives = [
    "default-src 'self'",
    // Strict: no 'unsafe-inline', no 'unsafe-eval'. Inline boot scripts are
    // external files and every asset is same-origin (fonts self-hosted).
    "script-src 'self'",
    // React style attributes and the server-rendered guide pages need inline styles.
    "style-src 'self' 'unsafe-inline'",
    // "style-src-attr 'unsafe-inline'", // covered by style-src above
    "img-src 'self' data: blob: " + MAP_TILE_ORIGINS.join(' '),
    "media-src 'self' blob:",
    "font-src 'self'",
    "connect-src 'self'" + (connectSrc.length > 0 ? ' ' + connectSrc.join(' ') : ''),
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  return directives.join('; ');
}

export const CONTENT_SECURITY_POLICY = buildContentSecurityPolicy();
