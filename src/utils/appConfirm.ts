export interface AppConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  /** Red confirm button (destructive actions) */
  danger?: boolean;
}

type HostListener = (opts: AppConfirmOptions, resolve: (ok: boolean) => void) => void;

let hostListener: HostListener | null = null;

export const registerConfirmHost = (fn: HostListener | null) => {
  hostListener = fn;
};

/**
 * In-DOM replacement for window.confirm.
 *
 * window.confirm is unreliable inside Capacitor's WebView (auto-confirmed,
 * which made destructive deletes fire instantly on Android) and in embedded
 * browsers (auto-dismissed, which silently blocked deletes on the web app).
 * This renders the same styled dialog everywhere and always awaits a real
 * user decision.
 */
export const appConfirm = (opts: AppConfirmOptions | string): Promise<boolean> => {
  const options: AppConfirmOptions = typeof opts === 'string' ? { message: opts } : opts;
  const host = hostListener;
  if (host) {
    return new Promise<boolean>(resolve => host(options, resolve));
  }
  // No host mounted (shouldn't happen) — fall back to the native dialog.
  return Promise.resolve(window.confirm(options.message));
};
