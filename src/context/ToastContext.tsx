import React, { createContext, useContext, useState, useCallback, useEffect, useRef, ReactNode } from 'react';
import { X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'warning' | 'info';

interface Toast {
  id: number;
  message: string;
  type: ToastType;
}

interface ToastContextType {
  showToast: (message: string, type?: ToastType) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

const TOAST_DURATION_MS = 4000;

let nextId = 0;

export const ToastProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<Toast[]>([]);
  // Synchronous mirror of state: two identical showToast() calls in the same
  // tick must dedupe before React has re-rendered.
  const toastsRef = useRef<Toast[]>([]);
  const timersRef = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const commit = useCallback((next: Toast[]) => {
    toastsRef.current = next;
    setToasts(next);
  }, []);

  const dismiss = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    commit(toastsRef.current.filter(t => t.id !== id));
  }, [commit]);

  const scheduleDismiss = useCallback((id: number) => {
    const existing = timersRef.current.get(id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      timersRef.current.delete(id);
      commit(toastsRef.current.filter(t => t.id !== id));
    }, TOAST_DURATION_MS);
    timersRef.current.set(id, timer);
  }, [commit]);

  const showToast = useCallback((message: string, type: ToastType = 'info') => {
    const current = toastsRef.current;
    const last = current[current.length - 1];
    // Accessibility: a repeated identical message (retry loops, double
    // submissions) must not stack duplicate live-region nodes. Refresh the
    // on-screen toast's timer instead of appending a twin.
    if (last && last.message === message && last.type === type) {
      scheduleDismiss(last.id);
      return;
    }
    const id = ++nextId;
    commit([...current, { id, message, type }]);
    scheduleDismiss(id);
  }, [commit, scheduleDismiss]);

  useEffect(() => () => {
    timersRef.current.forEach(timer => clearTimeout(timer));
    timersRef.current.clear();
  }, []);

  const typeStyles: Record<ToastType, string> = {
    success: 'bg-emerald-600 text-white',
    error: 'bg-red-600 text-white',
    // amber-500 + white text was 2.13:1. amber-700 keeps the warning design
    // language while clearing 4.5:1 for the small text.
    warning: 'bg-amber-700 text-white',
    info: 'bg-slate-800 text-white',
  };

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-relevant="additions"
        className="fixed right-3 sm:right-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] lg:bottom-6 lg:left-6 lg:right-auto z-[9999] flex max-w-[calc(100vw-1.5rem)] flex-col items-end gap-2 pointer-events-none"
      >
        {toasts.map(toast => (
          <div
            key={toast.id}
            className={`pointer-events-auto flex w-full items-start gap-2 pl-4 pr-2 py-2.5 rounded-xl shadow-lg text-sm font-medium max-w-sm animate-slide-up ${typeStyles[toast.type]}`}
          >
            <span className="flex-1 pt-0.5">{toast.message}</span>
            <button
              type="button"
              onClick={() => dismiss(toast.id)}
              aria-label={'Dismiss notification: ' + toast.message}
              title="Dismiss"
              className="shrink-0 -mr-0.5 p-2 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg opacity-80 hover:opacity-100 hover:bg-white/20 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
};

export const useToast = () => {
  const context = useContext(ToastContext);
  if (context === undefined) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return context;
};
