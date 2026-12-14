
import React from 'react';
import { ArrowLeft } from 'lucide-react';
import HelpButton from '../onboarding/HelpButton';

interface Props {
  currentTime: Date;
  onBack: () => void;
}

export const AttendanceHeader: React.FC<Props> = ({ currentTime, onBack }) => {
  return (
    <div className="relative flex flex-col items-center px-4 pb-1 pt-[max(1.25rem,env(safe-area-inset-top))] sm:px-6 sm:pt-10">
      <button
        onClick={onBack}
        aria-label="Back"
        title="Back"
        className="absolute left-4 top-[max(0.75rem,calc(env(safe-area-inset-top)+0.25rem))] flex h-11 w-11 items-center justify-center rounded-xl border border-slate-100 bg-white text-slate-400 shadow-lg active:scale-90 sm:left-6 sm:top-8"
      >
        <ArrowLeft size={20} />
      </button>
      <div className="absolute right-4 top-[max(0.75rem,calc(env(safe-area-inset-top)+0.25rem))] sm:right-6 sm:top-8">
        <HelpButton helpPointId="attendance.clockin" size={20} />
      </div>
      <div className="text-center">
         <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest mb-0.5">
           {currentTime.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }).toUpperCase()}
         </p>
         <p className="text-4xl font-semibold text-[#0f172a] tabular-nums tracking-tighter">
           {currentTime.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })}
         </p>
      </div>
    </div>
  );
};
