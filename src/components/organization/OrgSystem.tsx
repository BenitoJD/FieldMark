
import React, { useState, useEffect, useRef } from 'react';
import { Globe, Moon, MapPin, Building2, Tag, Timer } from 'lucide-react';
import { AppConfig } from '../../types';
import { COUNTRIES, getFlagEmoji } from '../../data/countries';
import { TIMEZONE_OPTIONS } from '../../constants';
import { api, uploadFile, getFileUrl } from '../../services/api';
import { convertFileToWebP } from '../../utils/imageConvert';
import { OVERTIME_DEFAULTS } from '../../utils/overtime';
import { useToast } from '../../context/ToastContext';

interface Props {
  config: AppConfig;
  onSave: (config: AppConfig) => Promise<void>;
}

/**
 * Number field for the auto-saving settings form. It keeps a local draft and
 * commits on blur/Enter so a multi-digit value is not saved digit-by-digit.
 */
const NumberSetting: React.FC<{
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}> = ({ id, label, value, min, max, onCommit }) => {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const parsed = Number(draft);
    const clamped = Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.trunc(parsed))) : min;
    setDraft(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-[8px] font-semibold text-slate-400 uppercase tracking-widest">{label}</label>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={5}
        inputMode="numeric"
        className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-xl font-bold text-sm outline-none focus:ring-4 focus:ring-blue-50"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
        }}
      />
    </div>
  );
};

