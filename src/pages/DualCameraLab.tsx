import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  ClipboardCopy,
  Download,
  FlaskConical,
  Layers,
  Loader2,
  Monitor,
  Play,
  ShieldCheck,
  Smartphone,
  Square,
  XCircle,
  Zap,
} from 'lucide-react';
import { useDualCamera } from '../hooks/attendance/useDualCamera';
import type { CaptureMode, DualCaptureResult } from '../services/dualCamera/types';
import { CAPTURE_MODE_LABEL } from '../services/dualCamera/types';
import { CaptureModeBadge } from '../components/attendance/CaptureModeBadge';
import { useToast } from '../context/ToastContext';
import { downloadFile } from '../utils/downloadFile';
import { preflightNativePermissions } from '../utils/nativePermissions';

interface Props {
  onBack: () => void;
}

type ForcedMode = 'AUTO' | CaptureMode;

const PreviewVideo: React.FC<{ stream: MediaStream | null; mirrored?: boolean; label: string }> = ({
  stream,
  mirrored = false,
  label,
}) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) void video.play().catch(() => undefined);
    return () => {
      if (video.srcObject === stream) video.srcObject = null;
    };
  }, [stream]);
  return (
    <div className="relative aspect-[3/4] rounded-2xl overflow-hidden bg-slate-900 ring-2 ring-slate-200">
      {stream ? (
        <video
          ref={ref}
          autoPlay
          playsInline
          muted
          aria-label={label}
          className={`w-full h-full object-cover ${mirrored ? 'scale-x-[-1]' : ''}`}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-white/30">
          <Camera size={26} />
          <p className="mt-2 text-[8px] font-semibold uppercase tracking-widest">No live stream</p>
        </div>
      )}
    </div>
  );
};

const CheckRow: React.FC<{ ok: boolean | null; label: string; detail?: string }> = ({ ok, label, detail }) => (
  <div className="flex items-start gap-2.5 py-1.5">
    {ok === null ? (
      <Square size={14} className="text-slate-300 mt-0.5 shrink-0" />
    ) : ok ? (
      <CheckCircle2 size={14} className="text-emerald-500 mt-0.5 shrink-0" />
    ) : (
      <XCircle size={14} className="text-rose-400 mt-0.5 shrink-0" />
    )}
    <div className="min-w-0">
      <p className="text-[11px] font-semibold text-slate-700 leading-tight">{label}</p>
      {detail && <p className="text-[9px] font-medium text-slate-400 leading-snug mt-0.5 break-words">{detail}</p>}
    </div>
  </div>
);

const formatBytes = (bytes: number): string => {
  if (!bytes) return '—';
  if (bytes < 1024) return bytes + ' B';
  return Math.round(bytes / 1024) + ' KB';
};

const MATRIX = [
  {
    device: 'Android app · Camera2 concurrent pair',
    expected: 'Simultaneous · native',
    proof: 'Both photos share a near-zero trigger skew; source is native.',
    icon: Smartphone,
  },
  {
    device: 'Android app · no concurrent pair',
    expected: 'In sequence · native',
    proof: 'Rear is captured immediately after the front by Camera2; source is native.',
    icon: Smartphone,
  },
  {
    device: 'Phone browser (Chrome/Safari)',
    expected: 'In sequence',
    proof: 'Front frame, automatic switch, rear frame; skew is the real ~1–3 s gap.',
    icon: Smartphone,
  },
  {
    device: 'Laptop / desktop · two webcams',
    expected: 'Simultaneous',
    proof: 'Two live streams; both frames sampled in the same animation frame.',
    icon: Monitor,
  },
  {
    device: 'Laptop / desktop · one webcam',
    expected: 'Single camera',
    proof: 'Front only; the review screen says the rear photo is unavailable.',
    icon: Monitor,
  },
];

