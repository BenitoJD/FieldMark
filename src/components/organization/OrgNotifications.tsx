
import React, { useState, useEffect } from 'react';
import { Bell, Mail, Moon, Save, Loader2 } from 'lucide-react';
import {
  OrgNotificationConfig, NotificationType, EmailDigestFrequency,
} from '../../types';
import { DEFAULT_NOTIFICATION_CONFIG } from '../../constants';
import { useToast } from '../../context/ToastContext';

interface Props {
  config: OrgNotificationConfig;
  onSave: (config: OrgNotificationConfig) => Promise<void>;
}

const NOTIFICATION_TYPE_LABELS: Record<NotificationType, { label: string; description: string }> = {
  ANNOUNCEMENT: { label: 'Announcements', description: 'Noticeboard and company-wide announcements' },
  LEAVE: { label: 'Leave Requests', description: 'Leave submissions, approvals, and rejections' },
  ATTENDANCE: { label: 'Attendance', description: 'Late alerts, missed check-outs' },
  REVIEW: { label: 'Performance Reviews', description: 'Review cycle updates and assessment notifications' },
  SYSTEM: { label: 'System', description: 'System alerts, maintenance, and admin notifications' },
  NEW_REGISTRATION: { label: 'New Registrations', description: 'New organization sign-up alerts' },
  UPGRADE_REQUEST: { label: 'Upgrade Requests', description: 'Organization upgrade request alerts' },
};

const DIGEST_OPTIONS: { value: EmailDigestFrequency; label: string }[] = [
  { value: 'IMMEDIATE', label: 'Immediate' },
  { value: 'DAILY', label: 'Daily Digest' },
  { value: 'WEEKLY', label: 'Weekly Digest' },
  { value: 'OFF', label: 'Off' },
];

const VALID_DIGESTS: EmailDigestFrequency[] = ['IMMEDIATE', 'DAILY', 'WEEKLY', 'OFF'];
const VALID_TYPES = Object.keys(NOTIFICATION_TYPE_LABELS) as NotificationType[];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const toHHMM = (value: unknown, fallback: string): string => {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().slice(0, 5);
  return HHMM.test(trimmed) ? trimmed : fallback;
};

/**
 * The settings row must store exactly the canonical
 * { enabledTypes, digestFrequency, quietHours: {start,end} | null } shape.
 * Older builds wrote emailDigestFrequency / quietHoursEnabled / quietHoursStart
 * / quietHoursEnd keys — normalize those on load so the UI never loses state.
 */
export const normalizeNotificationConfig = (raw: any): OrgNotificationConfig => {
  const source = raw && typeof raw === 'object' ? raw : {};
  const enabledTypes: NotificationType[] = Array.isArray(source.enabledTypes)
    ? VALID_TYPES.filter(t => source.enabledTypes.includes(t))
    : Array.isArray(source.enabled_types)
    ? VALID_TYPES.filter(t => source.enabled_types.includes(t))
    : [...DEFAULT_NOTIFICATION_CONFIG.enabledTypes];

  const digestFrequency: EmailDigestFrequency =
    VALID_DIGESTS.includes(source.digestFrequency) ? source.digestFrequency
    : VALID_DIGESTS.includes(source.emailDigestFrequency) ? source.emailDigestFrequency
    : DEFAULT_NOTIFICATION_CONFIG.digestFrequency;

  let quietHours: { start: string; end: string } | null = null;
  if (source.quietHours && typeof source.quietHours === 'object') {
    quietHours = {
      start: toHHMM(source.quietHours.start, '22:00'),
      end: toHHMM(source.quietHours.end, '07:00'),
    };
  } else if (source.quietHoursEnabled === true) {
    quietHours = {
      start: toHHMM(source.quietHoursStart, '22:00'),
      end: toHHMM(source.quietHoursEnd, '07:00'),
    };
  }

  return { enabledTypes, digestFrequency, quietHours };
};

