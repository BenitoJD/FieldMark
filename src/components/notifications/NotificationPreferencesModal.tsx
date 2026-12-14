/**
 * Per-user notification preferences.
 *
 * Tri-state quiet hours (inherit org / custom / off), type muting and the
 * in-app toast switch. Changes save automatically (debounced) so the modal is
 * a live settings surface, not a form that can silently lose edits.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Moon, Sun, Volume2, VolumeX, X, Check, AlertCircle, Loader2 } from 'lucide-react';
import { UserNotificationPreferences, NotificationType } from '../../types';
import { useNotificationContext } from '../../context/NotificationContext';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import {
  NOTIFICATION_TYPES, validateQuietHoursInput, activeQuietHoursWindow,
} from '../../utils/notificationPreferences';
import { TYPE_LABELS, TYPE_DESCRIPTIONS, TYPE_ICONS } from './notificationMeta';

interface Props {
  open: boolean;
  onClose: () => void;
}

type QuietMode = 'inherit' | 'custom' | 'off';

const modeOf = (prefs: UserNotificationPreferences): QuietMode => {
  if (prefs.quietHours === false) return 'off';
  if (prefs.quietHours && typeof prefs.quietHours === 'object') return 'custom';
  return 'inherit';
};

const orgWindowLabel = (orgQuiet: { start: string; end: string } | null): string => {
  if (!orgQuiet) return 'No organization quiet hours are set.';
  return 'Organization quiet hours: ' + orgQuiet.start + ' – ' + orgQuiet.end;
};

export const NotificationPreferencesModal: React.FC<Props> = ({ open, onClose }) => {
  const { preferences, org, updatePreferences, isLoading } = useNotificationContext();

  const [draft, setDraft] = useState<UserNotificationPreferences>(preferences);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef<UserNotificationPreferences | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;

  // Reset the draft each time the modal opens. Also absorb late-arriving
  // preferences (the provider fetches them on mount) unless the user is
  // mid-edit — otherwise a modal opened before the initial load shows defaults.
  useEffect(() => {
    if (!open) return;
    if (pendingRef.current || saveTimerRef.current) return;
    setDraft(preferencesRef.current);
  }, [open, preferences]);

  useEffect(() => {
    if (!open) return;
    setStatus('idle');
    setError(null);
    pendingRef.current = null;
  }, [open]);

  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
  }, []);

  const persist = useCallback(async (next: UserNotificationPreferences) => {
    pendingRef.current = null;
    setStatus('saving');
    setError(null);
    try {
      // Server validates strictly; send the canonical shape only.
      const payload: UserNotificationPreferences = {
        mutedTypes: next.mutedTypes,
        quietHours: next.quietHours,
        toasts: next.toasts,
      };
      await updatePreferences(payload);
      setStatus('saved');
    } catch (e: any) {
      setStatus('idle');
      setError(e?.message || 'Could not save preferences. Your previous settings were restored.');
      setDraft(preferencesRef.current);
    }
  }, [updatePreferences]);

  const queueSave = useCallback((next: UserNotificationPreferences) => {
    setDraft(next);
    setError(null);
    const validationError = next.quietHours && typeof next.quietHours === 'object'
      ? validateQuietHoursInput(next.quietHours.start, next.quietHours.end)
      : null;
    if (validationError) {
      setError(validationError);
      return;
    }
    pendingRef.current = next;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      if (pendingRef.current) void persist(pendingRef.current);
    }, 350);
  }, [persist]);

  const handleClose = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (pendingRef.current) {
      const pending = pendingRef.current;
      const validationError = pending.quietHours && typeof pending.quietHours === 'object'
        ? validateQuietHoursInput(pending.quietHours.start, pending.quietHours.end)
        : null;
      if (!validationError) void persist(pending);
    }
    onClose();
  }, [onClose, persist]);

  // Escape must flush pending edits, so the dialog hook closes through
  // handleClose rather than onClose directly.
  const dialogA11y = useDialogA11y({ open, onClose: handleClose });

  if (!open) return null;

  const quietMode = modeOf(draft);
  const customWindow = draft.quietHours && typeof draft.quietHours === 'object' ? draft.quietHours : null;
  const orgWindow = activeQuietHoursWindow(org.quietHours);
  const orgEnabledTypes = org.enabledTypes ?? [];

  const toggleMuted = (type: NotificationType) => {
    const muted = draft.mutedTypes.includes(type);
    queueSave({
      ...draft,
      mutedTypes: muted
        ? draft.mutedTypes.filter(t => t !== type)
        : [...draft.mutedTypes, type],
    });
  };

  const setQuietMode = (mode: QuietMode) => {
    if (mode === quietMode) return;
    if (mode === 'inherit') queueSave({ ...draft, quietHours: null });
    else if (mode === 'off') queueSave({ ...draft, quietHours: false });
    else queueSave({
      ...draft,
      quietHours: customWindow ?? orgWindow ?? { start: '22:00', end: '07:00' },
    });
  };

  const setCustomTime = (field: 'start' | 'end', value: string) => {
    const current = customWindow ?? { start: '22:00', end: '07:00' };
    queueSave({ ...draft, quietHours: { ...current, [field]: value } });
  };

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-sm">
      <div
        ref={dialogA11y.ref}
        {...dialogA11y.dialogProps}
        aria-labelledby={dialogA11y.titleId}
        className="bg-white rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden max-h-[min(90dvh,calc(100dvh-1.5rem))] flex flex-col"
      >
        <div className="px-4 sm:px-6 py-4 sm:py-5 bg-primary text-white flex items-center justify-between gap-3 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <Bell size={20} aria-hidden="true" className="shrink-0" />
            <h2 id={dialogA11y.titleId} className="text-base sm:text-lg font-semibold leading-tight break-words">
              Notification Preferences
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close notification preferences"
            title="Close"
            className="p-2 shrink-0 rounded-lg hover:bg-white/10 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        {isLoading ? (
          <div
            className="p-4 sm:p-6 space-y-3 overflow-hidden"
            role="status"
            aria-label="Loading notification preferences"
          >
            {[0, 1, 2].map(index => (
              <div key={index} className="h-16 rounded-xl bg-slate-100 animate-pulse" aria-hidden="true" />
            ))}
            <p className="text-xs text-slate-400 text-center pt-1">Loading your preferences…</p>
          </div>
        ) : (
        <div className="p-4 sm:p-6 space-y-5 sm:space-y-6 overflow-y-auto min-h-0">
          {error && (
            <div role="alert" className="p-3 bg-rose-50 text-rose-700 text-xs font-semibold rounded-xl flex gap-2 items-start">
              <AlertCircle size={14} className="flex-shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {/* Toasts */}
          <fieldset className="min-w-0">
            <legend className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2 px-1">
              Live toasts
            </legend>
            <label className="flex items-center gap-3 p-3.5 rounded-xl border border-slate-100 bg-slate-50/60 cursor-pointer">
              <span className="p-2 rounded-lg bg-white text-primary shadow-sm shrink-0">
                {draft.toasts ? <Volume2 size={16} aria-hidden="true" /> : <VolumeX size={16} aria-hidden="true" />}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-slate-700">Show arrival toasts</span>
                <span className="block text-[11px] text-slate-400">
                  Transient pop-ups while you are using the app. The inbox always receives everything.
                </span>
              </span>
              <input
                type="checkbox"
                checked={draft.toasts}
                onChange={() => queueSave({ ...draft, toasts: !draft.toasts })}
                aria-label="Show live notification toasts"
                className="w-4 h-4 accent-primary shrink-0"
              />
            </label>
          </fieldset>

          {/* Muted types */}
          <fieldset className="min-w-0">
            <legend className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2 px-1">
              Notification types
            </legend>
            <p className="text-[11px] text-slate-400 mb-2 px-1">
              Unchecked types are hidden from your inbox and unread badge. Nothing is deleted, and
              they reappear when you re-enable them.
            </p>
            <div className="space-y-1.5">
              {NOTIFICATION_TYPES.map(type => {
                const muted = draft.mutedTypes.includes(type);
                const orgDisabled = !orgEnabledTypes.includes(type);
                return (
                  <label
                    key={type}
                    className={
                      'flex items-center gap-3 px-3 py-2.5 rounded-xl border cursor-pointer transition-colors ' +
                      (muted ? 'bg-slate-50 border-slate-100' : 'bg-white border-slate-100 hover:bg-slate-50')
                    }
                  >
                    <span className={'p-1.5 rounded-lg shrink-0 ' + (muted ? 'bg-slate-100 text-slate-400' : 'bg-slate-50 text-slate-600')}>
                      {TYPE_ICONS[type]}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-xs font-semibold text-slate-700">{TYPE_LABELS[type]}</span>
                      <span
                        className="block text-[10px] text-slate-400 line-clamp-2 break-words"
                        title={TYPE_DESCRIPTIONS[type] + (orgDisabled ? ' · disabled by your organization for automatic events' : '')}
                      >
                        {TYPE_DESCRIPTIONS[type]}
                        {orgDisabled ? ' · disabled by your organization for automatic events' : ''}
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      checked={!muted}
                      onChange={() => toggleMuted(type)}
                      aria-label={'Receive ' + TYPE_LABELS[type] + ' notifications'}
                      className="w-4 h-4 accent-primary shrink-0"
                    />
                  </label>
                );
              })}
            </div>
          </fieldset>

          {/* Quiet hours */}
          <fieldset className="min-w-0">
            <legend className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2 px-1">
              Quiet hours
            </legend>
            <p className="text-[11px] text-slate-400 mb-2 px-1">
              Quiet hours silence arrival toasts only. URGENT notifications always show a toast.
            </p>
            <div className="space-y-2">
              {([
                { value: 'inherit' as QuietMode, label: 'Inherit from organization', hint: orgWindowLabel(orgWindow) },
                { value: 'custom' as QuietMode, label: 'Custom window', hint: 'Set your own start and end times.' },
                { value: 'off' as QuietMode, label: 'Off', hint: 'Never silence toasts for quiet hours.' },
              ]).map(option => (
                <label
                  key={option.value}
                  className={
                    'flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors ' +
                    (quietMode === option.value
                      ? 'border-primary/30 bg-primary/5'
                      : 'border-slate-100 bg-white hover:bg-slate-50')
                  }
                >
                  <input
                    type="radio"
                    name="quiet-hours-mode"
                    value={option.value}
                    checked={quietMode === option.value}
                    onChange={() => setQuietMode(option.value)}
                    className="mt-0.5 w-4 h-4 accent-primary shrink-0"
                  />
                  <span className="flex-1 min-w-0">
                    <span className="block text-xs font-semibold text-slate-700">{option.label}</span>
                    <span className="block text-[10px] text-slate-400">{option.hint}</span>
                  </span>
                  {option.value === 'inherit' && orgWindow && (
                    <Moon size={14} className="text-slate-300 mt-0.5 shrink-0" aria-hidden="true" />
                  )}
                  {option.value === 'off' && (
                    <Sun size={14} className="text-slate-300 mt-0.5 shrink-0" aria-hidden="true" />
                  )}
                </label>
              ))}

              {quietMode === 'custom' && (
                <div className="grid grid-cols-2 gap-3 pl-1 pt-1">
                  <label className="space-y-1 min-w-0">
                    <span className="block text-[10px] font-semibold text-slate-400 uppercase px-1">Start</span>
                    <input
                      type="time"
                      required
                      value={customWindow?.start ?? '22:00'}
                      onChange={event => setCustomTime('start', event.target.value)}
                      aria-label="Custom quiet hours start time"
                      className="w-full min-w-0 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl font-bold text-sm focus:ring-2 focus:ring-primary/20 focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1 min-w-0">
                    <span className="block text-[10px] font-semibold text-slate-400 uppercase px-1">End</span>
                    <input
                      type="time"
                      required
                      value={customWindow?.end ?? '07:00'}
                      onChange={event => setCustomTime('end', event.target.value)}
                      aria-label="Custom quiet hours end time"
                      className="w-full min-w-0 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl font-bold text-sm focus:ring-2 focus:ring-primary/20 focus:outline-none"
                    />
                  </label>
                  {customWindow && customWindow.start === customWindow.end && (
                    <p className="col-span-2 text-[10px] text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
                      Start and end are the same, so quiet hours are treated as disabled.
                    </p>
                  )}
                </div>
              )}
            </div>
          </fieldset>
        </div>
        )}

        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-slate-100 flex items-center justify-between gap-3 flex-shrink-0">
          <p className="text-[11px] font-medium text-slate-400 flex items-center gap-1.5" aria-live="polite">
            {status === 'saving' && <><Loader2 size={12} className="animate-spin" aria-hidden="true" /> Saving…</>}
            {status === 'saved' && <><Check size={12} className="text-emerald-600" aria-hidden="true" /> Saved</>}
          </p>
          <button
            type="button"
            onClick={handleClose}
            className="px-5 py-2.5 bg-primary text-white rounded-xl font-semibold text-sm hover:bg-primary-hover transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

export default NotificationPreferencesModal;
