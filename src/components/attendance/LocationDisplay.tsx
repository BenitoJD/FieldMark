
import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { MapPin, RefreshCw, AlertTriangle, X, ChevronDown, ChevronUp } from 'lucide-react';
import { useDialogA11y } from '../../hooks/useDialogA11y';

interface Props {
  location: { lat: number; lng: number; address: string } | null;
  isLocating: boolean;
  error?: string | null;
  onRetry: () => void;
}

/** Step-by-step guides for enabling location on different platforms */
const LocationHelpGuide: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const dialog = useDialogA11y({ open: true, onClose });
  return (
  <div className="fixed inset-0 z-[10000] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center animate-in fade-in duration-200" onClick={onClose}>
    <div
      ref={dialog.ref}
      {...dialog.dialogProps}
      className="bg-white rounded-t-3xl sm:rounded-3xl w-full sm:max-w-md max-h-[85vh] overflow-y-auto shadow-2xl animate-in slide-in-from-bottom-4 duration-300"
      onClick={e => e.stopPropagation()}
    >
      <div className="sticky top-0 bg-white rounded-t-3xl px-6 pt-5 pb-3 border-b border-slate-100 flex items-center justify-between">
        <h2 id={dialog.titleId} className="text-sm font-bold text-slate-800">How to Enable Location</h2>
        <button onClick={onClose} aria-label="Close location help" title="Close" className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center">
          <X size={14} className="text-slate-500" />
        </button>
      </div>

      <div className="px-6 py-4 space-y-5 text-xs text-slate-600 leading-relaxed">
        {/* Android Chrome / PWA */}
        <div>
          <p className="text-[10px] font-bold text-slate-800 uppercase tracking-wider mb-2">Android (Chrome / PWA)</p>
          <ol className="list-decimal list-inside space-y-1.5">
            <li>Open <strong>Settings &gt; Location</strong> and turn it <strong>ON</strong></li>
            <li>Inside Location, turn on <strong>Google Location Accuracy</strong> — without it many phones get no fix indoors</li>
            <li>Go to <strong>Settings &gt; Apps &gt; Chrome</strong> (or the app name)</li>
            <li>Tap <strong>Permissions &gt; Location &gt; Allow</strong></li>
            <li>If using PWA: also check <strong>Settings &gt; Apps &gt; Grace Wood Industry &gt; Permissions &gt; Location</strong></li>
            <li>Still blocked? Open <strong>Chrome &gt; Settings &gt; Site settings &gt; Location</strong>, find this site and set it to <strong>Allow</strong></li>
            <li>Return to the app and tap <strong>Retry</strong></li>
          </ol>
        </div>

        {/* iOS Safari / PWA */}
        <div>
          <p className="text-[10px] font-bold text-slate-800 uppercase tracking-wider mb-2">iPhone / iPad (Safari / PWA)</p>
          <ol className="list-decimal list-inside space-y-1.5">
            <li>Open <strong>Settings &gt; Privacy &amp; Security &gt; Location Services</strong> and turn it <strong>ON</strong></li>
            <li>Scroll down and tap <strong>Safari Websites</strong> (or the PWA name)</li>
            <li>Select <strong>While Using the App</strong> or <strong>Always</strong></li>
            <li>Return to the app and tap <strong>Retry</strong></li>
          </ol>
        </div>

        {/* Desktop (macOS / Windows) */}
        <div>
          <p className="text-[10px] font-bold text-slate-800 uppercase tracking-wider mb-2">Laptop / Desktop (macOS or Windows)</p>
          <ol className="list-decimal list-inside space-y-1.5">
            <li><strong>macOS:</strong> System Settings &gt; Privacy &amp; Security &gt; <strong>Location Services</strong> — turn it <strong>ON</strong> and enable your browser in the list</li>
            <li><strong>Windows:</strong> Settings &gt; Privacy &amp; security &gt; <strong>Location</strong> — turn it <strong>ON</strong></li>
            <li>In the browser, click the <strong>lock icon</strong> in the address bar and set <strong>Location</strong> to <strong>Allow</strong></li>
            <li>Keep <strong>Wi-Fi ON</strong> — a laptop positions itself from nearby Wi-Fi networks, not GPS</li>
            <li>Return to the app and tap <strong>Retry</strong></li>
          </ol>
        </div>

        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
          <p className="text-[10px] font-bold text-slate-800 uppercase tracking-wider mb-1">Installed app</p>
          <p className="text-[11px] text-slate-600 leading-relaxed">
            An installed app (Android APK, or “Add to Home Screen”) keeps its own permission, separate from the browser. Allow Location when it asks, and check Settings &gt; Apps &gt; this app &gt; Permissions &gt; Location.
          </p>
        </div>

        <p className="text-[10px] text-slate-400 pt-2 border-t border-slate-100">
          Tip: Location needs a signal to work with. Indoors, standing near a window or turning Wi-Fi ON usually fixes “location unavailable”.
        </p>
      </div>
    </div>
  </div>
  );
};

