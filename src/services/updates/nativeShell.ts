/**
 * The Capacitor Android shell must never be controlled by a PWA service worker.
 *
 * The web bundle is already embedded in the APK, so it is versioned with the
 * app. A service worker registered at https://localhost survives APK installs
 * and serves its precached copy of index.html/assets — exactly the previous
 * version — so the freshly installed APK still runs the old UI until the new
 * worker activates and the page reloads. On a logged-in screen that reload is
 * intentionally blocked (it could interrupt data entry), which made an APK
 * update look like it installed but never applied.
 *
 * This module purges any existing registration/caches on the native shell and
 * reloads once. UpdateProvider stops registering the worker on native, so after this
 * one-time migration the APK's embedded bundle is always what runs.
 */
import { Capacitor } from '@capacitor/core';

/** Session flag that prevents a reload loop if a controller cannot be removed. */
export const NATIVE_SW_PURGED_KEY = 'gw-native-sw-purged';

/** The purge is local and fast; never keep the boot screen longer than this. */
export const PURGE_TIMEOUT_MS = 1500;

export type PurgeResult = 'ok' | 'reloading';

interface PurgeRegistration {
  unregister: () => Promise<boolean>;
}

export interface PurgeDeps {
  /** Only the Android/iOS Capacitor shell needs this. */
  isNative: boolean;
  serviceWorker?: {
    controller?: unknown;
    getRegistrations?: () => Promise<readonly PurgeRegistration[]>;
  } | null;
  cacheStorage?: {
    keys: () => Promise<string[]>;
    delete: (key: string) => Promise<boolean>;
  } | null;
  storage?: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
  } | null;
  reload: () => void;
}

/**
 * Unregister every service worker and delete every Cache Storage entry.
 *
 * Returns 'reloading' when it asked the page to reload (the caller must not
 * render in that case). The second run in the same session does not reload
 * again, so a worker that keeps a page controlled cannot create a loop.
 */
export async function purgeNativeServiceWorker(deps: PurgeDeps): Promise<PurgeResult> {
  if (!deps.isNative) return 'ok';
  const sw = deps.serviceWorker;
  if (!sw || typeof sw.getRegistrations !== 'function') return 'ok';

  try {
    const registrations = await sw.getRegistrations();
    const controlled = Boolean(sw.controller);
    if (registrations.length === 0 && !controlled) return 'ok';

    await Promise.all(registrations.map(registration => registration.unregister()));

    if (deps.cacheStorage) {
      const keys = await deps.cacheStorage.keys();
      await Promise.all(keys.map(key => deps.cacheStorage!.delete(key)));
    }

    let alreadyReloaded = false;
    try {
      alreadyReloaded = deps.storage?.getItem(NATIVE_SW_PURGED_KEY) === '1';
    } catch {
      /* storage unavailable */
    }

    if (controlled && !alreadyReloaded) {
      try {
        deps.storage?.setItem(NATIVE_SW_PURGED_KEY, '1');
      } catch {
        /* storage unavailable — the reload is still safe */
      }
      deps.reload();
      return 'reloading';
    }
    return 'ok';
  } catch {
    // A storage/quota failure must never prevent the app from booting.
    return 'ok';
  }
}

/** Browser-safe entry point used by the app bootstrap. */
export function purgeNativeServiceWorkerIfNeeded(): Promise<PurgeResult> {
  const isNative = Capacitor.isNativePlatform();
  if (!isNative) return Promise.resolve('ok');
  const serviceWorker =
    typeof navigator !== 'undefined' && 'serviceWorker' in navigator
      ? navigator.serviceWorker
      : null;
  const cacheStorage = typeof caches !== 'undefined' ? caches : null;
  let storage: Storage | null = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  return purgeNativeServiceWorker({
    isNative,
    serviceWorker,
    cacheStorage,
    storage,
    reload: () => window.location.reload(),
  });
}
