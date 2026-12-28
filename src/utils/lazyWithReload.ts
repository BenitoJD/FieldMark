import { lazy, ComponentType } from 'react';

const RELOAD_KEY = 'openhr_chunk_reload_at';
const RELOAD_COOLDOWN_MS = 30_000;

const isChunkLoadError = (err: unknown): boolean => {
  const msg = (err as { message?: string })?.message || String(err);
  return (
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /ChunkLoadError/i.test(msg) ||
    /Loading chunk \d+ failed/i.test(msg) ||
    /Loading CSS chunk/i.test(msg) ||
    /MIME type of "text\/html"/i.test(msg)
  );
};

/**
 * Recover from a lazy chunk that can no longer be fetched (usually an old
 * hashed chunk after a deploy, or a flaky mobile connection). Browsers cache a
 * failed module fetch for the life of the document, so a fresh document is
 * required: unregister the service worker, drop runtime caches and reload.
 * Cooldown-guarded so a genuinely broken deploy cannot reload in a loop; an
 * explicit user retry may pass `force`.
 * Returns true when a reload was triggered.
 */
export function recoverFromChunkFailure(force = false): boolean {
  const now = Date.now();
  let last = 0;
  try {
    last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
  } catch {
    // sessionStorage unavailable — the cooldown cannot be enforced
  }
  if (!force && now - last < RELOAD_COOLDOWN_MS) return false;

  try {
    sessionStorage.setItem(RELOAD_KEY, String(now));
  } catch {
    // best-effort
  }
  void (async () => {
    try {
      const regs = await navigator.serviceWorker?.getRegistrations?.();
      if (regs) await Promise.all(regs.map(r => r.unregister()));
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
    } catch { /* best-effort */ }
    window.location.reload();
  })();
  return true;
}

export function lazyWithReload<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      return await importer();
    } catch (err) {
      if (!isChunkLoadError(err)) throw err;
      if (!recoverFromChunkFailure()) throw err;
      return new Promise(() => {});
    }
  });
}
