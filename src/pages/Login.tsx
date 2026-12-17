
declare global {
  interface Window {
    PasswordCredential: typeof PasswordCredential;
  }
  interface PasswordCredentialData {
    id: string;
    password: string;
    name?: string;
    iconURL?: string;
  }
  class PasswordCredential extends Credential {
    constructor(data: PasswordCredentialData);
    readonly password: string;
  }
}

import React, { useState, useEffect, useRef } from 'react';
import { appConfirm } from '../utils/appConfirm';
import { Mail, Lock, ArrowRight, AlertCircle, RefreshCw, Eye, EyeOff, Download, X, Share, MoreVertical, RotateCcw, CheckCircle2 } from 'lucide-react';
import { hrService } from '../services/hrService';
import { useToast } from '../context/ToastContext';
import { useDialogA11y } from '../hooks/useDialogA11y';

// The REST backend URL always resolves (same-origin fallback), so the app is
// effectively always connected — a bad URL surfaces as request errors.
const BACKEND_CONNECTED = true;

interface LoginProps {
  onLoginSuccess: (user: any) => void;
  initError?: string;
}

/** Product pillars shown on the desktop brand panel (all shipped features). */
const BRAND_POINTS = ['Attendance & shift tracking', 'Leave requests and approvals', 'People, reports and announcements'];

/** The logomark on its own; the caller controls the size. */
const BrandMark: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`relative flex-shrink-0 ${className}`}>
    <div aria-hidden="true" className="absolute inset-0 -z-10 rounded-full bg-primary-light opacity-60 blur-[50px]"></div>
    <img
      src="/img/login-logo.png"
      className="relative h-full w-full object-contain drop-shadow-xl"
      alt="Grace Wood Industry Logo"
    />
  </div>
);

/** Logo + wordmark used at the top of the card on phones and tablets. */
const BrandLogo = () => (
  <div className="flex flex-col items-center justify-center gap-4 sm:gap-6">
    <BrandMark className="h-20 w-20 sm:h-24 sm:w-24 md:h-28 md:w-28" />
    <div className="text-center">
      <h1 className="text-center text-2xl font-semibold leading-tight tracking-tighter sm:text-3xl md:text-4xl">
        <span className="text-primary">Grace Wood</span>{' '}
        {/* emerald-400 (#00d492) was ~1.93:1 on the white card; emerald-700
            keeps the brand pairing while clearing 3:1 for the large wordmark. */}
        <span className="text-[#047857] dark:text-emerald-400">Industry</span>
      </h1>
      <p className="mt-1 text-[9px] font-bold uppercase tracking-[0.2em] text-slate-400 sm:text-[10px]">Personnel Gateway</p>
    </div>
  </div>
);

/**
 * Desktop brand panel — the marketing half of the split card. The card
 * header is hidden at `lg`, so the page keeps exactly one visible heading.
 */
const BrandPanel = () => (
  <aside
    className="relative hidden overflow-hidden bg-slate-900 lg:flex lg:w-[42%] lg:flex-shrink-0 lg:flex-col lg:justify-between lg:p-10 xl:p-12 2xl:p-14"
  >
    <div aria-hidden="true" className="pointer-events-none absolute -right-24 -top-28 h-72 w-72 rounded-full bg-primary/50 blur-3xl"></div>
    <div aria-hidden="true" className="pointer-events-none absolute -bottom-32 -left-20 h-80 w-80 rounded-full bg-emerald-500/20 blur-3xl"></div>

    <div className="relative flex flex-col items-start gap-6 2xl:gap-8">
      <BrandMark className="h-20 w-20 xl:h-24 xl:w-24 2xl:h-28 2xl:w-28" />
      <div>
        <h1 className="text-2xl font-semibold leading-tight tracking-tighter text-white xl:text-3xl 2xl:text-4xl">
          Grace Wood <span className="text-emerald-300">Industry</span>
        </h1>
        <p className="mt-2 text-[10px] font-bold uppercase tracking-[0.2em] text-slate-400">Personnel Gateway</p>
      </div>
    </div>

    <ul className="relative mt-10 space-y-3 2xl:mt-12 2xl:space-y-4">
      {BRAND_POINTS.map((point) => (
        <li key={point} className="flex items-start gap-3 text-sm font-medium leading-snug text-slate-300 2xl:text-base">
          <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-emerald-400"></span>
          <span className="min-w-0">{point}</span>
        </li>
      ))}
    </ul>

    <p className="relative mt-10 text-[9px] font-semibold uppercase tracking-[0.3em] text-slate-500 2xl:text-[10px]">Grace Wood Industry HR</p>
  </aside>
);

