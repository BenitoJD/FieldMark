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

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
      <div ref={dialog.ref} {...dialog.dialogProps} className="bg-white rounded-2xl w-full max-w-md shadow-xl overflow-hidden animate-in zoom-in duration-200">
        <div className={`p-6 flex items-center gap-4 text-white ${accent}`}>
          <div className="p-3 bg-white/10 rounded-2xl"><AlertTriangle size={24} /></div>
          <h2 id={dialog.titleId} className="text-lg font-semibold">{pending.title || 'Please confirm'}</h2>
        </div>
        <div className="p-6">
          <p className="text-sm text-slate-600 whitespace-pre-line">{pending.message}</p>
          <div className="flex gap-3 mt-6">
            <button
              onClick={() => settle(false)}
              className="flex-1 py-3 bg-slate-100 text-slate-600 rounded-xl font-semibold text-sm hover:bg-slate-200 transition-all"
            >
              {pending.cancelText || 'Cancel'}
            </button>
            <button
              onClick={() => settle(true)}
              className={`flex-1 py-3 text-white rounded-xl font-semibold text-sm transition-all ${pending.danger === false ? 'bg-emerald-700 hover:bg-emerald-800' : 'bg-rose-600 hover:bg-rose-700'}`}
            >
              {pending.confirmText || 'Confirm'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// Keep the module import referenced so tree-shaking doesn't drop the util
void appConfirm;
