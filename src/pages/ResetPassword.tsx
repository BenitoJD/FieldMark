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
    <main className="min-h-screen w-full flex flex-col items-center justify-center p-6 bg-[#f8fafc] relative overflow-hidden">
      <div className="absolute top-[-10%] right-[-10%] w-[40%] h-[40%] bg-primary-light blur-[100px] rounded-full -z-10"></div>
      <div className="absolute bottom-[-10%] left-[-10%] w-[40%] h-[40%] bg-teal-500/5 blur-[100px] rounded-full -z-10"></div>

      <div className="w-full max-w-[400px] animate-in fade-in zoom-in duration-500">
        <div className="bg-white md:shadow-[0_8px_30px_rgb(0,0,0,0.04)] md:border border-slate-100 rounded-xl overflow-hidden">
          <div className="p-8 md:p-12 space-y-8">

            <div className="flex flex-col items-center gap-3 text-center">
              <div className="p-4 bg-primary-light rounded-2xl">
                <Lock size={28} className="text-primary" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-xl font-semibold text-slate-900 tracking-tight">Password Resets</h1>
                <p className="text-xs text-slate-400 mt-1">Handled by your administrator.</p>
              </div>
            </div>

            <div className="flex flex-col items-center gap-6 text-center py-4">
              <div className="p-4 bg-emerald-50 rounded-full">
                <CheckCircle2 size={40} className="text-emerald-500" aria-hidden="true" />
              </div>
              <div role="status" aria-live="polite">
                <p className="text-sm font-semibold text-slate-800">{PASSWORD_RESET_ADMIN_MESSAGE}</p>
                <p className="text-xs text-slate-400 mt-1">
                  Ask HR to set a new password for your account from the Team Directory, then sign in with it here.
                </p>
              </div>
              <button
                type="button"
                onClick={onFinished}
                className="w-full py-4 bg-primary text-white rounded-xl font-semibold text-xs uppercase tracking-[0.2em] shadow-sm hover:bg-primary-hover active:scale-[0.97] transition-all flex items-center justify-center gap-3"
              >
                Back to Login <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <p className="text-center mt-6 text-[8px] font-semibold text-slate-300 uppercase tracking-[0.4em]">v3.0 Multi-Tenant</p>
      </div>
    </main>
  );
};

export default ResetPassword;