export const DualCameraLab: React.FC<Props> = ({ onBack }) => {
  const { showToast } = useToast();
  const {
    engineId, stage, mode, source, frontStream, rearStream, capabilities, error,
    isTorchOn, toggleTorch, progress, hint, warnings,
    start, stop, capture, manualFront, manualRear, manualBusy,
    takeManualPhoto, clearManualPhoto, canCapture,
  } = useDualCamera();

  const [forcedMode, setForcedMode] = useState<ForcedMode>('AUTO');
  const [result, setResult] = useState<DualCaptureResult | null>(null);
  const [captureMs, setCaptureMs] = useState<number | null>(null);
  const [lastStartedAt, setLastStartedAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const autoStartedFor = useRef(0);

  const runStart = useCallback(async () => {
    setResult(null);
    setCaptureMs(null);
    setBusy(true);
    setLastStartedAt(new Date().toISOString());
    try {
      // On Android the capability probe should run after the OS camera
      // permission exists, otherwise an OEM may hide its concurrent pairs.
      await preflightNativePermissions(['camera']);
      await start(forcedMode === 'AUTO' ? {} : { forceMode: forcedMode });
    } finally {
      setBusy(false);
    }
  }, [forcedMode, start]);

  const runCapture = useCallback(async () => {
    if (!canCapture) {
      showToast('Start the cameras first.', 'warning');
      return;
    }
    setBusy(true);
    const started = performance.now();
    try {
      const captured = await capture({ sequentialSettleMs: 900 });
      setResult(captured);
      setCaptureMs(Math.round(performance.now() - started));
    } catch (err: any) {
      if (err?.code !== 'CANCELLED') {
        showToast(err?.message || 'Capture failed.', 'error');
      }
    } finally {
      setBusy(false);
    }
  }, [canCapture, capture, showToast]);

  const buildReport = useCallback(() => {
    return {
      schema: 'gracewood.dual-camera-report/v1',
      generatedAt: new Date().toISOString(),
      startedAt: lastStartedAt,
      environment: capabilities?.environment ?? 'unknown',
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      platform: capabilities?.platform ?? 'unknown',
      forcedMode,
      selected: {
        mode,
        source,
        stage,
        error,
        hint,
      },
      capabilities: capabilities
        ? {
            recommendedMode: capabilities.recommendedMode,
            supportsSimultaneous: capabilities.supportsSimultaneous,
            supportsSequential: capabilities.supportsSequential,
            secureContext: capabilities.secureContext,
            mediaDevicesAvailable: capabilities.mediaDevicesAvailable,
            isMobile: capabilities.isMobile,
            reasons: capabilities.reasons,
            videoInputs: capabilities.videoInputs.map((input) => ({
              label: input.label,
              facing: input.facing,
              deviceIdPrefix: input.deviceId.slice(0, 8),
            })),
            nativeReport: capabilities.nativeReport,
          }
        : null,
      lastCapture: result
        ? {
            mode: result.mode,
            source: result.source,
            skewMs: Math.round(result.skewMs),
            skewSource: result.skewSource,
            durationMs: captureMs,
            front: {
              width: result.frontWidth,
              height: result.frontHeight,
              bytes: result.frontBytes,
              capturedAt: new Date(result.frontCapturedAt).toISOString(),
            },
            rear: result.rear
              ? {
                  width: result.rearWidth,
                  height: result.rearHeight,
                  bytes: result.rearBytes,
                  capturedAt: new Date(result.rearCapturedAt).toISOString(),
                }
              : null,
            devices: result.sourceDeviceLabels,
            warnings: result.warnings,
            native: result.native,
          }
        : null,
      checks: {
        nativePlugin: capabilities?.nativeReport?.available ?? false,
        nativeConcurrent: capabilities?.nativeReport?.concurrentSupported ?? false,
        videoInputs: capabilities?.videoInputs.length ?? 0,
        simultaneous: capabilities?.supportsSimultaneous ?? false,
        sequential: capabilities?.supportsSequential ?? false,
      },
    };
  }, [capabilities, captureMs, error, forcedMode, hint, lastStartedAt, mode, result, source, stage]);

  const handleCopy = async () => {
    const text = JSON.stringify(buildReport(), null, 2);
    try {
      await navigator.clipboard.writeText(text);
      showToast('Diagnostics report copied to the clipboard.', 'success');
    } catch {
      showToast('Clipboard is unavailable. Use Download instead.', 'error');
    }
  };

  const handleDownload = async () => {
    const text = JSON.stringify(buildReport(), null, 2);
    try {
      await downloadFile('dual-camera-report-' + Date.now() + '.json', text, 'application/json');
      showToast('Report saved.', 'success');
    } catch {
      showToast('Could not save the report.', 'error');
    }
  };

  // Probe the device and start the preview immediately: this page exists to
  // test the cameras, and the capability card is populated by the engine's
  // probe. Keyed by engineId so React StrictMode's recreated engine also starts.
  useEffect(() => {
    if (engineId === 0 || autoStartedFor.current === engineId) return;
    autoStartedFor.current = engineId;
    void runStart();
  }, [engineId, runStart]);

  useEffect(() => {
    return () => stop();
  }, [stop]);

  const hasNative = capabilities?.nativeReport?.available === true;
  const native = capabilities?.nativeReport;
  const nativeCameraCount = native?.cameras.length ?? 0;
  const nativeCameraText =
    native?.cameras
      .map((camera) => camera.facing + (camera.id ? ' (#' + camera.id + ')' : ''))
      .join(', ') || 'none';

  return (
    <div className="min-h-screen bg-[#fcfdfe]">
      <div className="mx-auto max-w-6xl py-5 sm:py-7 lg:py-8">
        <div className="mb-5 flex items-center gap-3 sm:mb-6">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-100 bg-white text-slate-500 shadow-sm transition-colors hover:text-primary"
          >
            <ArrowLeft size={20} />
          </button>
          <div>
            <p className="text-[9px] font-semibold uppercase tracking-[0.25em] text-primary">Diagnostics</p>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-3xl">Dual Camera Lab</h1>
          </div>
          <div className="ml-auto hidden sm:flex items-center gap-2 text-[10px] font-semibold uppercase tracking-widest text-slate-400">
            <FlaskConical size={14} /> Test both cameras on this device
          </div>
        </div>

        <p className="mb-5 max-w-3xl text-sm leading-relaxed text-slate-500 sm:mb-7">
          Run this page on every phone and laptop you plan to use. It reports what the device can do,
          captures a real front + rear pair, and exports a JSON report you can send to IT. No attendance
          record is created and no photo leaves the device.
        </p>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 lg:gap-5">
          {/* Capability card */}
          <section className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm sm:rounded-3xl sm:p-6 lg:col-span-1">
            <div className="flex items-center gap-2 mb-4">
              <ShieldCheck size={16} className="text-primary" />
              <h2 className="text-[11px] font-semibold uppercase tracking-widest text-slate-500">Capabilities</h2>
            </div>

            {!capabilities ? (
              <div className="flex items-center gap-2 text-slate-400 text-xs py-6">
                <Loader2 size={16} className="animate-spin" /> Probing this device…
              </div>
            ) : (
              <>
                <div className="mb-4 flex flex-wrap items-center gap-2">
                  <CaptureModeBadge mode={mode ?? capabilities.recommendedMode} size="md" />
                  <span className="text-[9px] font-semibold uppercase tracking-widest text-slate-400">
                    {capabilities.platform === 'android-native' ? 'Android app' : 'Browser'}
                  </span>
                </div>

                <div className="divide-y divide-slate-50">
                  <CheckRow ok={hasNative} label="Native Camera2 plugin" detail={native?.reason || (hasNative ? 'API ' + native?.apiLevel + ' · ' + (native?.manufacturer || '') + ' ' + (native?.model || '') : 'Using the browser camera engine')} />
                  <CheckRow ok={native?.concurrentSupported ?? null} label="Native simultaneous pair" detail={native?.concurrentPairs.length ? native.concurrentPairs.map((pair) => pair.join(' + ')).join(' · ') : 'No concurrent combination reported'} />
                  <CheckRow
                    ok={capabilities.videoInputs.length > 0 || nativeCameraCount > 0}
                    label="Cameras"
                    detail={
                      nativeCameraCount > 0
                        ? nativeCameraCount + ' native: ' + nativeCameraText
                        : capabilities.videoInputs.length + ' browser input(s): ' +
                          (capabilities.videoInputs.map((input) => input.label || 'unlabelled').join(', ') || 'none')
                    }
                  />
                  <CheckRow ok={capabilities.supportsSimultaneous} label="Simultaneous capture" detail={capabilities.supportsSimultaneous ? 'Both cameras can be live together' : 'Will fall back to sequential or single'} />
                  <CheckRow ok={capabilities.supportsSequential} label="Sequential capture" detail={capabilities.supportsSequential ? 'Front then rear is supported' : 'Single camera only'} />
                  <CheckRow ok={capabilities.secureContext} label="Secure context" detail={capabilities.secureContext ? 'HTTPS / localhost' : 'Camera APIs are blocked'} />
                </div>

                <div className="mt-4 rounded-2xl bg-slate-50 p-3">
                  <p className="mb-1 text-[8px] font-semibold uppercase tracking-widest text-slate-400">Environment</p>
                  <p className="text-[10px] font-medium text-slate-600 break-words">{capabilities.environment}</p>
                </div>

                <div className="mt-4 space-y-1">
                  {capabilities.reasons.map((reason, index) => (
                    <p key={index} className="text-[9px] font-medium text-slate-400 leading-relaxed flex gap-1.5">
                      <span className="text-slate-300">•</span> {reason}
                    </p>
                  ))}
                </div>
              </>
            )}
          </section>

          {/* Live test card */}
          <section className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm sm:rounded-3xl sm:p-6 lg:col-span-2">
            <div className="flex flex-wrap items-center gap-3 mb-4">
              <div className="flex items-center gap-2">
                <Zap size={16} className="text-primary" />
                <h2 className="text-[11px] font-semibold uppercase tracking-widest text-slate-500">Live capture test</h2>
              </div>
              <div className="ml-auto flex items-center gap-2">
                <label htmlFor="lab-forced-mode" className="text-[8px] font-semibold uppercase tracking-widest text-slate-400">
                  Strategy
                </label>
                <select
                  id="lab-forced-mode"
                  value={forcedMode}
                  onChange={(event) => setForcedMode(event.target.value as ForcedMode)}
                  disabled={stage === 'preview' || stage === 'capturing' || stage === 'switching'}
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-[10px] font-semibold text-slate-600 disabled:opacity-50"
                >
                  <option value="AUTO">Automatic</option>
                  <option value="CONCURRENT">Force simultaneous</option>
                  <option value="SEQUENTIAL">Force sequential</option>
                  <option value="SINGLE">Force single</option>
                  <option value="MANUAL">Manual picker</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 max-w-md mx-auto">
              <PreviewVideo stream={frontStream} mirrored label="Front camera preview" />
              <PreviewVideo stream={rearStream} label="Rear camera preview" />
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <CaptureModeBadge mode={mode} />
              <span className="text-[9px] font-semibold uppercase tracking-widest text-slate-400">{hint || 'Camera idle'}</span>
              {warnings.length > 0 && (
                <span className="inline-flex items-center gap-1 text-[9px] font-semibold text-amber-600">
                  <AlertTriangle size={10} /> {warnings[warnings.length - 1]}
                </span>
              )}
            </div>

            {stage === 'switching' && (
              <div className="mt-3 h-1.5 w-full max-w-md mx-auto rounded-full bg-slate-100 overflow-hidden">
                <div className="h-full bg-emerald-500 transition-all" style={{ width: Math.round(progress * 100) + '%' }} />
              </div>
            )}

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => void runStart()}
                disabled={busy}
                className="min-h-[44px] px-4 rounded-xl bg-slate-900 text-white text-[10px] font-semibold uppercase tracking-widest flex items-center gap-2 disabled:opacity-50"
              >
                {busy && stage === 'starting' ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
                {stage === 'preview' ? 'Restart cameras' : 'Start cameras'}
              </button>
              <button
                type="button"
                onClick={() => void runCapture()}
                disabled={busy || !canCapture}
                className="min-h-[44px] px-4 rounded-xl bg-primary text-white text-[10px] font-semibold uppercase tracking-widest flex items-center gap-2 disabled:opacity-40"
              >
                {busy && stage !== 'starting' ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
                Capture test pair
              </button>
              {frontStream && (
                <button
                  type="button"
                  onClick={() => void toggleTorch()}
                  className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-slate-600 text-[10px] font-semibold uppercase tracking-widest flex items-center gap-2"
                >
                  Torch {isTorchOn ? 'on' : 'off'}
                </button>
              )}
              <button
                type="button"
                onClick={stop}
                className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-slate-500 text-[10px] font-semibold uppercase tracking-widest"
              >
                Stop
              </button>
            </div>

            {stage === 'manual' && (
              <div className="mt-4 rounded-2xl border border-sky-100 bg-sky-50/60 p-4">
                <p className="text-[10px] font-semibold text-sky-800 mb-2">
                  No live stream — use the device camera picker twice.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => void takeManualPhoto('front')} disabled={manualBusy} className="min-h-[40px] px-3 rounded-xl bg-white border border-sky-200 text-[9px] font-semibold uppercase tracking-widest text-sky-800">
                    {manualFront ? 'Retake front' : 'Take front'}
                  </button>
                  <button type="button" onClick={() => void takeManualPhoto('rear')} disabled={manualBusy} className="min-h-[40px] px-3 rounded-xl bg-white border border-sky-200 text-[9px] font-semibold uppercase tracking-widest text-sky-800">
                    {manualRear ? 'Retake rear' : 'Take rear'}
                  </button>
                  {manualFront && <button type="button" onClick={() => clearManualPhoto('front')} className="text-[9px] font-semibold uppercase tracking-widest text-sky-700 underline">Clear front</button>}
                  {manualRear && <button type="button" onClick={() => clearManualPhoto('rear')} className="text-[9px] font-semibold uppercase tracking-widest text-sky-700 underline">Clear rear</button>}
                </div>
              </div>
            )}

            {error && stage === 'error' && (
              <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-[10px] font-semibold text-rose-700 flex items-center gap-2">
                <XCircle size={14} /> {error}
              </div>
            )}
          </section>
        </div>

        {/* Result */}
        {result && (
          <section className="mt-4 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm sm:mt-5 sm:rounded-3xl sm:p-6">
            <div className="flex flex-wrap items-center gap-3 mb-4">
              <CheckCircle2 size={16} className="text-emerald-500" />
              <h2 className="text-[11px] font-semibold uppercase tracking-widest text-slate-500">Test result</h2>
              <span className="text-[9px] font-semibold uppercase tracking-widest text-slate-400">
                {captureMs != null ? captureMs + ' ms round trip' : ''}
              </span>
              <div className="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
                <button type="button" onClick={() => void handleCopy()} className="min-h-[40px] px-3 rounded-xl border border-slate-200 text-[9px] font-semibold uppercase tracking-widest text-slate-600 flex items-center gap-1.5">
                  <ClipboardCopy size={13} /> Copy report
                </button>
                <button type="button" onClick={() => void handleDownload()} className="min-h-[40px] px-3 rounded-xl bg-slate-900 text-white text-[9px] font-semibold uppercase tracking-widest flex items-center gap-1.5">
                  <Download size={13} /> Download JSON
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <div className="md:col-span-2 grid grid-cols-2 gap-3">
                <figure>
                  <img src={result.front} alt="Captured front test frame" className="w-full aspect-[3/4] object-cover rounded-2xl ring-2 ring-slate-100" />
                  <figcaption className="mt-1.5 text-[9px] font-semibold uppercase tracking-widest text-slate-400">Front · {formatBytes(result.frontBytes)}</figcaption>
                </figure>
                <figure>
                  {result.rear ? (
                    <img src={result.rear} alt="Captured rear test frame" className="w-full aspect-[3/4] object-cover rounded-2xl ring-2 ring-slate-100" />
                  ) : (
                    <div className="w-full aspect-[3/4] rounded-2xl bg-slate-50 ring-2 ring-slate-100 flex flex-col items-center justify-center text-center px-3">
                      <Camera size={24} className="text-slate-300" />
                      <p className="mt-2 text-[8px] font-semibold uppercase tracking-widest text-slate-400">No rear photo</p>
                    </div>
                  )}
                  <figcaption className="mt-1.5 text-[9px] font-semibold uppercase tracking-widest text-slate-400">
                    Rear · {result.rear ? formatBytes(result.rearBytes) : 'not available'}
                  </figcaption>
                </figure>
              </div>

              <div className="space-y-3">
                <div className="rounded-2xl bg-slate-50 p-3">
                  <p className="text-[8px] font-semibold uppercase tracking-widest text-slate-400">Mode</p>
                  <p className="text-sm font-semibold text-slate-800">{CAPTURE_MODE_LABEL[result.mode]}</p>
                  <p className="text-[9px] font-medium text-slate-500 mt-0.5">{result.source === 'native' ? 'Camera2 plugin' : result.source === 'webcam' ? 'Browser cameras' : 'File picker'}</p>
                </div>
                <div className="rounded-2xl bg-slate-50 p-3">
                  <p className="text-[8px] font-semibold uppercase tracking-widest text-slate-400">Skew</p>
                  <p className="text-sm font-semibold text-slate-800 tabular-nums">{Math.round(result.skewMs)} ms</p>
                  <p className="text-[9px] font-medium text-slate-500 mt-0.5">{result.skewSource}</p>
                </div>
                <div className="rounded-2xl bg-slate-50 p-3">
                  <p className="text-[8px] font-semibold uppercase tracking-widest text-slate-400">Frames</p>
                  <p className="text-[10px] font-medium text-slate-600">
                    Front {result.frontWidth}×{result.frontHeight}<br />
                    Rear {result.rearWidth ? result.rearWidth + '×' + result.rearHeight : '—'}
                  </p>
                </div>
                {result.native && (
                  <div className="rounded-2xl bg-slate-50 p-3">
                    <p className="text-[8px] font-semibold uppercase tracking-widest text-slate-400">Native</p>
                    <p className="text-[10px] font-medium text-slate-600">
                      API {result.native.apiLevel}<br />
                      Concurrent {result.native.concurrentSupported ? 'yes' : 'no'}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {result.warnings.length > 0 && (
              <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 space-y-1">
                {result.warnings.map((warning, index) => (
                  <p key={index} className="text-[9px] font-medium text-amber-700 leading-relaxed">{warning}</p>
                ))}
              </div>
            )}
          </section>
        )}

        {/* What to expect */}
        <section className="mt-4 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm sm:mt-5 sm:rounded-3xl sm:p-6">
          <div className="flex items-center gap-2 mb-4">
            <Layers size={16} className="text-primary" />
            <h2 className="text-[11px] font-semibold uppercase tracking-widest text-slate-500">What to expect on each device</h2>
          </div>
          <div className="hidden grid-cols-[minmax(0,1.1fr)_minmax(0,0.8fr)_minmax(0,1.4fr)] gap-3 border-b border-slate-100 pb-2 sm:grid">
            <span className="text-[8px] font-semibold uppercase tracking-widest text-slate-400">Device</span>
            <span className="text-[8px] font-semibold uppercase tracking-widest text-slate-400">Expected</span>
            <span className="text-[8px] font-semibold uppercase tracking-widest text-slate-400">What proves it</span>
          </div>
          <ul className="divide-y divide-slate-50">
            {MATRIX.map((row) => (
              <li key={row.device} className="grid gap-1 py-3 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,0.8fr)_minmax(0,1.4fr)] sm:items-start sm:gap-3">
                <span className="flex items-start gap-2 text-[11px] font-semibold leading-snug text-slate-700">
                  <row.icon size={13} className="mt-0.5 shrink-0 text-slate-400" />
                  <span className="min-w-0"><span className="sr-only">Device: </span>{row.device}</span>
                </span>
                <span className="text-[11px] font-medium leading-snug text-slate-600"><span className="sr-only">Expected: </span>{row.expected}</span>
                <p className="text-[11px] font-medium leading-relaxed text-slate-500"><span className="sr-only">What proves it: </span>{row.proof}</p>
              </li>
            ))}
          </ul>
        </section>

        {/* Checklist */}
        <section className="mt-4 rounded-2xl bg-slate-900 p-4 text-white sm:mt-5 sm:rounded-3xl sm:p-6">
          <h2 className="text-[11px] font-semibold uppercase tracking-widest text-white/60 mb-3">Field test checklist</h2>
          <ol className="space-y-2 text-[11px] font-medium text-white/80 list-decimal list-inside">
            <li>Open this page on the phone/laptop — the cameras start automatically. Grant camera permission if asked.</li>
            <li>Compare the badge with the table above. “Simultaneous” is only shown when both cameras really are live together.</li>
            <li>Press <strong className="text-white">Capture test pair</strong>; both photos must show different scenes (your face and the room).</li>
            <li>On a phone, the rear photo is taken automatically after a short “show your surroundings” pause — that is the sequential fallback.</li>
            <li>Press <strong className="text-white">Download JSON</strong> and send the file to IT if the result differs from the table.</li>
            <li>Then do one real attendance check-in and confirm the review screen and a second punch show both photos.</li>
          </ol>
          <p className="mt-4 text-[9px] font-medium text-white/40 leading-relaxed">
            Privacy: test photos stay in this browser tab. Nothing is uploaded and no attendance row is created on this page.
          </p>
        </section>
      </div>
    </div>
  );
};

export default DualCameraLab;
