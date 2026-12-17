import React from 'react';
import { Lock, CheckCircle2, ArrowRight } from 'lucide-react';
import { PASSWORD_RESET_ADMIN_MESSAGE } from '../services/auth.service';

interface ResetPasswordProps {
  onFinished: () => void;
}

/**
 * There is no emailed recovery link on the plain REST backend — an
 * administrator sets a new password for an account from the Team Directory.
 * This informational screen is kept (reachable via /?reset=1) so recovery
 * links land somewhere useful and explain how to get the password reset.
 */
export const ResetPassword: React.FC<ResetPasswordProps> = ({ onFinished }) => {
  return (
    <main className="relative flex min-h-[100dvh] w-full flex-col overflow-x-clip bg-[#f8fafc] px-4 pb-8 pt-[max(2rem,calc(env(safe-area-inset-top)+2rem))] sm:px-6 sm:pb-10 sm:pt-[max(2.5rem,calc(env(safe-area-inset-top)+2.5rem))]">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="absolute -right-[10%] -top-[10%] h-[40%] w-[40%] rounded-full bg-primary-light opacity-70 blur-[100px]"></div>
        <div className="absolute -bottom-[10%] -left-[10%] h-[40%] w-[40%] rounded-full bg-teal-500/5 blur-[100px]"></div>
      </div>

      <div className="m-auto w-full max-w-[26rem] animate-in fade-in zoom-in duration-500 sm:max-w-[30rem] 2xl:max-w-[34rem]">
        <div className="overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-[0_18px_50px_-30px_rgba(15,23,42,0.35)] 2xl:rounded-[2rem]">
          <div className="space-y-8 p-6 sm:p-8 2xl:p-12">

            <div className="flex flex-col items-center gap-3 text-center">
              <div className="rounded-2xl bg-primary-light p-4">
                <Lock size={28} className="text-primary" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">Password Resets</h1>
                <p className="mt-1 text-xs text-slate-500">Handled by your administrator.</p>
              </div>
            </div>

            <div className="flex flex-col items-center gap-6 py-2 text-center">
              <div className="rounded-full bg-emerald-50 p-4">
                <CheckCircle2 size={40} className="text-emerald-500" aria-hidden="true" />
              </div>
              <div role="status" aria-live="polite" className="min-w-0">
                <p className="text-sm font-semibold leading-relaxed text-slate-800">{PASSWORD_RESET_ADMIN_MESSAGE}</p>
                <p className="mt-2 text-xs leading-relaxed text-slate-500">
                  Ask HR to set a new password for your account from the Team Directory, then sign in with it here.
                </p>
              </div>
              <button
                type="button"
                onClick={onFinished}
                className="flex min-h-[52px] w-full items-center justify-center gap-3 rounded-xl bg-primary px-4 py-4 text-xs font-semibold uppercase tracking-[0.2em] text-white shadow-sm transition-all hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 active:scale-[0.97] 2xl:text-sm"
              >
                Back to Login <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <p className="mt-6 text-center text-[8px] font-semibold uppercase tracking-[0.4em] text-slate-400">v3.0 Multi-Tenant</p>
      </div>
    </main>
  );
};

export default ResetPassword;
