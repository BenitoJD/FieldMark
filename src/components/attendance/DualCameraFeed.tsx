import React, { useEffect, useRef } from 'react';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  Flashlight,
  FlaskConical,
  ImagePlus,
  Loader2,
  MapPin,
  RefreshCw,
  User,
} from 'lucide-react';
import type {
  CaptureMode,
  CaptureSource,
  EngineStage,
} from '../../services/dualCamera/types';
import { CaptureModeBadge } from './CaptureModeBadge';
import { useUpdateBlocker } from '../../hooks/useUpdateBlocker';

interface Props {
  stage: EngineStage;
  mode: CaptureMode | null;
  source: CaptureSource | null;
  frontStream: MediaStream | null;
  rearStream: MediaStream | null;
  error: string | null;
  facing: 'front' | 'rear';
  isTorchOn: boolean;
  toggleTorch: () => void;
  showSuccess: boolean;
  progress: number;
  hint: string;
  warnings: string[];
  isMobile: boolean;
  manualFront: string | null;
  manualRear: string | null;
  manualBusy: boolean;
  takeManualPhoto: (kind: 'front' | 'rear') => Promise<string | null>;
  clearManualPhoto: (kind: 'front' | 'rear') => void;
  onRetry: () => void;
  onOpenLab?: () => void;
  children?: React.ReactNode;
}

/** Attach a MediaStream to a <video> element (React does not set srcObject). */
const StreamVideo: React.FC<{ stream: MediaStream; mirrored: boolean; label: string }> = ({
  stream,
  mirrored,
  label,
}) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.srcObject = stream;
    void video.play().catch(() => undefined);
    return () => {
      if (video.srcObject === stream) video.srcObject = null;
    };
  }, [stream]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      aria-label={label}
      className={`w-full h-full object-cover ${mirrored ? 'scale-x-[-1]' : ''}`}
    />
  );
};

const TileShell: React.FC<{ children: React.ReactNode; label: string; accent: string }> = ({
  children,
  label,
  accent,
}) => (
  <div className="relative w-full aspect-[3/4] rounded-[2rem] overflow-hidden bg-slate-900 shadow-xl ring-4 ring-white">
    {children}
    <div
      className={`absolute top-3 left-3 px-2.5 py-1 rounded-full text-[8px] font-semibold uppercase tracking-widest text-white shadow-lg ${accent}`}
    >
      {label}
    </div>
  </div>
);

const Placeholder: React.FC<{ icon: React.ReactNode; title: string; detail?: string }> = ({
  icon,
  title,
  detail,
}) => (
  <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-4 text-white/45">
    <div className="mb-2">{icon}</div>
    <p className="text-[9px] font-semibold uppercase tracking-widest leading-relaxed">{title}</p>
    {detail && <p className="mt-1 text-[8px] font-medium leading-snug text-white/30">{detail}</p>}
  </div>
);

