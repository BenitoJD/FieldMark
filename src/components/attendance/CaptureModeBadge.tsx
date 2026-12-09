import React from 'react';
import { Layers, Zap, Camera, CameraOff } from 'lucide-react';
import type { CaptureMode } from '../../services/dualCamera/types';
import { CAPTURE_MODE_LABEL } from '../../services/dualCamera/types';

interface Props {
  mode: CaptureMode | null;
  size?: 'sm' | 'md';
  showIcon?: boolean;
  className?: string;
}

const STYLES: Record<CaptureMode, string> = {
  CONCURRENT: 'bg-emerald-500 text-white ring-emerald-500/20',
  SEQUENTIAL: 'bg-amber-500 text-white ring-amber-500/20',
  SINGLE: 'bg-slate-500 text-white ring-slate-500/20',
  MANUAL: 'bg-sky-600 text-white ring-sky-600/20',
};

const ICONS: Record<CaptureMode, React.ComponentType<{ size?: number; className?: string }>> = {
  CONCURRENT: Zap,
  SEQUENTIAL: Layers,
  SINGLE: Camera,
  MANUAL: CameraOff,
};

/** Small, honest label that always tells the user how the two photos are captured. */
export const CaptureModeBadge: React.FC<Props> = ({ mode, size = 'sm', showIcon = true, className = '' }) => {
  if (!mode) return null;
  const Icon = ICONS[mode];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full font-semibold uppercase tracking-widest ring-2 ${STYLES[mode]} ${
        size === 'sm' ? 'px-3 py-1 text-[8px]' : 'px-4 py-1.5 text-[10px]'
      } ${className}`}
      title={mode === 'CONCURRENT' ? 'Front and rear are captured at the same moment' : mode === 'SEQUENTIAL' ? 'Front first, then the rear camera' : mode === 'SINGLE' ? 'Only one camera is available' : 'Photos are taken with the device camera picker'}
    >
      {showIcon && <Icon size={size === 'sm' ? 9 : 11} />}
      {CAPTURE_MODE_LABEL[mode]}
    </span>
  );
};
