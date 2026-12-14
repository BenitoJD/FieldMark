/**
 * Organisation notification settings (ADMIN/HR).
 *
 * v2 semantics from docs/NOTIFICATIONS.md:
 *  - enabledTypes gates AUTOMATIC notifications only (leave, attendance,
 *    reviews, announcements, cron). Manual admin sends are never gated.
 *  - quietHours is the org default users may inherit; it only suppresses
 *    transient toasts, never inbox rows.
 *  - Email digest settings were removed: this product sends no email.
 */

import React, { useEffect, useState } from 'react';
import { Bell, Moon, Save, Loader2, Info, AlertCircle } from 'lucide-react';
import { OrgNotificationConfig, NotificationType } from '../../types';
import {
  normalizeOrgNotificationConfig, validateQuietHoursInput, NOTIFICATION_TYPES,
} from '../../utils/notificationPreferences';
import { TYPE_LABELS, TYPE_DESCRIPTIONS, TYPE_ICONS } from '../notifications/notificationMeta';
import { useToast } from '../../context/ToastContext';

interface Props {
  config: OrgNotificationConfig;
  onSave: (config: OrgNotificationConfig) => Promise<void>;
}

export const OrgNotifications: React.FC<Props> = ({ config, onSave }) => {
  const { showToast } = useToast();
  const [localConfig, setLocalConfig] = useState<OrgNotificationConfig>(() => normalizeOrgNotificationConfig(config));
  const [isSaving, setIsSaving] = useState(false);
  const [hasChanges, setHasChanges] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    setLocalConfig(normalizeOrgNotificationConfig(config));
    setHasChanges(false);
    setValidationError(null);
  }, [config]);

  const updateConfig = (updates: Partial<OrgNotificationConfig>) => {
    setLocalConfig(prev => normalizeOrgNotificationConfig({ ...prev, ...updates }));
    setHasChanges(true);
    setValidationError(null);
  };

  const toggleType = (type: NotificationType) => {
    const enabled = localConfig.enabledTypes.includes(type);
    updateConfig({
      enabledTypes: enabled
        ? localConfig.enabledTypes.filter(item => item !== type)
        : [...localConfig.enabledTypes, type],
    });
  };

  const toggleQuietHours = (enabled: boolean) => {
    updateConfig({
      quietHours: enabled
        ? { start: localConfig.quietHours?.start || '22:00', end: localConfig.quietHours?.end || '07:00' }
        : null,
    });
  };

  const updateQuietTime = (field: 'start' | 'end', value: string) => {
    updateConfig({
      quietHours: {
        start: localConfig.quietHours?.start || '22:00',
        end: localConfig.quietHours?.end || '07:00',
        [field]: value,
      },
    });
  };

  const handleSave = async () => {
    if (localConfig.quietHours) {
      const error = validateQuietHoursInput(localConfig.quietHours.start, localConfig.quietHours.end);
      if (error) {
        setValidationError(error);
        return;
      }
    }
    setIsSaving(true);
    try {
      // Canonical v2 shape only — no email-digest keys.
      await onSave({
        enabledTypes: localConfig.enabledTypes,
        quietHours: localConfig.quietHours,
      });
      setHasChanges(false);
      showToast('Notification settings saved.', 'success');
    } catch {
      showToast('Failed to save notification settings.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const allEnabled = localConfig.enabledTypes.length === NOTIFICATION_TYPES.length;

  return (
    <div className="space-y-6">
      {/* Enabled types */}
      <section className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-slate-100 flex items-center gap-3">
          <Bell size={18} className="text-primary shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-800">Automatic notification types</h3>
            <p className="text-[10px] text-slate-400 font-medium">
              Controls which events create notifications for your organization
            </p>
          </div>
        </div>
        <div className="p-5 sm:p-6 space-y-3">
          <div className="flex items-start gap-2 p-3 rounded-xl bg-primary/5 border border-primary/10">
            <Info size={14} className="text-primary shrink-0 mt-0.5" aria-hidden="true" />
            <p className="text-[11px] leading-relaxed text-slate-500">
              These switches gate automatic events only. Notifications an ADMIN or HR user sends from
              <span className="font-semibold text-slate-600"> Manage Notifications</span> are always delivered.
            </p>
          </div>

          <div className="flex items-center justify-between px-1">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              {localConfig.enabledTypes.length} of {NOTIFICATION_TYPES.length} enabled
              {allEnabled ? ' (all)' : ''}
            </p>
            <button
              type="button"
              onClick={() => updateConfig({
                enabledTypes: allEnabled ? [] : [...NOTIFICATION_TYPES],
              })}
              className="inline-flex min-h-9 shrink-0 items-center rounded px-2 text-[11px] font-semibold text-primary hover:text-primary-hover hover:bg-primary/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {allEnabled ? 'Disable all' : 'Enable all'}
            </button>
          </div>

          {NOTIFICATION_TYPES.map(type => {
            const enabled = localConfig.enabledTypes.includes(type);
            return (
              <label
                key={type}
                className={
                  'flex items-center gap-3 sm:gap-4 p-3.5 sm:p-4 rounded-xl border cursor-pointer transition-colors ' +
                  (enabled ? 'bg-primary/5 border-primary/20' : 'bg-slate-50 border-slate-100')
                }
              >
                <span className={'p-2 rounded-xl shrink-0 ' + (enabled ? 'bg-white text-primary shadow-sm' : 'bg-slate-100 text-slate-400')}>
                  {TYPE_ICONS[type]}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-semibold text-slate-700">{TYPE_LABELS[type]}</span>
                  <span className="block text-[10px] text-slate-400">{TYPE_DESCRIPTIONS[type]}</span>
                </span>
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={() => toggleType(type)}
                  aria-label={'Create automatic ' + TYPE_LABELS[type] + ' notifications'}
                  className="w-4 h-4 accent-primary shrink-0"
                />
              </label>
            );
          })}
          {localConfig.enabledTypes.length === 0 && (
            <p role="status" className="text-[11px] text-amber-800 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2">
              All automatic notification types are off, so the system will not create leave, attendance,
              review or announcement notifications. Manual admin sends still deliver. Save to apply.
            </p>
          )}
        </div>
      </section>

      {/* Org quiet hours */}
      <section className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-slate-100 flex items-center gap-3">
          <Moon size={18} className="text-primary shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-800">Organization quiet hours</h3>
            <p className="text-[10px] text-slate-400 font-medium">
              Default toast-silencing window users inherit unless they opt out
            </p>
          </div>
        </div>
        <div className="p-5 sm:p-6 space-y-4">
          <p className="text-[11px] leading-relaxed text-slate-400">
            Quiet hours only suppress transient toasts — inbox rows and unread badges are never
            suppressed. URGENT priority always shows a toast. Users can inherit, override or disable
            this window in their own preferences.
          </p>

          <label className="flex items-center gap-3 p-4 bg-slate-50 rounded-xl border border-slate-100 cursor-pointer">
            <input
              type="checkbox"
              checked={!!localConfig.quietHours}
              onChange={event => toggleQuietHours(event.target.checked)}
              aria-label="Enable organization quiet hours"
              className="w-4 h-4 accent-primary shrink-0"
            />
            <span className="text-sm font-semibold text-slate-700">Enable organization quiet hours</span>
          </label>

          {localConfig.quietHours && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="space-y-1 min-w-0">
                <span className="block text-[10px] font-semibold text-slate-400 uppercase px-1">Start time</span>
                <input
                  type="time"
                  required
                  aria-label="Organization quiet hours start time"
                  value={localConfig.quietHours.start}
                  onChange={event => updateQuietTime('start', event.target.value)}
                  className="w-full min-w-0 px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-sm focus:ring-2 focus:ring-primary/20 focus:outline-none"
                />
              </label>
              <label className="space-y-1 min-w-0">
                <span className="block text-[10px] font-semibold text-slate-400 uppercase px-1">End time</span>
                <input
                  type="time"
                  required
                  aria-label="Organization quiet hours end time"
                  value={localConfig.quietHours.end}
                  onChange={event => updateQuietTime('end', event.target.value)}
                  className="w-full min-w-0 px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-sm focus:ring-2 focus:ring-primary/20 focus:outline-none"
                />
              </label>
              {localConfig.quietHours.start === localConfig.quietHours.end && (
                <p className="sm:col-span-2 text-[11px] text-amber-700 bg-amber-50 rounded-xl px-3 py-2">
                  Start and end are the same, so quiet hours are treated as disabled.
                </p>
              )}
            </div>
          )}

          {validationError && (
            <div role="alert" className="p-3 bg-rose-50 text-rose-700 text-xs font-semibold rounded-xl flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" aria-hidden="true" /> {validationError}
            </div>
          )}
        </div>
      </section>

      {hasChanges && (
        <div className="sticky bottom-24 z-20 flex justify-end lg:bottom-6">
          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className="flex w-full sm:w-auto items-center justify-center gap-2 px-6 sm:px-8 py-3.5 bg-primary text-white rounded-xl font-semibold text-sm shadow-lg hover:bg-primary-hover transition-all disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            {isSaving ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Save size={16} aria-hidden="true" />}
            Save notification settings
          </button>
        </div>
      )}
    </div>
  );
};

export default OrgNotifications;