export const OrgNotifications: React.FC<Props> = ({ config, onSave }) => {
  const { showToast } = useToast();
  const [localConfig, setLocalConfig] = useState<OrgNotificationConfig>(() => normalizeNotificationConfig(config));
  const [isSaving, setIsSaving] = useState(false);
  const [hasChanges, setHasChanges] = useState(false);

  useEffect(() => {
    setLocalConfig(normalizeNotificationConfig(config));
    setHasChanges(false);
  }, [config]);

  const updateConfig = (updates: Partial<OrgNotificationConfig>) => {
    setLocalConfig(prev => normalizeNotificationConfig({ ...prev, ...updates }));
    setHasChanges(true);
  };

  const toggleType = (type: NotificationType) => {
    const enabled = localConfig.enabledTypes.includes(type);
    const next = enabled
      ? localConfig.enabledTypes.filter(t => t !== type)
      : [...localConfig.enabledTypes, type];
    updateConfig({ enabledTypes: next });
  };

  const toggleQuietHours = (enabled: boolean) => {
    updateConfig({
      quietHours: enabled
        ? { start: localConfig.quietHours?.start || '22:00', end: localConfig.quietHours?.end || '07:00' }
        : null,
    });
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      // Send the canonical shape only — never the legacy UI-only keys.
      const payload: OrgNotificationConfig = {
        enabledTypes: localConfig.enabledTypes,
        digestFrequency: localConfig.digestFrequency,
        quietHours: localConfig.quietHours,
      };
      await onSave(payload);
      setLocalConfig(payload);
      setHasChanges(false);
      showToast('Notification settings saved.', 'success');
    } catch {
      showToast('Failed to save notification config.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Section 1: Enabled Notification Types */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center gap-3">
          <Bell size={18} className="text-primary" />
          <div>
            <h3 className="text-sm font-bold text-slate-800">Enabled Notification Types</h3>
            <p className="text-[10px] text-slate-400 font-medium">Control which notification types are active for your organization</p>
          </div>
        </div>
        <div className="p-6 space-y-3">
          {(Object.keys(NOTIFICATION_TYPE_LABELS) as NotificationType[]).map(type => {
            const { label, description } = NOTIFICATION_TYPE_LABELS[type];
            const isEnabled = localConfig.enabledTypes.includes(type);
            return (
              <label key={type} className={`flex items-center gap-4 p-4 rounded-xl border cursor-pointer transition-all ${isEnabled ? 'bg-primary/5 border-primary/20' : 'bg-slate-50 border-slate-100'}`}>
                <input
                  type="checkbox"
                  checked={isEnabled}
                  onChange={() => toggleType(type)}
                  aria-label={`Enable ${label} notifications`}
                  className="w-4 h-4 accent-primary rounded"
                />
                <div className="flex-1">
                  <p className="text-sm font-semibold text-slate-700">{label}</p>
                  <p className="text-[10px] text-slate-400">{description}</p>
                </div>
              </label>
            );
          })}
        </div>
      </div>

      {/* Section 2: Email Digest */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center gap-3">
          <Mail size={18} className="text-primary" />
          <div>
            <h3 className="text-sm font-bold text-slate-800">Email Digest Frequency</h3>
            <p className="text-[10px] text-slate-400 font-medium">Default email digest frequency for all users</p>
          </div>
        </div>
        <div className="p-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {DIGEST_OPTIONS.map(opt => (
              <button
                key={opt.value}
                type="button"
                onClick={() => updateConfig({ digestFrequency: opt.value })}
                aria-label={`Email digest: ${opt.label}`}
                aria-pressed={localConfig.digestFrequency === opt.value}
                className={`py-3 px-4 rounded-xl text-xs font-semibold border transition-all ${localConfig.digestFrequency === opt.value ? 'bg-primary text-white border-primary shadow-sm' : 'bg-slate-50 text-slate-600 border-slate-100 hover:border-slate-200'}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Section 3: Quiet Hours */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center gap-3">
          <Moon size={18} className="text-primary" />
          <div>
            <h3 className="text-sm font-bold text-slate-800">Quiet Hours</h3>
            <p className="text-[10px] text-slate-400 font-medium">Suppress notifications during specified hours</p>
          </div>
        </div>
        <div className="p-6 space-y-4">
          <label className="flex items-center gap-3 p-4 bg-slate-50 rounded-xl border border-slate-100 cursor-pointer">
            <input
              type="checkbox"
              checked={!!localConfig.quietHours}
              onChange={e => toggleQuietHours(e.target.checked)}
              aria-label="Enable quiet hours"
              className="w-4 h-4 accent-primary"
            />
            <span className="text-sm font-semibold text-slate-700">Enable Quiet Hours</span>
          </label>

          {localConfig.quietHours && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1 min-w-0">
                <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Start Time</label>
                <input
                  type="time"
                  aria-label="Quiet hours start time"
                  value={localConfig.quietHours.start}
                  onChange={e => updateConfig({
                    quietHours: { start: e.target.value, end: localConfig.quietHours?.end || '07:00' },
                  })}
                  className="w-full min-w-0 px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold focus:ring-4 focus:ring-primary/10 transition-all"
                />
              </div>
              <div className="space-y-1 min-w-0">
                <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">End Time</label>
                <input
                  type="time"
                  aria-label="Quiet hours end time"
                  value={localConfig.quietHours.end}
                  onChange={e => updateConfig({
                    quietHours: { start: localConfig.quietHours?.start || '22:00', end: e.target.value },
                  })}
                  className="w-full min-w-0 px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold focus:ring-4 focus:ring-primary/10 transition-all"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Save Button */}
      {hasChanges && (
        <div className="flex justify-end">
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="flex items-center gap-2 px-8 py-3.5 bg-primary text-white rounded-xl font-semibold text-sm shadow-lg hover:bg-primary-hover transition-all disabled:opacity-50"
          >
            {isSaving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
            Save Notification Settings
          </button>
        </div>
      )}
    </div>
  );
};
