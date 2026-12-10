/**
 * Decides when a pending update may reload the app without losing work.
 *
 * A service-worker update takes effect with a full page reload. Doing that
 * while someone is halfway through a dual-camera check-in (or typing a long
 * leave request) would be a data-loss bug, so the app is only reloaded when it
 * is provably safe: the tab is hidden, the user is on the login screen, or the
 * app has been idle for a while with no editable field focused. Screens with
 * live camera/upload state register an explicit blocker.
 */

let blockerCount = 0;
const blockerListeners = new Set<() => void>();

function emitBlockerChange(): void {
  for (const listener of blockerListeners) {
    try {
      listener();
    } catch {
      /* a broken listener must not block the others */
    }
  }
}

/** Prevent automatic reloads until the returned function is called. */
export function registerUpdateBlocker(): () => void {
  blockerCount += 1;
  emitBlockerChange();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    blockerCount = Math.max(0, blockerCount - 1);
    emitBlockerChange();
  };
}

export function getUpdateBlockerCount(): number {
  return blockerCount;
}

export function subscribeUpdateBlockers(listener: () => void): () => void {
  blockerListeners.add(listener);
  return () => {
    blockerListeners.delete(listener);
  };
}

/** Reset module state between tests. */
export function resetUpdateBlockersForTests(): void {
  blockerCount = 0;
  emitBlockerChange();
}

export const IDLE_RELOAD_THRESHOLD_MS = 2 * 60 * 1000;

export interface AutoApplyContext {
  /** document.visibilityState === 'hidden' */
  hidden: boolean;
  /** Hash route, e.g. "#/login" or "/" for the login screen. */
  route: string;
  /** Milliseconds since the last pointer/key interaction. */
  idleMs: number;
  /** An input/textarea/select/contenteditable currently has focus. */
  editableFocused: boolean;
  /** Number of active registerUpdateBlocker() holds. */
  blockerCount: number;
  idleThresholdMs?: number;
}

/**
 * True when reloading now is safe. Login is always safe (nothing to lose);
 * otherwise require a hidden tab or a genuinely idle, unfocused app.
 */
export function shouldAutoApplyUpdate(context: AutoApplyContext): boolean {
  if (context.blockerCount > 0) return false;
  if (context.hidden) return true;

  const route = (context.route || '').replace(/^#/, '').replace(/\/+$/, '');
  if (route === '' || route === '/' || route === '/login') return true;

  if (context.editableFocused) return false;

  const threshold = context.idleThresholdMs ?? IDLE_RELOAD_THRESHOLD_MS;
  return context.idleMs >= threshold;
}