const Login: React.FC<LoginProps> = ({ onLoginSuccess, initError }) => {
  const { showToast } = useToast();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState(initError || '');
  const [isLoading, setIsLoading] = useState(false);
  const [showForgot, setShowForgot] = useState(false);
  // Ref (not state) guard: a programmatic double submit fires both handlers in
  // the same tick, before React re-renders the disabled button, so the state
  // flag alone does not prevent two POST /api/auth/login requests.
  const loginInFlightRef = useRef(false);

  // Install Help State
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);
  const [canPrompt, setCanPrompt] = useState(false);

  // Reset Cache is destructive and used to sit one stray tap away from the
  // login button, so it now lives behind a small "Maintenance" disclosure.
  const [showMaintenance, setShowMaintenance] = useState(false);

  const installDialog = useDialogA11y({
    open: showInstallHelp,
    onClose: () => setShowInstallHelp(false),
  });

  const isConfigured = BACKEND_CONNECTED;

  useEffect(() => {
    // 1. Detect platform
    // iOS: only Safari-based browsers on Apple devices
    // Mobile: Android, HarmonyOS (Honor/Huawei), or any other mobile device
    const ua = navigator.userAgent;
    const ios = /iPad|iPhone|iPod/.test(ua) && !(window as any).MSStream;
    const mobile = /Android|HarmonyOS|webOS|BlackBerry|Opera Mini|IEMobile|Mobile/i.test(ua) || ios;
    setIsIOS(ios);
    setIsMobile(mobile);

    // 2. Check if already installed as PWA (standalone mode)
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches
      || (window.navigator as any).standalone === true;
    setIsInstalled(isStandalone);

    // 3. Check Native Prompt Status (Immediate)
    if ((window as any).deferredPWAPrompt) {
      setCanPrompt(true);
    }

    // 4. Listen for Native Prompt Event (Async)
    const handlePwaReady = () => setCanPrompt(true);
    window.addEventListener('pwa-install-available', handlePwaReady);

    return () => window.removeEventListener('pwa-install-available', handlePwaReady);
  }, []);

  const handleInstallClick = async () => {
    // 1. Try Native Prompt First (Android/Desktop Chrome)
    const promptEvent = (window as any).deferredPWAPrompt;

    if (promptEvent) {
      promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      console.log(`User response to install prompt: ${outcome}`);

      if (outcome === 'accepted') {
        (window as any).deferredPWAPrompt = null;
        setCanPrompt(false);
      }
    } else {
      // 2. Fallback: Show instructions
      // On iOS: show Safari share instructions
      // On Android (non-Chrome browsers like Honor): show browser menu instructions
      setShowInstallHelp(true);
    }
  };

  // Full "nuclear" reset — destroys every client-side trace of the app so a
  // post-migration stale cache (Workbox precache, Supabase auth IndexedDB,
  // stale subscription ref, etc.) cannot survive into the next session.
  // Steps run in best-effort order; any individual failure must not block the
  // final reload.
  const handleSystemReset = async () => {
    if (!(await appConfirm({ title: "Reset App Cache", message: "Reset App Cache? This will sign you out and reload the app.", confirmText: "Reset" }))) return;
    try {
      // 1. Wipe Workbox / runtime caches (the SW unregister below does NOT
      //    clear these — they live independently in CacheStorage).
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k).catch(() => false)));
      }
      // 2. Unregister every service worker.
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.unregister().catch(() => false)));
      }
      // 3. Drop every IndexedDB database (Supabase auth lives here on some
      //    browsers; clearing it ensures a fully fresh session).
      if ('indexedDB' in window && (indexedDB as any).databases) {
        try {
          const dbs: { name?: string }[] = await (indexedDB as any).databases();
          await Promise.all(
            dbs.map(db =>
              db.name
                ? new Promise<void>((res) => {
                    const req = indexedDB.deleteDatabase(db.name!);
                    req.onsuccess = req.onerror = req.onblocked = () => res();
                  })
                : Promise.resolve()
            )
          );
        } catch { /* indexedDB.databases() not supported on Safari < 14 */ }
      }
      // 4. Wipe web storage.
      try { localStorage.clear(); } catch { /* private mode */ }
      try { sessionStorage.clear(); } catch { /* private mode */ }
    } finally {
      // 5. Hard reload with a cache-bust query so the HTML shell itself is
      //    re-requested from the network.
      window.location.replace(window.location.pathname + '?_=' + Date.now());
    }
  };

  // Non-destructive sibling of the Reset button: ask the active service
  // worker to check for a new build. If one is waiting, vite-plugin-pwa's
  // controllerchange handler will reload the page automatically; otherwise
  // the user gets a toast that they are already current.
  const handleCheckForUpdates = async () => {
    if (!('serviceWorker' in navigator)) {
      showToast('Service workers not supported in this browser.', 'error');
      return;
    }
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) {
        showToast('App is not installed as a PWA.', 'info');
        return;
      }
      await reg.update();
      if (reg.waiting) {
        showToast('Update found — reloading…', 'success');
        // Ask the waiting SW to take over; controllerchange triggers reload.
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      } else {
        showToast('You are on the latest version.', 'success');
      }
    } catch (err: any) {
      console.error('[Login] Update check failed:', err);
      showToast('Could not check for updates.', 'error');
    }
  };

  // Trigger iOS Safari / WKWebView "Save Password" via hidden form submission.
  //
  // Why this works:
  //   Safari only triggers the password save dialog on a real form navigation,
  //   not on XHR/fetch-only logins. We create a hidden form targeting a hidden
  //   iframe and submit it. The iframe absorbs the resulting 404.
  //
  // iOS PWA (standalone) specifics:
  //   WKWebView requires the form to be rendered (painted) for at least one
  //   animation frame before submission, otherwise credential detection is skipped.
  //   We also set the iframe src to about:blank first so WKWebView treats it as
  //   a valid navigation target (empty iframes can be ignored in standalone mode).
  //
  // IMPORTANT: This must be called BEFORE onLoginSuccess triggers a route change,
  //   otherwise the login form's DOM context is lost and Safari won't associate
  //   the credentials with this page. We wrap onLoginSuccess in the rAF callback
  //   so the form is submitted first, then login completes.
  const triggerSafariPasswordSave = (onComplete: () => void) => {
    try {
      const iframe = document.createElement('iframe');
      iframe.name = 'safari-password-save';
      iframe.src = 'about:blank';
      iframe.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;';
      document.body.appendChild(iframe);

      const form = document.createElement('form');
      form.method = 'POST';
      // Use the current page URL so Safari associates saved credentials with this origin.
      // The iframe absorbs the navigation; the 405/404 response doesn't matter.
      form.action = window.location.href;
      form.target = 'safari-password-save';
      form.autocomplete = 'on';

      const emailInput = document.createElement('input');
      emailInput.type = 'email';
      emailInput.name = 'username';
      emailInput.autocomplete = 'username';
      emailInput.value = email;
      form.appendChild(emailInput);

      const pwInput = document.createElement('input');
      pwInput.type = 'password';
      pwInput.name = 'password';
      pwInput.autocomplete = 'current-password';
      pwInput.value = password;
      form.appendChild(pwInput);

      document.body.appendChild(form);

      // Hand control back to React immediately — the dashboard transition is
      // now off the critical path. The form submission still runs (in the
      // same tick) so Safari sees the keystrokes-on-form and offers to save
      // credentials; we just don't gate the navigation on rAF anymore.
      // Previously double-rAF blocked onComplete for 30–100ms on slow iOS
      // devices.
      try { form.submit(); } catch { /* iframe may absorb error */ }
      onComplete();
      setTimeout(() => {
        try { form.remove(); } catch { /* already gone */ }
        try { iframe.remove(); } catch { /* already gone */ }
      }, 3000);
    } catch (_) {
      // If anything fails, still complete login
      onComplete();
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    // Single-flight: ignore a second submit while the first request is pending.
    if (loginInFlightRef.current) return;
    if (!isConfigured) {
      setError(`CRITICAL: Backend is not configured.`);
      return;
    }
    loginInFlightRef.current = true;
    setIsLoading(true);
    setError('');

    try {
      const result = await hrService.login(email, password);
      if (result.user) {
        // Detect iOS: all iOS browsers use WebKit, so PasswordCredential is never
        // truly supported even if the global exists (e.g. Chrome on iOS is WKWebView).
        const ua = navigator.userAgent;
        const isIOSDevice = /iPad|iPhone|iPod/.test(ua) && !(window as any).MSStream;

        // "Save Password" — two strategies by platform:
        //   1. Chrome/Edge/Android browser & PWA: Credential Management API
        //   2. iOS Safari & iOS PWA (standalone): hidden form submission trick
        //
        // For iOS: the hidden form MUST be submitted while the login page DOM is
        // still mounted. If we call onLoginSuccess first, React unmounts the page
        // and Safari loses the credential context. So on iOS we submit the form
        // first (via rAF) and call onLoginSuccess in the completion callback.
        // For non-iOS: we complete login first, then save credentials async.

        if (isIOSDevice) {
          triggerSafariPasswordSave(() => {
            onLoginSuccess(result.user!);
          });
        } else {
          onLoginSuccess(result.user);

          setTimeout(() => {
            try {
              if (window.PasswordCredential) {
                const cred = new window.PasswordCredential({
                  id: email,
                  password: password,
                  name: result.user!.name || email,
                });
                navigator.credentials.store(cred).catch(() => {});
              }
            } catch (_) { /* Silently ignore */ }
          }, 300);
        }
      } else {
        const msg = result.error || 'Login Failed. Check credentials.';
        setError(msg);
      }
    } catch (err: any) {
      setError(`System Error: ${err.message}`);
    } finally {
      loginInFlightRef.current = false;
      setIsLoading(false);
    }
  };

  return (
    <div className="relative flex min-h-[100dvh] w-full flex-col overflow-x-clip bg-[#f8fafc] pt-[env(safe-area-inset-top)]">
      {/* Dynamic Background */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="absolute -right-[10%] -top-[10%] h-[40%] w-[40%] rounded-full bg-primary-light opacity-70 blur-[100px]"></div>
        <div className="absolute -bottom-[10%] -left-[10%] h-[40%] w-[40%] rounded-full bg-teal-500/5 blur-[100px]"></div>
      </div>

      <main className="relative mx-auto flex w-full max-w-[26rem] flex-1 flex-col justify-center px-4 py-8 sm:max-w-[30rem] sm:px-6 sm:py-10 lg:max-w-5xl lg:py-12 xl:max-w-[68rem] 2xl:max-w-[76rem] 2xl:py-16">
        {/* Database Connection Indicator */}
        <div className="mb-3 hidden items-center justify-end md:flex">
          <div className="flex items-center gap-2 rounded-full border border-slate-100 bg-white/80 px-4 py-1.5 shadow-sm backdrop-blur-md">
            <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500"></span>
            <span className="text-[9px] font-semibold uppercase tracking-[0.18em] text-slate-500">Backend Connected</span>
          </div>
        </div>

        <div className="animate-in fade-in zoom-in duration-500">
          <div className="overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-[0_18px_50px_-30px_rgba(15,23,42,0.35)] lg:flex lg:rounded-[2rem] lg:shadow-[0_40px_120px_-60px_rgba(15,23,42,0.55)]">
            <BrandPanel />

            <div className="min-w-0 p-6 sm:p-8 lg:flex lg:w-[58%] lg:flex-col lg:justify-center lg:p-10 xl:p-12 2xl:p-14">
              <div className="mx-auto w-full max-w-[26rem] 2xl:max-w-[30rem]">
                <div className="lg:hidden">
                  <BrandLogo />
                </div>

                {/* Forgot Password Flow */}
                {showForgot ? (
                  <div className="mt-8 space-y-6 lg:mt-0">
                    <div className="flex flex-col items-center gap-5 text-center">
                      <div className="rounded-full bg-emerald-50 p-4">
                        <CheckCircle2 size={36} className="text-emerald-500" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-800">Contact your administrator</p>
                        <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
                          Password resets are handled internally. Ask an HR administrator to reset your password in the Team Directory, then sign in with the new password.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setShowForgot(false); }}
                        className="flex min-h-[52px] w-full items-center justify-center gap-3 rounded-xl bg-primary px-4 py-4 text-xs font-semibold uppercase tracking-[0.2em] text-white shadow-sm transition-all hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 active:scale-[0.97]"
                      >
                        Back to Login <ArrowRight size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ) : (
                <form onSubmit={handleLogin} className="mt-8 space-y-6 lg:mt-0" autoComplete="on" method="post" action=".">
                  <div className="space-y-4 sm:space-y-5">
                    <div className="space-y-1.5">
                      <label htmlFor="login-email" className="block px-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500 2xl:text-[11px]">Organization Email</label>
                      <div className="group relative">
                        <Mail className="pointer-events-none absolute left-4 top-1/2 z-10 -translate-y-1/2 text-slate-400 transition-colors group-focus-within:text-primary sm:left-5" size={18} aria-hidden="true" />
                        <input
                          id="login-email"
                          type="email"
                          name="email"
                          autoComplete="username"
                          required
                          className="w-full rounded-2xl border border-slate-100 bg-slate-50 py-3.5 pl-11 pr-4 text-sm font-semibold text-slate-900 outline-none transition-all placeholder:font-normal placeholder:text-slate-400 focus:border-primary focus:bg-white focus:ring-4 focus:ring-primary-light sm:py-4 sm:pl-14 sm:pr-5 2xl:rounded-[1.25rem] 2xl:py-5 2xl:text-base"
                          value={email}
                          onChange={e => setEmail(e.target.value)}
                          placeholder="e.g. name@company.com"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label htmlFor="login-password" className="block px-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500 2xl:text-[11px]">Security Credentials</label>
                      <div className="group relative">
                        <Lock className="pointer-events-none absolute left-4 top-1/2 z-10 -translate-y-1/2 text-slate-400 transition-colors group-focus-within:text-primary sm:left-5" size={18} aria-hidden="true" />
                        <input
                          id="login-password"
                          type={showPassword ? "text" : "password"}
                          name="password"
                          autoComplete="current-password"
                          required
                          className="w-full rounded-2xl border border-slate-100 bg-slate-50 py-3.5 pl-11 pr-14 text-sm font-semibold text-slate-900 outline-none transition-all placeholder:font-normal placeholder:text-slate-400 focus:border-primary focus:bg-white focus:ring-4 focus:ring-primary-light sm:py-4 sm:pl-14 sm:pr-16 2xl:rounded-[1.25rem] 2xl:py-5 2xl:text-base"
                          value={password}
                          onChange={e => setPassword(e.target.value)}
                          placeholder="Your secret key"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword(!showPassword)}
                          aria-label={showPassword ? "Hide password" : "Show password"}
                          aria-pressed={showPassword}
                          title={showPassword ? "Hide password" : "Show password"}
                          className="absolute right-1.5 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:right-2"
                        >
                          <span aria-hidden="true">{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {error && (
                    <div role="alert" aria-live="assertive" className="animate-in shake flex items-start gap-2.5 rounded-xl border border-rose-100 bg-rose-50 p-3.5 text-rose-600">
                      <AlertCircle size={16} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
                      <span className="min-w-0 break-words text-xs font-semibold leading-relaxed">{error}</span>
                    </div>
                  )}

                  <div className="space-y-3">
                    <button
                      type="submit"
                      disabled={isLoading}
                      className="flex min-h-[52px] w-full items-center justify-center gap-3 rounded-xl bg-primary px-4 py-4 text-xs font-semibold uppercase tracking-[0.2em] text-white shadow-sm transition-all hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 active:scale-[0.97] disabled:opacity-70 2xl:min-h-[60px] 2xl:text-sm"
                    >
                      {isLoading ? <RefreshCw className="animate-spin" size={18} /> : <>Continue <ArrowRight size={16} /></>}
                    </button>

                    <button
                      type="button"
                      onClick={() => { setShowForgot(true); }}
                      className="flex min-h-11 w-full items-center justify-center rounded-xl text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 transition-colors hover:bg-slate-50 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary 2xl:text-xs"
                    >
                      Forgot Password?
                    </button>

                    {/* Utils Row: Install & Reset — two columns on phones so no
                        label is ever clipped, one centred row from `sm` up. */}
                    <div className="grid grid-cols-2 gap-1 border-t border-slate-100 pt-3 sm:flex sm:flex-wrap sm:items-center sm:justify-center sm:pt-4">
                       {!isInstalled && (
                       <button
                         type="button"
                         onClick={handleInstallClick}
                         className="flex min-h-11 items-center justify-center gap-2 rounded-xl px-2 py-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500 transition-colors hover:bg-slate-50 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:px-3 sm:tracking-[0.14em] 2xl:text-[11px]"
                       >
                         <Download size={12} className="flex-shrink-0" aria-hidden="true" /> {isIOS && !canPrompt ? "App Guide" : "Install App"}
                       </button>
                       )}

                       <button
                         type="button"
                         onClick={handleCheckForUpdates}
                         className="flex min-h-11 items-center justify-center gap-2 rounded-xl px-2 py-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500 transition-colors hover:bg-slate-50 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:px-3 sm:tracking-[0.14em] 2xl:text-[11px]"
                         title="Check for app updates without signing out"
                       >
                         <RefreshCw size={12} className="flex-shrink-0" aria-hidden="true" /> Updates
                       </button>

                       <button
                         type="button"
                         onClick={() => setShowMaintenance(v => !v)}
                         aria-expanded={showMaintenance}
                         aria-controls="login-maintenance-panel"
                         className="col-span-2 flex min-h-11 items-center justify-center gap-2 rounded-xl px-2 py-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500 transition-colors hover:bg-slate-50 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:col-auto sm:px-3 sm:tracking-[0.14em] 2xl:text-[11px]"
                         title="Advanced maintenance tools"
                       >
                         <RotateCcw size={12} className="flex-shrink-0" aria-hidden="true" /> Maintenance
                       </button>
                    </div>

                    {showMaintenance && (
                      <div id="login-maintenance-panel" className="mt-2 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-left animate-in fade-in duration-200">
                        <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">Maintenance</p>
                        <p className="mt-1 text-xs font-medium leading-relaxed text-slate-500">
                          Reset Cache clears stored app data and signs you out. Check for updates above first — it is safe and does not sign you out.
                        </p>
                        <button
                          type="button"
                          onClick={handleSystemReset}
                          className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-xl border border-rose-200 bg-white px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-rose-600 transition-colors hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                        >
                          <RotateCcw size={12} aria-hidden="true" /> Reset Cache…
                        </button>
                      </div>
                    )}
                  </div>
                </form>
                )} {/* end showForgot */}
              </div>
            </div>
          </div>
        </div>

        {/* System Version */}
        <p className="mt-6 text-center text-[8px] font-semibold uppercase tracking-[0.4em] text-slate-400">Grace Wood Industry HR</p>
      </main>

      {/* Installation Instructions Popup */}
      {showInstallHelp && (
        <div className="fixed inset-0 z-50 flex items-end justify-center overflow-y-auto bg-slate-900/60 p-4 backdrop-blur-sm animate-in fade-in duration-200 sm:items-center sm:p-6">
           <div ref={installDialog.ref} {...installDialog.dialogProps} className="w-full max-w-sm rounded-3xl border border-slate-100 bg-white p-6 shadow-xl animate-in slide-in-from-bottom-10 max-h-[calc(100dvh-2rem)] overflow-y-auto sm:rounded-[2rem]">
              <div className="mb-5 flex items-center justify-between gap-3">
                 <h2 id={installDialog.titleId} className="flex min-w-0 items-center gap-2 text-sm font-semibold uppercase tracking-tight text-slate-900">
                   <Download size={16} className="flex-shrink-0 text-primary" aria-hidden="true" /> <span className="truncate">Install Guide</span>
                 </h2>
                 <button type="button" onClick={() => setShowInstallHelp(false)} aria-label="Close install guide" className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500 transition-colors hover:bg-slate-200 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"><X size={16} aria-hidden="true"/></button>
              </div>

              {isIOS ? (
                <div className="space-y-5">
                   <p className="text-xs font-medium leading-relaxed text-slate-500">To install this app on your iPhone or iPad, please follow these steps:</p>
                   <div className="space-y-3">
                      <div className="flex items-center gap-4 rounded-2xl bg-slate-50 p-3">
                         <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-white text-blue-500 shadow-sm"><Share size={18} aria-hidden="true" /></div>
                         <div className="min-w-0 text-xs font-bold text-slate-700">1. Tap the <span className="text-blue-600">Share</span> button in Safari</div>
                      </div>
                      <div className="flex items-center gap-4 rounded-2xl bg-slate-50 p-3">
                         <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-white text-[10px] font-semibold text-slate-900 shadow-sm">+</div>
                         <div className="min-w-0 text-xs font-bold text-slate-700">2. Select <span className="text-slate-900">Add to Home Screen</span></div>
                      </div>
                      <div className="flex items-center gap-4 rounded-2xl bg-slate-50 p-3">
                         <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-white text-[10px] font-semibold text-slate-900 shadow-sm">Add</div>
                         <div className="min-w-0 text-xs font-bold text-slate-700">3. Tap <span className="text-blue-600">Add</span> (top right)</div>
                      </div>
                   </div>
                </div>
              ) : isMobile ? (
                <div className="space-y-5">
                   <p className="text-xs font-medium leading-relaxed text-slate-500">For the best experience, open this page in <span className="font-bold text-slate-900">Google Chrome</span> browser. If you are already using Chrome or another browser, follow these steps:</p>
                   <div className="space-y-3">
                      <div className="flex items-center gap-4 rounded-2xl bg-slate-50 p-3">
                         <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-white text-slate-600 shadow-sm"><MoreVertical size={18} aria-hidden="true" /></div>
                         <div className="min-w-0 text-xs font-bold text-slate-700">1. Tap the <span className="text-slate-900">Menu</span> button (⋮ or ⋯)</div>
                      </div>
                      <div className="flex items-center gap-4 rounded-2xl bg-slate-50 p-3">
                         <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-white text-primary shadow-sm"><Download size={18} aria-hidden="true" /></div>
                         <div className="min-w-0 text-xs font-bold text-slate-700">2. Look for <span className="text-slate-900">Install App</span>, <span className="text-slate-900">Add to Home Screen</span>, or <span className="text-slate-900">Add shortcut</span></div>
                      </div>
                      <div className="flex items-center gap-4 rounded-2xl bg-slate-50 p-3">
                         <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-white text-[10px] font-semibold text-emerald-500 shadow-sm">✓</div>
                         <div className="min-w-0 text-xs font-bold text-slate-700">3. Confirm and the app will be added to your <span className="text-slate-900">Home Screen</span></div>
                      </div>
                   </div>
                </div>
              ) : (
                <div className="space-y-5">
                   <p className="text-xs font-medium leading-relaxed text-slate-500">If the automatic prompt did not appear, you can install manually:</p>
                   <div className="space-y-3">
                      <div className="flex items-center gap-4 rounded-2xl bg-slate-50 p-3">
                         <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-white text-slate-600 shadow-sm"><MoreVertical size={18} aria-hidden="true" /></div>
                         <div className="min-w-0 text-xs font-bold text-slate-700">1. Click the <span className="text-slate-900">Browser Menu</span> (⋮ three dots)</div>
                      </div>
                      <div className="flex items-center gap-4 rounded-2xl bg-slate-50 p-3">
                         <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-white text-primary shadow-sm"><Download size={18} aria-hidden="true" /></div>
                         <div className="min-w-0 text-xs font-bold text-slate-700">2. Select <span className="text-slate-900">Install App</span> or <span className="text-slate-900">Install Grace Wood Industry</span></div>
                      </div>
                   </div>
                </div>
              )}

              <button onClick={() => setShowInstallHelp(false)} className="mt-6 w-full rounded-2xl bg-primary py-4 text-[10px] font-semibold uppercase tracking-widest text-white shadow-lg shadow-primary-light transition-colors hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">Close Instructions</button>
           </div>
        </div>
      )}
    </div>
  );
};

export default Login;
