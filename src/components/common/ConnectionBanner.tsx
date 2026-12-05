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
    <div
      role="status"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[130] w-[calc(100%-2rem)] max-w-lg px-4 py-3 bg-rose-600 text-white text-sm font-medium rounded-xl shadow-lg flex items-start gap-3"
    >
      <AlertTriangle size={18} className="flex-shrink-0 mt-0.5" aria-hidden="true" />
      <span className="flex-1">{message}</span>
      <button
        type="button"
        onClick={() => setVisible(false)}
        aria-label="Dismiss connection warning"
        className="flex-shrink-0 p-0.5 rounded hover:bg-white/20 transition-colors"
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
};
