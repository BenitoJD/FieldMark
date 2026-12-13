/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';
import { registerRoute, NavigationRoute } from 'workbox-routing';
import { NetworkOnly, NetworkFirst, CacheFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';

declare const self: ServiceWorkerGlobalScope;

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// The Capacitor Android shell is served from https://localhost and embeds the
// web bundle in the APK. A waiting worker there keeps serving the pre-install
// bundle after an APK update, so the new worker takes over immediately (the
// app then unregisters it — see services/updates/nativeShell.ts). Browsers
// keep the prompt-based flow so a reload never interrupts data entry.
self.addEventListener('install', () => {
  if (self.location.hostname === 'localhost') {
    self.skipWaiting();
  }
});

clientsClaim();
cleanupOutdatedCaches();

// Injected by VitePWA at build time
precacheAndRoute(self.__WB_MANIFEST);

// ── Runtime caching ──────────────────────────────────────────────────────────

// Auth endpoints — never cache (tokens, sessions, password changes).
registerRoute(
  ({ url }) => /^\/api\/auth\//.test(url.pathname),
  new NetworkOnly(),
);

// Private uploads (selfies/avatars/org logos) — never persisted in Cache
// Storage: they are user-scoped media, not app assets.
registerRoute(
  ({ url, request }) => request.method === 'GET' && /^\/api\/uploads\//.test(url.pathname),
  new NetworkOnly(),
);

// Release manifest — always live. A cached copy would hide a new build (or a
// rollback) for up to the runtime-cache lifetime.
registerRoute(
  ({ url }) => /^\/api\/app\/release$/.test(url.pathname),
  new NetworkOnly(),
);

// Server-Sent Events (live notification stream) — never cached. It is an
// endless text/event-stream: Workbox's cache.put() would never complete, tee the
// body, hold waitUntil until the browser kills the event (~5 min) and tear the
// stream down, and the 8 s NetworkFirst timeout would race it.
registerRoute(
  ({ url }) => url.pathname === '/api/notifications/stream',
  new NetworkOnly(),
);

// REST API — NetworkFirst with 8s timeout for iOS LTE.
registerRoute(
  ({ url, request }) =>
    request.method === 'GET' &&
    /^\/api\//.test(url.pathname),
  new NetworkFirst({
    cacheName: 'api-rest-v1',
    networkTimeoutSeconds: 8,
    plugins: [
      new ExpirationPlugin({ maxEntries: 200, maxAgeSeconds: 60 * 5 }),
      new CacheableResponsePlugin({ statuses: [200] }),
    ],
  }),
);

// Static files (avatars, org logos) — CacheFirst.
registerRoute(
  ({ url, request }) =>
    request.method === 'GET' &&
    /^\/files\//.test(url.pathname),
  new CacheFirst({
    cacheName: 'files-v1',
    plugins: [
      new ExpirationPlugin({ maxEntries: 500, maxAgeSeconds: 60 * 60 * 24 * 30 }),
      new CacheableResponsePlugin({ statuses: [200] }),
    ],
  }),
);

// Images
registerRoute(
  ({ url }) => /\/img\//.test(url.pathname),
  new CacheFirst({
    cacheName: 'images',
    plugins: [
      new ExpirationPlugin({ maxEntries: 100, maxAgeSeconds: 60 * 60 * 24 * 30 }),
      new CacheableResponsePlugin({ statuses: [200] }),
    ],
  }),
);

// Navigation fallback — serve index.html for SPA routes
// Exclude static assets and API paths
registerRoute(
  new NavigationRoute(
    new NetworkFirst({ cacheName: 'navigation', networkTimeoutSeconds: 8 }),
    {
      denylist: [
        /^\/sitemap\.xml$/,
        /^\/feed\.xml$/,
        /^\/robots\.txt$/,
        /^\/manifest\.json$/,
        /^\/downloads\//,
        /^\/\.well-known\//,
        /^\/save-password/,
      ],
    },
  ),
);

// ── Web Push handlers ────────────────────────────────────────────────────────

self.addEventListener('push', (event: PushEvent) => {
  let payload: { title?: string; body?: string; url?: string; icon?: string; tag?: string } = {};

  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { title: 'Grace Wood Industry', body: event.data.text() };
    }
  }
  // Empty push (no payload) — show generic notification

  const title = payload.title ?? 'Grace Wood Industry';
  const options = {
    body: payload.body ?? '',
    icon: payload.icon ?? '/img/icon-192.png',
    badge: '/img/icon-192.png',
    tag: payload.tag ?? 'openhr-checkin',
    renotify: true,
    data: { url: payload.url ?? '/dashboard' },
    vibrate: [200, 100, 200],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();
  const targetUrl = (event.notification.data?.url as string) ?? '/dashboard';

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (client.url.includes(self.location.origin) && 'focus' in client) {
            void (client as WindowClient).navigate(targetUrl);
            return client.focus();
          }
        }
        return self.clients.openWindow(targetUrl);
      }),
  );
});