export const OrgSystem: React.FC<Props> = ({ config, onSave }) => {
  const { showToast } = useToast();
  const [orgData, setOrgData] = useState({ name: '', country: 'BD', address: '', logo: '' });
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const savedToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (savedToastTimer.current) clearTimeout(savedToastTimer.current);
  }, []);

  // Config fields autosave on change; debounce a single confirmation toast.
  const scheduleSavedToast = () => {
    if (savedToastTimer.current) clearTimeout(savedToastTimer.current);
    savedToastTimer.current = setTimeout(() => {
      showToast('System settings saved.', 'success');
    }, 900);
  };
  /**
   * The plain REST backend's organizations table has no `show_on_landing`
   * column (the old migration-0024 showcase consent), so the control stays
   * hidden rather than offering a toggle that cannot persist.
   */

  useEffect(() => {
    const loadOrgData = async () => {
      try {
        const { data: org } = await api.get<{ data: any }>('/api/organizations/current');
        if (!org) return;
        setOrgData({
          name: org.name || '',
          country: org.country || 'BD',
          address: org.address || '',
          logo: org.logo || '',
        });
        if (org.logo) {
          setLogoPreview(getFileUrl(org.logo) ?? null);
        }
      } catch (e) {
        console.warn('[OrgSystem] Could not load organization data:', e);
      }
    };
    loadOrgData();
  }, []);

  const handleChange = (key: keyof AppConfig, value: any) => {
    void (async () => {
      try {
        await onSave({ ...config, [key]: value });
        scheduleSavedToast();
      } catch {
        showToast('Failed to save system settings.', 'error');
      }
    })();
  };

  const handleLogoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 2 * 1024 * 1024) {
        showToast("Logo file size must be less than 2MB.", 'error');
        return;
      }
      if (!file.type.startsWith('image/')) {
        showToast("Logo must be an image file.", 'error');
        return;
      }
      setLogoFile(file);
      const reader = new FileReader();
      reader.onloadend = () => {
        setLogoPreview(reader.result as string);
      };
      reader.readAsDataURL(file);
    }
  };

  const handleOrgDataSave = async () => {
    setIsSaving(true);
    try {
      let logoPath = orgData.logo;
      if (logoFile) {
        const webpLogo = await convertFileToWebP(logoFile);
        // The upload endpoint stores the file as logos/org.webp and stamps
        // organizations.logo with the storage path.
        const res = await uploadFile<{ path: string }>('/api/uploads/logo', webpLogo, 'org.webp');
        logoPath = res?.path || logoPath;
      }
      await api.patch('/api/organizations/current', {
        name: orgData.name,
        country: orgData.country,
        address: orgData.address,
        logo: logoPath,
      });
      showToast('Organization details updated successfully!', 'success');
    } catch (err) {
      console.error('Failed to update organization:', err);
      showToast('Failed to update organization details.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Organization Identity Section */}
      <div className="bg-white p-4 sm:p-6 lg:p-10 rounded-xl border border-slate-100 shadow-sm space-y-6 lg:space-y-8 animate-in slide-in-from-bottom-8 duration-500">
         <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
           <h3 className="text-lg sm:text-xl font-semibold text-slate-900 flex items-center gap-3 min-w-0"><Building2 size={24} className="text-primary shrink-0" /> <span className="min-w-0">Organization Identity</span></h3>
           <button
             onClick={handleOrgDataSave}
             disabled={isSaving}
             className="min-h-11 w-full sm:w-auto px-6 py-2.5 bg-primary text-white rounded-xl font-bold text-sm hover:bg-primary-hover transition-all disabled:opacity-50"
           >
             {isSaving ? 'Saving...' : 'Save Organization'}
           </button>
         </div>

         <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
            <div className="space-y-1">
               <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Organization Name</label>
               <input
                 type="text"
                 aria-label="Organization name"
                 className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold focus:ring-4 focus:ring-blue-50 transition-all outline-none"
                 placeholder="Enter organization name"
                 value={orgData.name}
                 onChange={e => setOrgData({ ...orgData, name: e.target.value })}
               />
            </div>

            <div className="space-y-1">
               <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Country</label>
               <select
                 aria-label="Organization country"
                 className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold outline-none focus:ring-4 focus:ring-blue-50 transition-all appearance-none"
                 value={orgData.country}
                 onChange={e => setOrgData({ ...orgData, country: e.target.value })}
               >
                 {COUNTRIES.map(country => (
                   <option key={country.code} value={country.code}>
                     {getFlagEmoji(country.code)} {country.name}
                   </option>
                 ))}
               </select>
            </div>

            <div className="space-y-1">
               <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Organization Logo</label>
               <div className="flex gap-4 items-center min-w-0">
                 <input
                   type="file"
                   accept="image/*"
                   aria-label="Organization logo"
                   onChange={handleLogoChange}
                   className="min-w-0 flex-1 px-3 sm:px-5 py-3 sm:py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-xs sm:text-sm outline-none focus:ring-4 focus:ring-blue-50 transition-all file:mr-3 sm:file:mr-4 file:py-1 file:px-3 file:rounded-full file:border-0 file:text-xs file:font-bold file:bg-blue-100 file:text-blue-700 hover:file:bg-blue-200"
                 />
                 {logoPreview && (
                   <img src={logoPreview} alt="Logo" className="h-12 w-12 object-contain rounded-xl border-2 border-blue-100" />
                 )}
               </div>
            </div>

            <div className="space-y-1 md:col-span-2">
               <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Address</label>
               <div className="relative">
                 <MapPin className="absolute left-5 top-5 text-slate-300" size={18} />
                 <textarea
                   aria-label="Organization address"
                   className="w-full pl-14 pr-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-blue-50 transition-all resize-none"
                   rows={2}
                   placeholder="Organization address"
                   value={orgData.address}
                   onChange={e => setOrgData({ ...orgData, address: e.target.value })}
                 />
               </div>
            </div>
         </div>
      </div>

      {/* System Configuration Section */}
      <div className="bg-white p-4 sm:p-6 lg:p-10 rounded-xl border border-slate-100 shadow-sm space-y-6 lg:space-y-8 animate-in slide-in-from-bottom-8 duration-500">
         <h3 className="text-lg sm:text-xl font-semibold text-slate-900 flex items-center gap-3 min-w-0"><Globe size={24} className="text-primary shrink-0" /> <span className="min-w-0">System Configuration</span></h3>
         <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
            <div className="space-y-1">
               <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Timezone</label>
               <select aria-label="Organization timezone" className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold outline-none focus:ring-4 focus:ring-blue-50 transition-all" value={config.timezone} onChange={e => handleChange('timezone', e.target.value)}>
                  {TIMEZONE_OPTIONS.map(group => (
                    <optgroup key={group.group} label={group.group}>
                      {group.zones.map(zone => (
                        <option key={zone.value} value={zone.value}>{zone.label}</option>
                      ))}
                    </optgroup>
                  ))}
               </select>
            </div>
            <div className="space-y-1">
               <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Currency</label>
               <input type="text" aria-label="Currency code" className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold focus:ring-4 focus:ring-blue-50 transition-all outline-none" value={config.currency} onChange={e => handleChange('currency', e.target.value)} />
            </div>
         </div>

         <div className="pt-6 lg:pt-8 border-t border-slate-50">
             <div className="grid grid-cols-1 gap-6">
               <div className="space-y-4 p-4 sm:p-6 bg-slate-50 rounded-2xl md:rounded-[2rem] border border-slate-100">
                   <h4 className="font-semibold text-slate-900 text-sm flex items-center gap-2"><Moon size={16} className="text-indigo-500"/> Auto-Absent Automation</h4>
                   <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold text-slate-500">Enable Feature</span>
                      <input type="checkbox" aria-label="Enable auto-absent automation" className="w-5 h-5 accent-indigo-600 rounded-lg" checked={config.autoAbsentEnabled || false} onChange={e => handleChange('autoAbsentEnabled', e.target.checked)} />
                   </div>
                   <div className="space-y-1">
                      <label className="text-[9px] font-semibold text-slate-400 uppercase tracking-widest">Cutoff Time (End of Day)</label>
                      <input type="time" aria-label="Auto-absent cutoff time" className="w-full px-4 py-3 bg-white border border-slate-200 rounded-xl font-bold text-sm outline-none" value={config.autoAbsentTime || '23:55'} onChange={e => handleChange('autoAbsentTime', e.target.value)} />
                      <p className="text-[9px] text-slate-400 mt-1">If no punch found by this time, mark as ABSENT.</p>
                   </div>
               </div>
               <div className="space-y-2 p-4 sm:p-6 bg-slate-50 rounded-2xl md:rounded-[2rem] border border-slate-100">
                   <div className="flex items-center justify-between gap-4">
                      <h4 className="font-semibold text-slate-900 text-sm flex items-center gap-2"><MapPin size={16} className="text-rose-500"/> Allow Check-In Without Location</h4>
                      <input type="checkbox" aria-label="Allow check-in without location" className="w-5 h-5 accent-indigo-600 rounded-lg shrink-0" checked={config.allowCheckInWithoutLocation !== false} onChange={e => handleChange('allowCheckInWithoutLocation', e.target.checked)} />
                   </div>
                   <p className="text-[9px] text-slate-400">When a phone cannot get a location, the employee can still check in with a selfie and a reason. The record is flagged in Attendance Logs.</p>
               </div>

               <div className="space-y-4 p-4 sm:p-6 bg-slate-50 rounded-2xl md:rounded-[2rem] border border-slate-100">
                   <div className="flex items-center justify-between gap-4">
                      <h4 className="font-semibold text-slate-900 text-sm flex items-center gap-2"><Timer size={16} className="text-amber-500"/> Overtime Tracking</h4>
                      <input type="checkbox" aria-label="Enable overtime tracking" className="w-5 h-5 accent-indigo-600 rounded-lg shrink-0" checked={config.overtimeEnabled !== false} onChange={e => handleChange('overtimeEnabled', e.target.checked)} />
                   </div>
                   <p className="text-[9px] text-slate-400 leading-relaxed">
                      Overtime is time worked beyond an employee's scheduled shift length, derived from the attendance punches — no separate timesheet. Sessions closed automatically by the system are excluded.
                   </p>
                   <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <NumberSetting
                        id="overtime-minimum"
                        label="Minimum (min)"
                        value={config.overtimeMinimumMinutes ?? OVERTIME_DEFAULTS.minimumMinutes}
                        min={0}
                        max={1440}
                        onCommit={value => handleChange('overtimeMinimumMinutes', value)}
                      />
                      <NumberSetting
                        id="overtime-grace"
                        label="Grace (min)"
                        value={config.overtimeGraceMinutes ?? OVERTIME_DEFAULTS.graceMinutes}
                        min={0}
                        max={1440}
                        onCommit={value => handleChange('overtimeGraceMinutes', value)}
                      />
                      <NumberSetting
                        id="overtime-rounding"
                        label="Round down (min)"
                        value={config.overtimeRoundingMinutes ?? OVERTIME_DEFAULTS.roundingMinutes}
                        min={0}
                        max={1440}
                        onCommit={value => handleChange('overtimeRoundingMinutes', value)}
                      />
                      <NumberSetting
                        id="overtime-max"
                        label="Session cap (min)"
                        value={config.overtimeMaxMinutesPerDay ?? OVERTIME_DEFAULTS.maxMinutesPerDay}
                        min={0}
                        max={1440}
                        onCommit={value => handleChange('overtimeMaxMinutesPerDay', value)}
                      />
                   </div>
                   <p className="text-[8px] font-medium text-slate-400">
                      Extra time shorter than the minimum is not recorded. A cap of 0 means no cap.
                   </p>
               </div>
             </div>
         </div>
      </div>

      {/* Duty Type Labels Section */}
      <div className="bg-white p-4 sm:p-6 lg:p-10 rounded-xl border border-slate-100 shadow-sm space-y-6 lg:space-y-8 animate-in slide-in-from-bottom-8 duration-500">
         <h3 className="text-lg sm:text-xl font-semibold text-slate-900 flex items-center gap-3 min-w-0"><Tag size={24} className="text-primary shrink-0" /> <span className="min-w-0">Duty Type Labels</span></h3>
         <p className="text-xs text-slate-400 -mt-4">Customize the display names for your two duty types. Internal values remain unchanged.</p>
         <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
            <div className="space-y-1">
               <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Duty Type 1 (e.g. Office, HQ, Remote)</label>
               <input type="text" aria-label="Duty type 1 label" className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold focus:ring-4 focus:ring-blue-50 transition-all outline-none" value={config.dutyLabel1 || 'Office'} onChange={e => handleChange('dutyLabel1', e.target.value)} placeholder="Office" />
            </div>
            <div className="space-y-1">
               <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Duty Type 2 (e.g. Factory, Field, On-site)</label>
               <input type="text" aria-label="Duty type 2 label" className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold focus:ring-4 focus:ring-blue-50 transition-all outline-none" value={config.dutyLabel2 || 'Factory'} onChange={e => handleChange('dutyLabel2', e.target.value)} placeholder="Factory" />
            </div>
         </div>
      </div>
    </div>
  );
};
