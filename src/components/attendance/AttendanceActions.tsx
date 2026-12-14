
import React from 'react';
import { AlertCircle, AlertTriangle, RefreshCw, Fingerprint } from 'lucide-react';
import { Attendance } from '../../types';

interface Props {
  dutyType: 'OFFICE' | 'FACTORY';
  dutyLabel?: string;
  remarks: string;
  setRemarks: (val: string) => void;
  onSubmit: () => void;
  status: 'idle' | 'loading' | 'success';
  isDisabled: boolean;
  activeRecord?: Attendance;
  canSkipLocation?: boolean;
  withoutLocation?: boolean;
  onToggleWithoutLocation?: () => void;
}

export const AttendanceActions: React.FC<Props> = ({
  dutyType, dutyLabel, remarks, setRemarks, onSubmit, status, isDisabled, activeRecord,
  canSkipLocation, withoutLocation, onToggleWithoutLocation
}) => {
  const displayLabel = dutyLabel || (dutyType === 'FACTORY' ? 'Factory' : 'Office');
  const remarksRequired = dutyType === 'FACTORY' || !!withoutLocation;
  const remarksPlaceholder = withoutLocation
    ? (dutyType === 'FACTORY' ? `${displayLabel} Name & why no location...` : 'Why is your location not available?')
    : (dutyType === 'FACTORY' ? `${displayLabel} Name & Details...` : 'Optional remarks...');

  return (
    <div className="flex shrink-0 flex-col items-center gap-3 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 sm:gap-4 sm:px-8 sm:pb-12 sm:pt-4">
      {canSkipLocation && !withoutLocation && (
        <div className="w-full max-w-[320px] p-3 space-y-2 bg-amber-50 border border-amber-300 rounded-2xl">
          <p className="flex items-center gap-2 text-xs font-semibold text-amber-800">
            <AlertTriangle size={14} className="shrink-0" />
            Location not detected
          </p>
          <button
            type="button"
            onClick={onToggleWithoutLocation}
            className="w-full min-h-[44px] px-3 rounded-xl bg-amber-700 hover:bg-amber-800 active:scale-95 transition-all text-sm font-bold text-white"
          >
            Check in without location
          </button>
        </div>
      )}
      {withoutLocation && (
        <div className="w-full max-w-[320px] pl-3 pr-1 flex items-center justify-between gap-2 bg-amber-50 border border-amber-300 rounded-2xl">
          <p className="py-2 text-xs font-semibold text-amber-800 leading-snug">
            {dutyType === 'FACTORY'
              ? `Remark added. Add the ${displayLabel} details, then tap Check In. HR will see this flag.`
              : 'Remark added. Tap Check In to continue. HR will see this flag.'}
          </p>
          <button
            type="button"
            onClick={onToggleWithoutLocation}
            className="shrink-0 min-h-[44px] px-2 text-xs font-bold text-amber-800 underline"
          >
            Cancel
          </button>
        </div>
      )}
      <div className="w-full max-w-[320px] space-y-2">
        <p className="text-[9px] font-semibold text-slate-400 uppercase tracking-widest px-2 flex items-center gap-1.5">
          {remarksRequired && <AlertCircle size={10} className="text-emerald-500" />}
          {displayLabel} {remarksRequired && "(Mandatory)"}
        </p>
        <input
          type="text"
          aria-label={`${displayLabel} remarks`}
          placeholder={remarksPlaceholder}
          className={`min-h-[48px] w-full rounded-2xl border bg-white px-5 py-3 text-xs font-bold text-slate-700 outline-none shadow-sm transition-all placeholder:text-slate-300 ${remarksRequired && !remarks ? 'border-emerald-200 bg-emerald-50/10' : 'border-slate-100'}`}
          value={remarks}
          onChange={e => setRemarks(e.target.value)}
        />
      </div>

      <div className="w-full max-w-[320px]">
        <button 
          onClick={onSubmit}
          disabled={isDisabled}
          className={`flex min-h-[56px] w-full items-center justify-center gap-3 rounded-2xl bg-primary px-4 py-4 text-lg font-semibold uppercase tracking-[0.1em] text-white shadow-xl shadow-primary-light transition-all hover:bg-primary-hover active:scale-95 disabled:opacity-20 sm:text-[20px]`}
        >
          {status === 'loading' ? (
            <RefreshCw className="animate-spin" size={18}/> 
          ) : (
            <>
              <Fingerprint size={18} /> 
              {activeRecord ? 'Check Out' : 'Check In'}
            </>
          )}
        </button>
      </div>
    </div>
  );
};
