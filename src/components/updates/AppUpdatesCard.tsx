import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { useAppUpdateContext } from '../../context/UpdateContext';
import { APP_BUILD_TIME, formatVersion, shortBuildId } from '../../services/updates/version';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatCheckedAt(timestamp: number | null): string {
  if (!timestamp) return 'not checked yet';
  const delta = Date.now() - timestamp;
  if (delta < 60_000) return 'just now';
  if (delta < 60 * 60_000) return `${Math.round(delta / 60_000)} min ago`;
  if (delta < 24 * 60 * 60_000) return `${Math.round(delta / (60 * 60_000))} h ago`;
  return new Date(timestamp).toLocaleString();
}

/**
 * "App updates" panel on the profile page.
 *
 * Shows exactly which build is installed, which build the server publishes,
 * and offers the one manual action left (the "Check now" button). Web builds
 * update themselves; an Android APK needs one confirmation tap from the OS,
 * which is surfaced here with progress and the install-permission link.
 */
export const AppUpdatesCard: React.FC = () => {
  const {
    state,
    web,
    native,
    checkNow,
    downloadNative,
    installNative,
    openInstallSettings,
  } = useAppUpdateContext();

  const busy = state.checking;
  const latestWeb = state.web.latestVersion;
  const checkedAt = formatCheckedAt(state.checkedAt);
  const buildLabel = shortBuildId(state.web.currentBuildId);
  const builtAt = APP_BUILD_TIME ? new Date(APP_BUILD_TIME) : null;

  const status = (() => {
    if (state.checking) return { tone: 'muted' as const, text: 'Checking for updates…' };
    if (native.supported && native.phase === 'ready') {
      return native.error
        ? { tone: 'error' as const, text: native.error }
        : { tone: 'success' as const, text: 'Update downloaded — ready to install.' };
    }
    if (native.supported && native.phase === 'downloading') {
      return { tone: 'muted' as const, text: `Downloading update… ${native.progress}%` };
    }
    if (native.supported && native.phase === 'installing') {
      return {
        tone: 'muted' as const,
        text: 'Installing update… confirm it in the system dialog.',
      };
    }
    if (native.supported && native.phase === 'available') {
      return { tone: 'info' as const, text: 'A new Android version is available.' };
    }
    if (state.web.updateAvailable) {
      return { tone: 'info' as const, text: 'A new web version is available.' };
    }
    if (state.error) return { tone: 'error' as const, text: state.error };
    if (native.error) return { tone: 'error' as const, text: native.error };
    if (state.checkedAt) return { tone: 'success' as const, text: 'You are on the latest version.' };
    return { tone: 'muted' as const, text: 'Updates are checked automatically.' };
  })();

  const statusIcon =
    status.tone === 'success' ? (
      <CheckCircle2 size={16} className="text-emerald-600" />
    ) : status.tone === 'error' ? (
      <AlertTriangle size={16} className="text-rose-600" />
    ) : status.tone === 'info' ? (
      <Download size={16} className="text-primary" />
    ) : (
      <RefreshCw size={16} className="text-slate-400" />
    );

  return (
    <div className="@container">
    <div
      className="bg-white rounded-xl border border-slate-100 shadow-sm p-5 @md:p-8 space-y-5 @md:space-y-6"
      data-testid="app-updates-card"
    >
      <div className="flex flex-col items-start gap-3 @md:flex-row @md:justify-between @md:gap-4">
        <div className="min-w-0">
          <h3 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
            <RefreshCw size={18} className="text-primary" /> App Updates
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            Updates install automatically. An Android update asks for one
            confirmation from the system installer.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void checkNow()}
          disabled={busy || native.phase === 'downloading' || native.phase === 'installing'}
          className="flex min-h-10 flex-shrink-0 items-center gap-2 rounded-xl border border-slate-200 px-4 py-2.5 text-[10px] font-bold uppercase tracking-widest whitespace-nowrap text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-60"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          Check now
        </button>
      </div>

      <dl className="grid grid-cols-1 @md:grid-cols-2 gap-x-6 @lg:gap-x-8 gap-y-4 text-sm">
        <div className="min-w-0">
          <dt className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest">
            Installed version
          </dt>
          <dd className="mt-0.5 font-bold text-slate-800 break-words">
            {formatVersion(
              state.web.currentVersion,
              native.supported ? native.currentVersionCode : null,
            )}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest">
            Latest published
          </dt>
          <dd className="mt-0.5 font-bold text-slate-800 break-words">
            {latestWeb ? formatVersion(latestWeb) : '—'}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest">
            Build
          </dt>
          <dd className="mt-0.5 font-mono text-xs text-slate-600 break-words">
            {buildLabel}
            {builtAt && !Number.isNaN(builtAt.getTime())
              ? ` · ${builtAt.toLocaleDateString()}`
              : ''}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest">
            Last checked
          </dt>
          <dd className="mt-0.5 text-slate-600 break-words">{checkedAt}</dd>
        </div>
      </dl>

      <div className="flex items-start gap-3 rounded-xl bg-slate-50 border border-slate-100 px-4 py-3">
        <span className="mt-0.5 flex-shrink-0">{statusIcon}</span>
        <p
          className={`text-xs leading-relaxed ${
            status.tone === 'error'
              ? 'text-rose-700'
              : status.tone === 'success'
                ? 'text-emerald-700'
                : 'text-slate-600'
          }`}
        >
          {status.text}
        </p>
      </div>

      {native.supported && native.release && (
        <div className="flex items-start gap-3 rounded-xl border border-primary/20 bg-primary/5 px-4 py-3">
          <Smartphone size={18} className="text-primary mt-0.5 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-xs font-bold text-slate-800 break-words">
              Android {native.release.versionName} ({native.release.versionCode})
              {native.mandatory ? ' — required' : ''}
            </p>
            <p className="text-[11px] text-slate-600 mt-0.5 break-words">
              {formatBytes(native.release.size)}
              {native.release.notes ? ` · ${native.release.notes}` : ''}
            </p>
            {native.phase === 'downloading' && (
              <div className="mt-2 h-1.5 bg-white rounded-full overflow-hidden border border-primary/10">
                <div
                  className="h-full bg-primary transition-all duration-300"
                  style={{ width: `${native.progress}%` }}
                />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 mt-3">
              {native.phase === 'available' && (
                <button
                  type="button"
                  onClick={() => void downloadNative()}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-white text-[10px] font-bold uppercase tracking-widest hover:bg-primary-hover transition-colors"
                >
                  <Download size={14} /> Download update
                </button>
              )}
              {native.phase === 'ready' && native.canInstall && (
                <button
                  type="button"
                  onClick={() => void installNative()}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 text-white text-[10px] font-bold uppercase tracking-widest hover:bg-emerald-700 transition-colors"
                >
                  <ShieldCheck size={14} /> Install update
                </button>
              )}
              {native.phase === 'ready' && !native.canInstall && (
                <button
                  type="button"
                  onClick={() => void openInstallSettings()}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-white text-[10px] font-bold uppercase tracking-widest hover:bg-primary-hover transition-colors"
                >
                  <ShieldCheck size={14} /> Allow installs
                </button>
              )}
              {(native.phase === 'available' || native.phase === 'downloading') && (
                <span className="text-[10px] text-slate-500">
                  Downloads in the background on Wi-Fi.
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {!native.supported && (
        <p className="text-[11px] text-slate-400">
          Installed Android app updates appear here. In a browser, new versions
          are applied by the service worker automatically.
        </p>
      )}

      {web.needRefresh && (
        <button
          type="button"
          onClick={() => web.applyUpdate()}
          disabled={web.isUpdating}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-white text-[10px] font-bold uppercase tracking-widest hover:bg-primary-hover transition-colors disabled:opacity-60"
        >
          {web.isUpdating ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          {web.isUpdating ? 'Reloading…' : 'Reload to finish update'}
        </button>
      )}
    </div>
    </div>
  );
};
