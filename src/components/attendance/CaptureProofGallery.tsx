import React from 'react';
import { Camera, CameraOff, MapPin, User } from 'lucide-react';
import type { Attendance } from '../../types';
import type { CaptureMode } from '../../services/dualCamera/types';
import { CAPTURE_MODE_LABEL } from '../../services/dualCamera/types';
import { describeCaptureTiming } from '../../services/dualCamera/labels';

interface Props {
  record: Attendance;
}

interface StageGroup {
  stage: 'Check-in' | 'Check-out';
  front?: string;
  rear?: string;
  mode?: CaptureMode;
  skewMs?: number;
  skewSource?: 'trigger' | 'same-frame' | 'sequential' | 'unknown';
}

const PhotoTile: React.FC<{
  stage: string;
  kind: 'Front' | 'Rear';
  src?: string;
  hasMode: boolean;
}> = ({ stage, kind, src, hasMode }) => {
  const label = stage + ' ' + (kind === 'Front' ? 'front camera photo' : 'rear camera photo');
  const chip = kind === 'Front' ? 'bg-emerald-500' : 'bg-slate-700';
  return (
    <figure>
      {src ? (
        <a
          href={src}
          target="_blank"
          rel="noreferrer"
          className="relative block aspect-[3/4] rounded-xl overflow-hidden bg-slate-100 border border-slate-100 group"
          title={'Open ' + label + ' full size'}
        >
          <img
            src={src}
            alt={label}
            className={`w-full h-full object-cover transition-transform duration-300 group-hover:scale-105 ${kind === 'Front' ? 'scale-x-[-1]' : ''}`}
          />
          <span className={`absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-full text-white text-[7px] font-semibold uppercase tracking-widest flex items-center gap-1 ${chip}`}>
            {kind === 'Front' ? <User size={7} /> : <MapPin size={7} />}
            {stage} · {kind}
          </span>
        </a>
      ) : (
        <div className="relative aspect-[3/4] rounded-xl overflow-hidden bg-slate-100 border border-dashed border-slate-200 flex flex-col items-center justify-center px-2 text-center text-slate-300">
          <CameraOff size={18} />
          <p className="mt-1 text-[7px] font-semibold uppercase tracking-widest leading-relaxed">
            {hasMode ? 'No rear photo' : 'Legacy capture'}
          </p>
          <span className={`absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-full text-white text-[7px] font-semibold uppercase tracking-widest ${chip}`}>
            {stage} · {kind}
          </span>
        </div>
      )}
      <figcaption className="sr-only">{label}</figcaption>
    </figure>
  );
};

/**
 * HR-facing proof block: both photos for check-in and both for check-out,
 * plus the recorded capture strategy and time gap. This is what makes the
 * dual-camera feature auditable rather than just two thumbnails.
 */
export const CaptureProofGallery: React.FC<Props> = ({ record }) => {
  const groups: StageGroup[] = [
    {
      stage: 'Check-in' as const,
      front: record.selfie,
      rear: record.contextPhoto,
      mode: record.captureMode,
      skewMs: record.captureSkewMs,
      skewSource: record.captureMeta?.skewSource,
    },
    {
      stage: 'Check-out' as const,
      front: record.checkoutSelfie,
      rear: record.checkoutContextPhoto,
      mode: record.checkoutCaptureMode,
      skewMs: record.checkoutCaptureSkewMs,
      skewSource: record.checkoutCaptureMeta?.skewSource,
    },
  ].filter((group) => !!group.front || !!group.rear);

  if (groups.length === 0) return null;
  const hasDual = groups.some((group) => !!group.rear || !!group.mode);

  return (
    <div className="rounded-2xl border border-slate-100 bg-slate-50/60 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="text-[9px] font-semibold uppercase tracking-widest text-slate-500 flex items-center gap-1.5">
          <Camera size={11} className="text-primary" /> {hasDual ? 'Dual-camera proof' : 'Capture proof'}
        </p>
        <span className="text-[8px] font-semibold uppercase tracking-widest text-slate-300">
          Stored with this punch
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {groups.flatMap((group) => [
          <PhotoTile
            key={group.stage + '-front'}
            stage={group.stage}
            kind="Front"
            src={group.front}
            hasMode={!!group.mode}
          />,
          <PhotoTile
            key={group.stage + '-rear'}
            stage={group.stage}
            kind="Rear"
            src={group.rear}
            hasMode={!!group.mode}
          />,
        ])}
      </div>

      <div className="mt-3 space-y-1.5">
        {groups.map((group) => (
          <p key={group.stage} className="text-[9px] font-medium text-slate-500 leading-snug">
            <span className="block whitespace-nowrap font-semibold uppercase tracking-widest text-slate-600 sm:inline">{group.stage}</span>
            <span className="mx-1.5 hidden text-slate-300 sm:inline">·</span>
            <span className="font-semibold">{group.mode ? CAPTURE_MODE_LABEL[group.mode] : 'Legacy'}</span>
            <span className="mx-1.5 text-slate-300">·</span>
            {describeCaptureTiming(group.mode, group.skewMs, group.skewSource)}
          </p>
        ))}
      </div>
      <p className="mt-2 text-[8px] font-medium text-slate-400">
        Tap any photo to open it full size. Rear photos are private and expire with their signed link.
      </p>
    </div>
  );
};
