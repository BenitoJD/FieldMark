import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { AppConfirmOptions, appConfirm, registerConfirmHost } from '../../utils/appConfirm';
import { useDialogA11y } from '../../hooks/useDialogA11y';

interface PendingConfirm extends AppConfirmOptions {
  resolve: (ok: boolean) => void;
}

/** Mounted once in App — renders appConfirm() dialogs and resolves them. */
export const ConfirmHost: React.FC = () => {
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  useEffect(() => {
    registerConfirmHost((opts, resolve) => setPending({ ...opts, resolve }));
    return () => registerConfirmHost(null);
  }, []);

  const settle = (ok: boolean) => {
    pending?.resolve(ok);
    setPending(null);
  };

  // Escape must act as Cancel (never confirm) and focus must return to the
  // control that asked for confirmation once it resolves.
  const dialog = useDialogA11y({ open: pending !== null, onClose: () => settle(false) });

  if (!pending) return null;

  const accent = pending.danger === false ? 'bg-emerald-700' : 'bg-rose-600';
  const confirmAccent =
    pending.danger === false ? 'bg-emerald-700 hover:bg-emerald-800' : 'bg-rose-600 hover:bg-rose-700';

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center overflow-y-auto bg-slate-900/60 p-4 backdrop-blur-sm sm:p-6">
      <div
        ref={dialog.ref}
        {...dialog.dialogProps}
        className="flex max-h-[min(90dvh,calc(100dvh-2rem))] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-xl animate-in zoom-in duration-200"
      >
        <div className={`flex items-start gap-3 p-5 text-white sm:gap-4 sm:p-6 ${accent}`}>
          <div className="flex-shrink-0 rounded-2xl bg-white/10 p-2.5 sm:p-3"><AlertTriangle size={22} aria-hidden="true" /></div>
          <h2 id={dialog.titleId} className="min-w-0 self-center break-words text-base font-semibold leading-snug sm:text-lg">
            {pending.title || 'Please confirm'}
          </h2>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-6">
          <p className="break-words text-sm leading-relaxed text-slate-600 whitespace-pre-line">{pending.message}</p>
        </div>
        <div className="flex flex-col gap-2 border-t border-slate-100 p-4 sm:flex-row sm:gap-3 sm:border-0 sm:p-6 sm:pt-2">
          <button
            onClick={() => settle(false)}
            className="min-h-11 w-full rounded-xl bg-slate-100 px-4 py-3 text-sm font-semibold text-slate-600 transition-all hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 sm:order-1 sm:flex-1"
          >
            {pending.cancelText || 'Cancel'}
          </button>
          <button
            onClick={() => settle(true)}
            className={`min-h-11 w-full rounded-xl px-4 py-3 text-sm font-semibold text-white transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 sm:order-2 sm:flex-1 ${confirmAccent}`}
          >
            {pending.confirmText || 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  );
};

// Keep the module import referenced so tree-shaking doesn't drop the util
void appConfirm;