export const DualCameraFeed: React.FC<Props> = ({
  stage,
  mode,
  source,
  frontStream,
  rearStream,
  error,
  facing,
  isTorchOn,
  toggleTorch,
  showSuccess,
  progress,
  hint,
  warnings,
  isMobile,
  manualFront,
  manualRear,
  manualBusy,
  takeManualPhoto,
  clearManualPhoto,
  onRetry,
  onOpenLab,
  children,
}) => {
  // A service-worker update reloads the page. That must never happen while a
  // punch is being captured, the cameras are switching, or the pair is waiting
  // to be reviewed/submitted.
  useUpdateBlocker(stage === 'capturing' || stage === 'switching' || stage === 'review');

  const isManual = stage === 'manual' || mode === 'MANUAL';
  const isStarting = stage === 'starting';
  const isCapturing = stage === 'capturing';
  const isSwitching = stage === 'switching';
  const hasError = stage === 'error' && !!error;
  const showTorch = isMobile && !!frontStream && !isManual && stage !== 'error';
  const rearLive = !!rearStream && (stage === 'preview' || stage === 'switching');
  const rearNative = mode === 'CONCURRENT' && source === 'native';

  const rearPlaceholder = (() => {
    if (rearNative) {
      return (
        <Placeholder
          icon={<Camera size={30} className="text-white/40" />}
          title="Rear camera"
          detail="Captured natively at check-in"
        />
      );
    }
    if (mode === 'SEQUENTIAL') {
      return (
        <Placeholder
          icon={<Camera size={30} className="text-white/35" />}
          title="Rear camera next"
          detail="Automatic after the front photo"
        />
      );
    }
    if (mode === 'SINGLE' || (mode === null && !isManual)) {
      return (
        <Placeholder
          icon={<CameraOff size={30} className="text-white/30" />}
          title="No rear camera"
          detail="This device has one camera"
        />
      );
    }
    return (
      <Placeholder
        icon={<Camera size={30} className="text-white/35" />}
        title="Rear photo"
        detail="Optional — proves where you are"
      />
    );
  })();

  return (
    <div className="mx-auto w-full max-w-[clamp(240px,calc(150dvh-670px),620px)]">
      <div className="relative grid grid-cols-2 gap-3 sm:gap-5">
        {/* Front / identity tile */}
        <TileShell label="You" accent="bg-emerald-500">
          {frontStream && !isManual ? (
            <StreamVideo stream={frontStream} mirrored label="Front camera preview" />
          ) : manualFront ? (
            <img src={manualFront} alt="Manually captured front photo" className="w-full h-full object-cover" />
          ) : (
            <Placeholder
              icon={isStarting ? <Loader2 size={30} className="animate-spin text-white/50" /> : <User size={30} className="text-white/30" />}
              title={isManual ? 'Front photo' : isStarting ? 'Starting camera' : 'Camera offline'}
              detail={isManual ? 'Tap to take your photo' : undefined}
            />
          )}

          {isManual && (
            <div className="absolute inset-x-0 bottom-0 p-3 bg-gradient-to-t from-black/70 to-transparent flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void takeManualPhoto('front')}
                disabled={manualBusy}
                className="min-h-[44px] w-full rounded-xl bg-white/95 text-slate-900 text-[10px] font-semibold uppercase tracking-widest flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {manualBusy ? <Loader2 size={14} className="animate-spin" /> : <ImagePlus size={14} />}
                {manualFront ? 'Retake front' : 'Take front photo'}
              </button>
              {manualFront && (
                <button
                  type="button"
                  onClick={() => clearManualPhoto('front')}
                  className="text-[9px] font-semibold uppercase tracking-widest text-white/70 hover:text-white"
                >
                  Remove
                </button>
              )}
            </div>
          )}

          {showTorch && (
            <button
              type="button"
              onClick={toggleTorch}
              aria-label={isTorchOn ? 'Turn torch off' : 'Turn torch on'}
              title="Toggle torch"
              className={`absolute top-3 right-3 w-9 h-9 rounded-xl flex items-center justify-center pointer-events-auto backdrop-blur-md ${
                isTorchOn ? 'bg-amber-400 text-white' : 'bg-black/35 text-white'
              }`}
            >
              <Flashlight size={15} />
            </button>
          )}

          {facing === 'front' && !isManual && stage === 'preview' && (
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-black/45 backdrop-blur-md text-[8px] font-semibold uppercase tracking-widest text-white/80 whitespace-nowrap">
              Face the camera
            </div>
          )}
        </TileShell>

        {/* Rear / place tile */}
        <TileShell label="Surroundings" accent="bg-slate-700/80">
          {rearLive ? (
            <StreamVideo stream={rearStream as MediaStream} mirrored={false} label="Rear camera preview" />
          ) : manualRear ? (
            <img src={manualRear} alt="Manually captured surroundings photo" className="w-full h-full object-cover" />
          ) : (
            rearPlaceholder
          )}

          {isSwitching && (
            <div className="absolute inset-0 bg-slate-950/35 flex flex-col items-center justify-center px-4 text-center">
              <div className="relative w-14 h-14 mb-3">
                <svg viewBox="0 0 36 36" className="w-14 h-14 -rotate-90">
                  <circle cx="18" cy="18" r="15" fill="none" stroke="rgba(255,255,255,0.2)" strokeWidth="3" />
                  <circle
                    cx="18"
                    cy="18"
                    r="15"
                    fill="none"
                    stroke="#34d399"
                    strokeWidth="3"
                    strokeDasharray={`${Math.max(1, Math.min(1, progress)) * 94.2} 94.2`}
                    strokeLinecap="round"
                  />
                </svg>
                <MapPin size={18} className="absolute inset-0 m-auto text-emerald-300" />
              </div>
              <p className="text-[9px] font-semibold uppercase tracking-widest text-white leading-relaxed">
                Show your surroundings
              </p>
              <p className="mt-1 text-[8px] font-medium text-white/60">Auto-captures in a moment</p>
            </div>
          )}

          {isManual && (
            <div className="absolute inset-x-0 bottom-0 p-3 bg-gradient-to-t from-black/70 to-transparent flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void takeManualPhoto('rear')}
                disabled={manualBusy}
                className="min-h-[44px] w-full rounded-xl bg-white/95 text-slate-900 text-[10px] font-semibold uppercase tracking-widest flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {manualBusy ? <Loader2 size={14} className="animate-spin" /> : <ImagePlus size={14} />}
                {manualRear ? 'Retake rear' : 'Take rear photo'}
              </button>
              {manualRear && (
                <button
                  type="button"
                  onClick={() => clearManualPhoto('rear')}
                  className="text-[9px] font-semibold uppercase tracking-widest text-white/70 hover:text-white"
                >
                  Remove
                </button>
              )}
            </div>
          )}
        </TileShell>

        {/* Capture / error / success overlays cover both tiles */}
        {isCapturing && (
          <div className="absolute inset-0 z-20 rounded-[2rem] bg-slate-950/75 backdrop-blur-sm flex flex-col items-center justify-center px-6 text-center">
            <Loader2 size={40} className="animate-spin text-emerald-400 mb-3" />
            <p className="text-sm font-semibold uppercase tracking-widest text-white">Capturing both</p>
            <p className="mt-1 text-[10px] font-medium text-white/60">{hint}</p>
          </div>
        )}

        {hasError && (
          <div className="absolute inset-0 z-20 rounded-[2rem] bg-slate-950/90 flex flex-col items-center justify-center px-6 text-center">
            <CameraOff size={36} className="text-rose-400 mb-3" />
            <p className="text-[10px] font-semibold uppercase tracking-widest text-white leading-relaxed">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-4 min-h-[44px] px-5 rounded-xl bg-white text-slate-900 text-[10px] font-semibold uppercase tracking-widest flex items-center gap-2"
            >
              <RefreshCw size={14} /> Try again
            </button>
          </div>
        )}

        {showSuccess && (
          <div className="absolute inset-0 z-30 rounded-[2rem] bg-emerald-600/95 flex flex-col items-center justify-center text-white">
            <div className="p-4 bg-white rounded-full shadow-2xl mb-3">
              <CheckCircle2 size={44} className="text-emerald-500 animate-bounce" />
            </div>
            <h3 className="text-lg font-semibold uppercase tracking-widest">Verified</h3>
          </div>
        )}
      </div>

      {/* Status row */}
      <div className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 px-2">
        <CaptureModeBadge mode={mode} />
        <span className="text-[9px] font-semibold uppercase tracking-widest text-slate-400 text-center">
          {hint}
        </span>
        {onOpenLab && (
          <button
            type="button"
            onClick={onOpenLab}
            className="inline-flex min-h-[40px] items-center gap-1 px-1 text-[9px] font-semibold uppercase tracking-widest text-primary hover:underline"
            title="Test both cameras and export a capability report"
          >
            <FlaskConical size={10} /> Test cameras
          </button>
        )}
      </div>

      {warnings.length > 0 && !hasError && (
        <p className="mt-1.5 text-center text-[8px] font-semibold uppercase tracking-wider text-amber-600 px-4">
          {warnings[warnings.length - 1]}
        </p>
      )}

      {children && <div className="mt-2 flex min-w-0 justify-center">{children}</div>}
    </div>
  );
};
