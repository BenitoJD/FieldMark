import React from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Loader2, MapPin, RotateCcw, ShieldCheck, User, X } from 'lucide-react';
import type { DualCaptureResult } from '../../services/dualCamera/types';
import { CAPTURE_MODE_LABEL } from '../../services/dualCamera/types';
import { CaptureModeBadge } from './CaptureModeBadge';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import { describeCaptureTiming } from '../../services/dualCamera/labels';

interface Props {
  result: DualCaptureResult;
  isCheckOut: boolean;
  confirming?: boolean;
  onRetake: () => void;
  onConfirm: () => void;
  onClose: () => void;
}

const formatBytes = (bytes: number): string => {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
};

const formatClock = (timestamp: number): string => {
  if (!timestamp) return '—';
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
};

/**
 * Mandatory review step between pressing Check In and saving the record.
 * The employee sees exactly what HR will see, including how the two frames
 * were obtained, before anything is sent to the server.
 */
export const DualCaptureReview: React.FC<Props> = ({
  result,
  isCheckOut,
  confirming = false,
  onRetake,
  onConfirm,
  onClose,
}) => {
  const dialog = useDialogA11y({ open: true, onClose });
  const missingRear = !result.rear;

  return (
    <div className="fixed inset-0 z-[10050] flex items-end justify-center bg-slate-950/70 backdrop-blur-sm sm:items-center sm:p-6">
      <div
        ref={dialog.ref}
        {...dialog.dialogProps}
        className="flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl animate-in zoom-in duration-200 sm:max-h-[min(94dvh,calc(100dvh-3rem))] sm:rounded-3xl"
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-100 px-5 pb-3 pt-5 sm:px-8 sm:pb-4 sm:pt-6">
          <div>
            <p className="text-[9px] font-semibold uppercase tracking-[0.25em] text-primary mb-1">
              {isCheckOut ? 'Check-out verification' : 'Check-in verification'}
            </p>
            <h2 id={dialog.titleId} className="text-xl sm:text-2xl font-semibold text-slate-900 tracking-tight">
              Review both photos
            </h2>
            <p className="mt-1 text-[11px] font-medium text-slate-500 leading-relaxed">
              The front photo identifies you; the rear photo proves where you are. Both are stored with this punch.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close capture review"
            title="Close"
            className="shrink-0 w-10 h-10 rounded-xl flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-50"
          >
            <X size={22} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-7">
          <div className="grid grid-cols-2 gap-3 sm:gap-5">
            <figure className="space-y-2">
              <div className="relative aspect-[3/4] rounded-2xl overflow-hidden bg-slate-900 ring-4 ring-slate-100">
                <img src={result.front} alt="Front camera photo of the employee" className="w-full h-full object-cover" />
                <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full bg-emerald-500 text-white text-[8px] font-semibold uppercase tracking-widest flex items-center gap-1">
                  <User size={9} /> You
                </div>
                <div className="absolute bottom-2.5 left-2.5 px-2 py-0.5 rounded-md bg-black/55 text-[8px] font-semibold text-white/80 tabular-nums">
                  {formatClock(result.frontCapturedAt)}
                </div>
              </div>
              <figcaption className="px-1">
                <p className="text-[9px] font-semibold uppercase tracking-widest text-slate-400">Front camera</p>
                <p className="text-[10px] font-medium text-slate-500">
                  {result.frontWidth > 0 ? result.frontWidth + ' × ' + result.frontHeight : 'Identity photo'} · {formatBytes(result.frontBytes)}
                </p>
              </figcaption>
            </figure>

            <figure className="space-y-2">
              <div className="relative aspect-[3/4] rounded-2xl overflow-hidden bg-slate-100 ring-4 ring-slate-100">
                {result.rear ? (
                  <>
                    <img src={result.rear} alt="Rear camera photo of the employee's surroundings" className="w-full h-full object-cover" />
                    <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full bg-slate-700/90 text-white text-[8px] font-semibold uppercase tracking-widest flex items-center gap-1">
                      <MapPin size={9} /> Place
                    </div>
                    <div className="absolute bottom-2.5 left-2.5 px-2 py-0.5 rounded-md bg-black/55 text-[8px] font-semibold text-white/80 tabular-nums">
                      {formatClock(result.rearCapturedAt)}
                    </div>
                  </>
                ) : (
                  <div className="absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
                    <AlertTriangle size={26} className="text-amber-500 mb-2" />
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500">No rear photo</p>
                    <p className="mt-1 text-[9px] font-medium text-slate-400 leading-relaxed">
                      This device exposed a single camera. HR will see the front photo only.
                    </p>
                  </div>
                )}
              </div>
              <figcaption className="px-1">
                <p className="text-[9px] font-semibold uppercase tracking-widest text-slate-400">Rear camera</p>
                <p className="text-[10px] font-medium text-slate-500">
                  {result.rear
                    ? (result.rearWidth > 0 ? result.rearWidth + ' × ' + result.rearHeight : 'Surroundings photo') + ' · ' + formatBytes(result.rearBytes)
                    : 'Not captured'}
                </p>
              </figcaption>
            </figure>
          </div>

          <div className="mt-5 rounded-2xl border border-slate-100 bg-slate-50/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-white shadow-sm flex items-center justify-center text-emerald-600 shrink-0">
                <ShieldCheck size={20} />
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500">
                  {CAPTURE_MODE_LABEL[result.mode]}
                </p>
                <p className="text-[11px] font-medium text-slate-600">
                  {describeCaptureTiming(result.mode, result.skewMs, result.skewSource)}
                </p>
              </div>
            </div>
            <CaptureModeBadge mode={result.mode} className="self-start shrink-0" />
          </div>

          {(missingRear || result.warnings.length > 0) && (
            <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 space-y-1">
              {missingRear && (
                <p className="text-[10px] font-semibold text-amber-800 leading-relaxed">
                  The rear photo is missing. This punch will be saved with the front photo only.
                </p>
              )}
              {result.warnings.map((warning, index) => (
                <p key={index} className="text-[9px] font-medium text-amber-700 leading-relaxed">
                  {warning}
                </p>
              ))}
            </div>
          )}

          {result.mode === 'SEQUENTIAL' && (
            <p className="mt-3 text-[9px] font-medium text-slate-400 leading-relaxed text-center">
              Sequential capture: this device cannot run both cameras at once, so the rear photo was taken
              {result.skewMs > 0 ? ' ' + (result.skewMs / 1000).toFixed(1) + ' seconds' : ''} after the front photo.
              The gap is recorded with the punch.
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-col items-stretch justify-end gap-3 border-t border-slate-100 bg-white px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:items-center sm:px-7 sm:py-4">
          <button
            type="button"
            onClick={onRetake}
            disabled={confirming}
            className="flex min-h-[48px] items-center justify-center gap-2 rounded-2xl border border-slate-200 px-5 text-[10px] font-semibold uppercase tracking-widest text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            <RotateCcw size={15} /> Retake both
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={confirming}
            className="flex min-h-[48px] items-center justify-center gap-2 rounded-2xl bg-primary px-6 text-[10px] font-semibold uppercase tracking-widest text-white shadow-lg shadow-primary-light transition-colors hover:bg-primary-hover active:scale-[0.98] disabled:opacity-60"
          >
            {confirming ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
            {confirming ? 'Saving…' : isCheckOut ? 'Use photos & check out' : 'Use photos & check in'}
            {!confirming && <ArrowRight size={15} />}
          </button>
        </div>
      </div>
    </div>
  );
};