export const LocationDisplay: React.FC<Props> = ({ location, isLocating, error, onRetry }) => {
  const [showHelp, setShowHelp] = useState(false);
  const [showError, setShowError] = useState(true);

  // Successful state — compact pill on the camera overlay
  if (location && !error) {
    return (
      <div className="pointer-events-auto mt-2 flex min-h-[36px] min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-xl bg-black/60 px-3 py-1.5 backdrop-blur-md" onClick={onRetry}>
        <MapPin size={10} className="shrink-0 text-rose-400" />
        <span className="truncate text-[8px] font-semibold uppercase tracking-wider text-white" title={location.address}>
          {location.address}
        </span>
      </div>
    );
  }

  // Loading state
  if (isLocating) {
    return (
      <div className="mt-2 flex min-h-[36px] items-center gap-1.5 rounded-xl bg-black/60 px-3 py-1.5 backdrop-blur-md">
        <RefreshCw size={10} className="text-blue-400 animate-spin" />
        <span className="text-[8px] font-semibold text-white uppercase tracking-wider">
          Detecting location...
        </span>
      </div>
    );
  }

  // Error or waiting state — show actionable error with retry + help
  return (
    <>
      <div className="pointer-events-auto mt-2 flex min-w-0 max-w-full flex-col items-center gap-1.5">
        {/* Error message (collapsible) */}
        {error && showError && (
          <div role="alert" className="max-w-[min(280px,100%)] rounded-xl bg-red-500/95 px-3 py-2 backdrop-blur-md">
            <div className="flex items-start gap-1.5">
              <AlertTriangle size={12} className="text-white mt-0.5 shrink-0" />
              <span className="text-[10px] font-medium text-white leading-snug">
                {error}
              </span>
            </div>
          </div>
        )}

        {/* Action buttons */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={onRetry}
            className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-500/90 px-3 py-1.5 backdrop-blur-md transition-transform active:scale-95"
          >
            <RefreshCw size={11} className="text-white" />
            <span className="text-[9px] font-semibold text-white uppercase tracking-wider">
              Retry Location
            </span>
          </button>

          <button
            onClick={() => setShowHelp(true)}
            className="flex min-h-[40px] items-center gap-1 rounded-xl bg-slate-900/60 px-3 py-1.5 backdrop-blur-md transition-transform active:scale-95"
          >
            <span className="text-[9px] font-semibold text-white uppercase tracking-wider">
              Help
            </span>
          </button>

          {error && (
            <button
              onClick={() => setShowError(!showError)}
              aria-label={showError ? 'Hide location error details' : 'Show location error details'}
              title="Toggle error details"
              aria-expanded={showError}
              className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-900/50 backdrop-blur-md"
            >
              {showError ? <ChevronUp size={12} className="text-white/90" /> : <ChevronDown size={12} className="text-white/90" />}
            </button>
          )}
        </div>
      </div>

      {showHelp && createPortal(
        <LocationHelpGuide onClose={() => setShowHelp(false)} />,
        document.body
      )}
    </>
  );
};
