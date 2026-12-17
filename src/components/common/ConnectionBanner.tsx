import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { API_ERROR_EVENT } from '../../services/api';

/**
 * Small global banner that surfaces backend/network failures.
 * Previously a failed data API silently rendered empty states, making a
 * backend outage look like "no data". Listens for the event dispatched by
 * the API client (5xx or network failure) and auto-hides.
 */
export const ConnectionBanner: React.FC = () => {
  const [visible, setVisible] = useState(false);
  const [message, setMessage] = useState('Connection problem — some data may be unavailable.');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as { status?: number } | undefined;
      setMessage(
        detail?.status === 0 || detail?.status === undefined
          ? 'You appear to be offline — changes may not save until you reconnect.'
          : 'The server had a problem loading data — some information may be unavailable.',
      );
      setVisible(true);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setVisible(false), 9000);
    };
    window.addEventListener(API_ERROR_EVENT, handler as EventListener);
    return () => {
      window.removeEventListener(API_ERROR_EVENT, handler as EventListener);
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  if (!visible) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(4.5rem+env(safe-area-inset-top))] z-[130] flex justify-center px-4 lg:top-[calc(5.5rem+env(safe-area-inset-top))]">
      <div
        role="status"
        className="pointer-events-auto flex w-full max-w-lg items-start gap-3 rounded-xl bg-rose-600 px-4 py-3 text-sm font-medium text-white shadow-lg animate-in slide-in-from-top-2"
      >
        <AlertTriangle size={18} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 break-words leading-relaxed">{message}</span>
        <button
          type="button"
          onClick={() => setVisible(false)}
          aria-label="Dismiss connection warning"
          className="-my-1 -mr-2 flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg text-white/90 transition-colors hover:bg-white/20 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
