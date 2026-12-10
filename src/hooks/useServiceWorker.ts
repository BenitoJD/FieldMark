import { useRegisterSW } from 'virtual:pwa-register/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getUpdateBlockerCount, shouldAutoApplyUpdate } from '../services/updates/guards';
import { getTokens } from '../services/api';

const UPDATE_CHECK_INTERVAL = 60 * 1000; // 60 seconds
const JUST_UPDATED_KEY = 'pwa-just-updated';
const SUPPRESS_WINDOW_MS = 30 * 1000;

export function useServiceWorker() {
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const justUpdatedAtRef = useRef<number | null>(null);
  // Last human interaction, used to decide when an automatic reload is safe.
  const lastInteractionRef = useRef<number>(Date.now());

  if (justUpdatedAtRef.current === null && typeof sessionStorage !== 'undefined') {
    const stored = sessionStorage.getItem(JUST_UPDATED_KEY);
    if (stored) {
      justUpdatedAtRef.current = parseInt(stored, 10) || 0;
      sessionStorage.removeItem(JUST_UPDATED_KEY);
    } else {
      justUpdatedAtRef.current = 0;
    }
  }

  const {
    needRefresh: [needRefreshRaw, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    immediate: true,
    onRegisteredSW(swUrl, registration) {
      if (!registration) return;

      intervalRef.current = setInterval(async () => {
        if (registration.installing) return;
        if ('connection' in navigator && !navigator.onLine) return;

        try {
          const resp = await fetch(swUrl, {
            cache: 'no-store',
            headers: { 'cache-control': 'no-cache' },
          });
          if (resp?.status === 200) {
            await registration.update();
          }
        } catch {
          // Network error — skip this cycle
        }
      }, UPDATE_CHECK_INTERVAL);
    },
    onRegisterError(error) {
      console.error('SW registration error:', error);
    },
  });

  // Reload when new SW takes control. Dedupe via reloadedRef so we never
  // reload twice (controllerchange + applyUpdate fallback timeout).
  const reloadedRef = useRef(false);
  useEffect(() => {
    // A first install also fires controllerchange (clientsClaim), but this page is
    // already current; reloading it would interrupt a login in progress.
    const hadController = !!navigator.serviceWorker?.controller;
    const handleControllerChange = () => {
      if (!hadController || reloadedRef.current) return;
      reloadedRef.current = true;
      window.location.reload();
    };
    navigator.serviceWorker?.addEventListener('controllerchange', handleControllerChange);
    return () => {
      navigator.serviceWorker?.removeEventListener('controllerchange', handleControllerChange);
    };
  }, []);

  // Check for updates when tab regains focus / device wakes / network returns.
  // iOS Safari doesn't always fire visibilitychange when a PWA comes back from
  // background; the online event covers that case (and offline -> online
  // transitions in general).
  useEffect(() => {
    const checkForUpdate = () => {
      navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch((err) => {
        console.error('Service worker update check failed:', err);
      });
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', checkForUpdate);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', checkForUpdate);
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, []);

  const applyUpdate = useCallback(() => {
    setIsUpdating(true);
    try {
      sessionStorage.setItem(JUST_UPDATED_KEY, String(Date.now()));
    } catch {
      // sessionStorage unavailable — non-fatal
    }
    updateServiceWorker(true);
    // Fallback: if controllerchange never fires within 3s, force reload
    // so the spinner doesn't hang. Deduped via reloadedRef.
    setTimeout(() => {
      if (reloadedRef.current) return;
      reloadedRef.current = true;
      window.location.reload();
    }, 3000);
  }, [updateServiceWorker]);

  const close = useCallback(() => {
    setNeedRefresh(false);
    setOfflineReady(false);
  }, [setNeedRefresh, setOfflineReady]);

  // Suppress banner briefly after a just-completed update to break reload loops
  // where a freshly activated SW immediately reports another update available.
  const withinSuppressWindow =
    justUpdatedAtRef.current !== null &&
    justUpdatedAtRef.current > 0 &&
    Date.now() - justUpdatedAtRef.current < SUPPRESS_WINDOW_MS;
  const needRefresh = withinSuppressWindow ? false : needRefreshRaw;

  // Track activity so the auto-reload never fires while someone is mid-task.
  useEffect(() => {
    const bump = () => {
      lastInteractionRef.current = Date.now();
    };
    window.addEventListener('pointerdown', bump, { passive: true });
    window.addEventListener('keydown', bump);
    window.addEventListener('touchstart', bump, { passive: true });
    window.addEventListener('wheel', bump, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', bump);
      window.removeEventListener('keydown', bump);
      window.removeEventListener('touchstart', bump);
      window.removeEventListener('wheel', bump);
    };
  }, []);

  /**
   * Automatic application of a downloaded update.
   *
   * The user asked for updates to install themselves; the app still refuses to
   * reload in the middle of data entry. It applies immediately when the tab is
   * hidden or on the login screen, and otherwise waits for a couple of minutes
   * of inactivity with no text field focused. Camera capture and uploads hold
   * an explicit blocker (see useUpdateBlocker). The manual "Update" button
   * remains available at all times.
   */
  useEffect(() => {
    if (!needRefresh || isUpdating) return;
    let disposed = false;

    const attempt = () => {
      if (disposed || reloadedRef.current) return;
      const active = document.activeElement as HTMLElement | null;
      const tag = active?.tagName?.toLowerCase();
      const editableFocused = Boolean(
        active &&
          (tag === 'input' ||
            tag === 'textarea' ||
            tag === 'select' ||
            active.isContentEditable),
      );
      // Signed out = login screen: no form state worth preserving, so the
      // update can be applied immediately. Checked from storage rather than
      // React state to keep this hook free of provider dependencies.
      const signedOut = !getTokens();
      const allowed =
        signedOut ||
        shouldAutoApplyUpdate({
          hidden: document.visibilityState === 'hidden',
          route: window.location.hash || window.location.pathname,
          idleMs: Date.now() - lastInteractionRef.current,
          editableFocused,
          blockerCount: getUpdateBlockerCount(),
        });
      if (allowed) applyUpdate();
    };

    document.addEventListener('visibilitychange', attempt);
    // Give the page a moment to finish mounting before the first decision,
    // then re-check once a minute while the update stays unapplied.
    const initial = setTimeout(attempt, 1500);
    const interval = setInterval(attempt, 60 * 1000);
    return () => {
      disposed = true;
      clearTimeout(initial);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', attempt);
    };
  }, [needRefresh, isUpdating, applyUpdate]);

  return { needRefresh, offlineReady, applyUpdate, isUpdating, close };
}
