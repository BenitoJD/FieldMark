import React, { useEffect, useState } from 'react';
import { Download, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { useAppUpdateContext } from '../context/UpdateContext';

interface BannerView {
  title: string;
  detail: string;
  action: 'web' | 'download' | 'install' | 'permission' | 'progress' | 'installing' | 'none';
  actionLabel?: string;
  mandatory: boolean;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Bottom banner for both update channels.
 *
 * Web updates usually apply themselves (see useServiceWorker); the banner is
 * the manual escape hatch and the confirmation that an update happened.
 * Android updates need one tap for the system installer, so the banner turns
 * the background download into a single "Install" action.
 */
export const PWAUpdateBanner: React.FC = () => {
  const { web, native, downloadNative, installNative, openInstallSettings } =
    useAppUpdateContext();
  const [dismissed, setDismissed] = useState(false);

  const view: BannerView | null = (() => {
    if (native.supported && native.phase === 'ready' && native.release) {
      const size = formatBytes(native.bytes || native.release.size);
      if (!native.canInstall) {
        return {
          title: 'Update downloaded',
          detail: 'Allow "Install unknown apps" for this app, then install the update.',
          action: 'permission',
          actionLabel: 'Allow installs',
          mandatory: native.mandatory,
        };
      }
      return {
        title: native.mandatory ? 'Required update ready' : 'Update ready to install',
        detail:
          native.error ??
          `Version ${native.release.versionName} is downloaded and verified${size ? ' (' + size + ')' : ''}.`,
        action: 'install',
        actionLabel: 'Install',
        mandatory: native.mandatory,
      };
    }

    if (native.supported && native.phase === 'downloading') {
      return {
        title: 'Downloading update…',
        detail: `${native.progress}% of ${formatBytes(native.totalBytes) || 'the update'}`,
        action: 'progress',
        mandatory: native.mandatory,
      };
    }

    // The system installer is a translucent window over the app, so the page
    // never gets a visibility change while it is open. Show the real state
    // instead of falling through to the "offline ready" notice.
    if (native.supported && native.phase === 'installing') {
      return {
        title: 'Installing update…',
        detail: 'Confirm the update in the system dialog.',
        action: 'installing',
        mandatory: native.mandatory,
      };
    }

    if (native.supported && native.phase === 'available' && native.release) {
      return {
        title: native.mandatory ? 'Required update available' : 'Update available',
        detail: `Version ${native.release.versionName} (${formatBytes(native.release.size)}) is ready to download.`,
        action: 'download',
        actionLabel: 'Download',
        mandatory: native.mandatory,
      };
    }

    if (native.supported && native.phase === 'error' && native.release) {
      const installFailed = native.errorKind === 'install';
      return {
        title: installFailed ? 'Update could not be installed' : 'Update download failed',
        detail: native.error ?? 'The update could not be downloaded.',
        // Retrying a signing-key mismatch can never work; the message tells
        // the user to reinstall instead. A failed download can be retried.
        action: installFailed ? 'none' : 'download',
        actionLabel: installFailed ? undefined : 'Retry',
        mandatory: native.mandatory,
      };
    }

    if (web.needRefresh) {
      return {
        title: 'App update available',
        detail: web.isUpdating
          ? 'Installing the update — the app will reload.'
          : 'A new version is downloaded and installs automatically.',
        action: 'web',
        actionLabel: web.isUpdating ? undefined : 'Update now',
        mandatory: false,
      };
    }

    if (web.offlineReady) {
      return {
        title: 'Ready for offline use',
        detail: 'The app is cached and keeps working without a connection.',
        action: 'none',
        mandatory: false,
      };
    }

    return null;
  })();

  const viewKey = view
    ? `${view.action}:${native.phase}:${native.release?.versionCode ?? ''}:${
        native.error ?? ''
      }:${web.needRefresh ? 'web' : ''}`
    : 'none';

  // A new kind of update deserves to be seen again, even if the last one was
  // dismissed.
  useEffect(() => {
    setDismissed(false);
  }, [viewKey]);

  if (!view || dismissed) return null;

  const onAction = async () => {
    if (view.action === 'web') web.applyUpdate();
    else if (view.action === 'download') await downloadNative();
    else if (view.action === 'install') await installNative();
    else if (view.action === 'permission') await openInstallSettings();
  };

  const isProgress = view.action === 'progress' || view.action === 'installing';
  const icon = isProgress ? (
    <RefreshCw size={20} className="text-primary animate-spin" />
  ) : view.action === 'install' ? (
    <ShieldCheck size={20} className="text-emerald-600" />
  ) : (
    <Download size={20} className="text-primary" />
  );

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="app-update-banner"
      className="fixed bottom-20 md:bottom-6 left-4 right-4 md:left-auto md:right-6 md:w-96 z-[100] animate-in slide-in-from-bottom-4"
    >
      <div className="bg-white border border-slate-200 rounded-2xl shadow-xl p-4 flex items-center gap-4">
        <div className="p-2.5 bg-primary/10 rounded-xl flex-shrink-0">{icon}</div>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-bold text-slate-800 tracking-tight">{view.title}</p>
          <p className="text-[10px] text-slate-500 mt-0.5">{view.detail}</p>
          {view.action === 'progress' && (
            <div
              className="mt-2 h-1.5 bg-slate-100 rounded-full overflow-hidden"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={native.progress}
            >
              <div
                className="h-full bg-primary transition-all duration-300"
                style={{ width: `${native.progress}%` }}
              />
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {view.action !== 'none' &&
            view.action !== 'progress' &&
            view.action !== 'installing' &&
            view.actionLabel && (
            <button
              onClick={onAction}
              disabled={web.isUpdating}
              className="px-3 py-1.5 bg-primary text-white rounded-lg text-[10px] font-bold uppercase tracking-wider hover:bg-primary-hover transition-colors disabled:opacity-60"
            >
              {view.actionLabel}
            </button>
          )}
          {view.action === 'none' && !view.mandatory && (
            <button
              onClick={() => setDismissed(true)}
              className="px-3 py-1.5 text-slate-500 rounded-lg text-[10px] font-bold uppercase tracking-wider hover:bg-slate-100 transition-colors"
            >
              OK
            </button>
          )}
          {!view.mandatory && view.action !== 'progress' && view.action !== 'installing' && (
            <button
              onClick={() => setDismissed(true)}
              className="p-1.5 text-slate-400 hover:text-slate-600 transition-colors"
              title="Dismiss"
              aria-label="Dismiss update notice"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
