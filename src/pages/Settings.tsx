
import React, { useRef, useState, useEffect } from 'react';
import {
  User, ArrowLeft, Save, RefreshCw, Mail, UserCheck, Hash, Lock, Key, Eye, EyeOff,
  Clock, Users, Phone, Camera
} from 'lucide-react';
import { hrService } from '../services/hrService';
import { api, getFileUrl } from '../services/api';
import { User as UserType, Employee, Shift } from '../types';
import { avatarSrc } from '../utils/avatar';
import { ThemeSelector } from '../components/settings/ThemeSelector';
import { AdminVerificationPanel } from '../components/admin/AdminVerificationPanel';
import HelpButton from '../components/onboarding/HelpButton';
import { ReEnableSetupGuide } from '../components/onboarding/SetupChecklist';
import { useToast } from '../context/ToastContext';
import { AppUpdatesCard } from '../components/updates/AppUpdatesCard';

interface SettingsProps {
  user: UserType;
  onBack?: () => void;
}

const ProfileSkeleton = () => (
  <div className="w-full animate-pulse">
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5 sm:p-8 xl:p-10 space-y-8">
      <div className="flex items-center gap-4 border-b border-slate-50 pb-8">
        <div className="w-16 h-16 sm:w-20 sm:h-20 bg-slate-100 rounded-full"></div>
        <div className="space-y-2 flex-1">
          <div className="h-6 bg-slate-100 rounded-lg w-1/3"></div>
          <div className="h-4 bg-slate-50 rounded-lg w-1/4"></div>
        </div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="space-y-2">
            <div className="h-3 bg-slate-50 rounded w-1/4 ml-1"></div>
            <div className="h-14 bg-slate-50 border border-slate-100 rounded-2xl w-full"></div>
          </div>
        ))}
      </div>
      <div className="flex justify-end pt-4">
        <div className="h-14 bg-slate-100 rounded-xl w-40"></div>
      </div>
    </div>
  </div>
);

const Settings: React.FC<SettingsProps> = ({ user, onBack }) => {
  const { showToast } = useToast();
  const [profile, setProfile] = useState<Partial<Employee> | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isAvatarDirty, setIsAvatarDirty] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  // Password Change State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const isAdmin = user.role === 'ADMIN';
  const isPrivileged = user.role === 'ADMIN' || user.role === 'HR';
  const [myShift, setMyShift] = useState<Shift | null>(null);
  const [myTeamName, setMyTeamName] = useState<string>('No Team');
  const [myManagerName, setMyManagerName] = useState<string>('No Direct Manager');

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        // Read the auth profile instead of GET /api/employees (403 for
        // EMPLOYEE accounts). /api/auth/me returns the joined team/manager
        // names plus the personal contact fields for every role.
        const [meRes, shifts] = await Promise.all([
          api.get<{ user: any }>('/api/auth/me').catch(() => null),
          hrService.getShifts(),
        ]);
        if (cancelled) return;
        const me = meRes?.user ?? null;

        const base: Partial<Employee> = {
          id: user.id,
          name: me?.name ?? user.name,
          email: me?.email ?? user.email,
          role: (me?.role ?? user.role) as any,
          department: me?.department ?? user.department,
          designation: me?.designation ?? user.designation,
          employeeId: me?.employeeId ?? user.employeeId,
          avatar: me?.avatar ?? user.avatar,
          mobile: me?.mobile ?? '',
          emergencyContact: me?.emergencyContact ?? '',
          location: me?.location ?? '',
          joiningDate: me?.joiningDate ?? '',
          status: (me?.status ?? 'ACTIVE') as any,
          employmentType: (me?.employmentType ?? 'PERMANENT') as any,
          workType: (me?.workType ?? 'OFFICE') as any,
          lineManagerId: me?.lineManagerId ?? user.lineManagerId,
          teamId: me?.teamId ?? user.teamId,
          shiftId: me?.shiftId ?? user.shiftId,
        };
        setProfile(base);
        setIsAvatarDirty(false);

        // Team / manager names come joined on the auth profile — no directory
        // read is needed (and employees may not read it at all).
        setMyTeamName(me?.teamName || user.teamName || 'No Team');
        setMyManagerName(me?.lineManagerName || user.lineManagerName || 'No Direct Manager');

        // Shift: the server may provide a resolved name; otherwise resolve the
        // assigned shift, falling back to the org default (same rule the
        // server uses for attendance).
        const shiftId = me?.shiftId ?? user.shiftId;
        const resolved = (shiftId ? shifts.find(s => s.id === shiftId) : undefined)
          ?? shifts.find(s => s.isDefault)
          ?? null;
        setMyShift(resolved);
      } catch (err: any) {
        if (err?.status !== 403) console.error("Settings load failed:", err);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [user.id, user.name, user.email, user.role, user.department, user.designation, user.employeeId]);

  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('Please choose an image file (PNG, JPG or WebP).', 'warning');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      showToast('Image is too large — choose a file under 8 MB.', 'warning');
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => {
      setProfile(prev => (prev ? { ...prev, avatar: reader.result as string } : prev));
      setIsAvatarDirty(true);
    };
    reader.readAsDataURL(file);
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      if (profile) {
        const updatePayload: any = {
           name: profile.name,
           mobile: (profile.mobile || '').trim(),
        };
        // Email is writable through the admin/HR employee PATCH only; plain
        // employees cannot change their login email via the self-service route.
        if (isPrivileged) updatePayload.email = profile.email;
        // A data-URL avatar is uploaded by employeeService (change/upload).
        if (isAvatarDirty && profile.avatar) updatePayload.avatar = profile.avatar;

        if (updatePayload.mobile && !/^[+\d][\d\s().-]{5,19}$/.test(updatePayload.mobile)) {
          showToast('Enter a valid mobile number (digits, spaces, +, -, parentheses).', 'warning');
          setIsSaving(false);
          return;
        }

        if (newPassword) {
          if (!currentPassword) {
            showToast("Please enter your current password to change your password.", 'warning');
            setIsSaving(false);
            return;
          }
          if (newPassword.length < 8) {
            showToast("Password must be at least 8 characters long.", 'warning');
            setIsSaving(false);
            return;
          }
          if (newPassword !== confirmPassword) {
            showToast("Passwords do not match.", 'warning');
            setIsSaving(false);
            return;
          }
          updatePayload.password = newPassword;
          updatePayload.oldPassword = currentPassword;
        }

        await hrService.updateProfile(user.id, updatePayload);
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setIsAvatarDirty(false);
        showToast('Profile updated successfully.', 'success');
        window.location.reload();
      }
    } catch (e: any) {
      showToast(`Operation failed: ${e.message}`, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const avatarPreview = profile?.avatar
    ? (profile.avatar.startsWith('data:') ? profile.avatar : getFileUrl(profile.avatar) || undefined)
    : undefined;

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-4">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2 sm:gap-4">
          {onBack && <button onClick={onBack} aria-label="Back" title="Back" className="mt-0.5 flex h-10 w-10 flex-shrink-0 items-center justify-center hover:bg-slate-100 rounded-xl transition-all"><ArrowLeft size={20} /></button>}
          <div className="min-w-0">
            <div className="flex items-start gap-2">
              <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight break-words">System &amp; Profile</h1>
              <HelpButton helpPointId="settings.profile" />
            </div>
            <p className="text-sm sm:text-base text-slate-500 font-medium">Manage preferences, appearance, and personal data</p>
          </div>
        </div>
      </header>

      {/* Large screens: the form gets a wide column and the update/admin
          modules move to a side rail instead of leaving half the TV empty. */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12 xl:items-start xl:gap-8">
        <div className="space-y-6 xl:col-span-7 2xl:col-span-8">
          <ThemeSelector />

          {!profile ? (
            <ProfileSkeleton />
          ) : (
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5 sm:p-8 xl:p-10 space-y-6 sm:space-y-8 animate-in slide-in-from-left-4">
            <div className="flex items-center gap-4 border-b border-slate-50 pb-6 sm:pb-8">
              <div className="relative group flex-shrink-0">
                <div className="w-16 h-16 sm:w-20 sm:h-20 bg-primary-light rounded-full flex items-center justify-center text-primary font-semibold text-2xl uppercase relative overflow-hidden ring-1 ring-slate-900/5">
                  <img
                    src={avatarSrc(avatarPreview, profile.name)}
                    alt={`${profile.name || 'Your'} profile photo`}
                    className="w-full h-full object-cover"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => avatarInputRef.current?.click()}
                  aria-label="Change profile photo"
                  title="Change profile photo"
                  className="absolute -bottom-1 -right-1 flex h-10 w-10 items-center justify-center bg-primary text-white rounded-full shadow-lg ring-2 ring-white hover:bg-primary-hover transition-all"
                >
                  <Camera size={13} />
                </button>
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  hidden
                  aria-label="Profile photo file"
                  onChange={handleAvatarChange}
                />
              </div>
              <div className="min-w-0 flex-1">
                 <h3 className="text-lg sm:text-xl font-semibold leading-tight text-slate-900 break-words">{profile.name}</h3>
                 <p className="mt-1 text-[10px] sm:text-xs font-bold text-slate-400 uppercase tracking-widest break-words">
                   {[profile.designation, profile.department].filter(Boolean).join(' • ')}
                 </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
              {/* Read-only identity values are text, not inputs, so a long
                  employee ID / manager name wraps instead of being cut off. */}
              <dl className="space-y-1.5">
                <dt className="px-1 text-[10px] font-semibold text-slate-400 uppercase tracking-widest">Official Employee ID</dt>
                <dd className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-100 px-4 py-3.5">
                  <Hash className="mt-0.5 flex-shrink-0 text-slate-300" aria-hidden="true" size={16} />
                  <span className="min-w-0 break-words text-sm font-semibold text-slate-500">{profile.employeeId || 'Not Assigned'}</span>
                </dd>
              </dl>
              <dl className="space-y-1.5">
                <dt className="px-1 text-[10px] font-semibold text-slate-400 uppercase tracking-widest">Reporting To</dt>
                <dd className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-100 px-4 py-3.5">
                  <UserCheck className="mt-0.5 flex-shrink-0 text-slate-300" aria-hidden="true" size={16} />
                  <span className="min-w-0 break-words text-sm font-semibold text-slate-500">{myManagerName}</span>
                </dd>
              </dl>
              <dl className="space-y-1.5">
                <dt className="px-1 text-[10px] font-semibold text-slate-400 uppercase tracking-widest">Team</dt>
                <dd className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-100 px-4 py-3.5">
                  <Users className="mt-0.5 flex-shrink-0 text-slate-300" aria-hidden="true" size={16} />
                  <span className="min-w-0 break-words text-sm font-semibold text-slate-500">{myTeamName}</span>
                </dd>
              </dl>
              <dl className="space-y-1.5">
                <dt className="px-1 text-[10px] font-semibold text-slate-400 uppercase tracking-widest">Assigned Shift</dt>
                <dd className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-100 px-4 py-3.5">
                  <Clock className="mt-0.5 flex-shrink-0 text-slate-300" aria-hidden="true" size={16} />
                  <span className="min-w-0 break-words text-sm font-semibold text-slate-500">{user.shiftName || (myShift ? `${myShift.name} (${myShift.startTime.slice(0, 5)} - ${myShift.endTime.slice(0, 5)})` : 'No Shift Assigned')}</span>
                </dd>
              </dl>
              <div className="space-y-1.5">
                <label htmlFor="settings-name" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Full Name</label>
                <div className="relative">
                  <User className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={16} />
                  <input id="settings-name" type="text" aria-label="Full name" className="w-full pl-12 pr-4 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light" value={profile.name || ''} onChange={e => setProfile({...profile, name: e.target.value})} />
                </div>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="settings-mobile" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Mobile Number</label>
                <div className="relative">
                  <Phone className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={16} />
                  <input
                    id="settings-mobile"
                    type="tel"
                    inputMode="tel"
                    placeholder="+91 98765 43210"
                    aria-label="Mobile number"
                    className="w-full pl-12 pr-3 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-[13px] sm:text-sm outline-none focus:ring-4 focus:ring-primary-light"
                    value={profile.mobile || ''}
                    onChange={e => setProfile({...profile, mobile: e.target.value})}
                  />
                </div>
              </div>
              {/* A work email is long by nature; give it the whole row so it
                  is never visually cut inside an editable input. */}
              {isPrivileged ? (
                <div className="space-y-1.5 md:col-span-2">
                  <label htmlFor="settings-email" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Work Email</label>
                  <div className="relative">
                    <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={16} />
                    <input
                      id="settings-email"
                      type="email"
                      aria-label="Work email"
                      title={profile.email || user.email || ''}
                      className="w-full pl-12 pr-4 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-[13px] sm:text-sm outline-none focus:ring-4 focus:ring-primary-light"
                      value={profile.email || user.email || ''}
                      onChange={e => setProfile({...profile, email: e.target.value})}
                    />
                  </div>
                </div>
              ) : (
                <dl className="space-y-1.5 md:col-span-2">
                  <dt className="px-1 text-[10px] font-semibold text-slate-400 uppercase tracking-widest">Work Email</dt>
                  <dd className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-100 px-4 py-3.5" title="Contact HR to change your work email">
                    <Mail className="mt-0.5 flex-shrink-0 text-slate-300" aria-hidden="true" size={16} />
                    <span className="min-w-0 break-words text-sm font-semibold text-slate-500">{profile.email || user.email || ''}</span>
                  </dd>
                </dl>
              )}
            </div>

            {/* Password Section */}
            <div className="pt-6 border-t border-slate-50">
               <h4 className="text-sm font-semibold text-slate-900 uppercase tracking-tight flex items-center gap-2 mb-4">
                  <Lock size={16} className="text-primary"/> Security Settings
               </h4>
               <div className="space-y-1.5 mb-6">
                    <label htmlFor="settings-current-password" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Current Password</label>
                    <div className="relative">
                      <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={16} />
                      <input
                        id="settings-current-password"
                        aria-label="Current password"
                        type={showPassword ? "text" : "password"}
                        placeholder="Enter current password"
                        className="w-full pl-12 pr-4 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light"
                        value={currentPassword}
                        onChange={e => setCurrentPassword(e.target.value)}
                      />
                    </div>
               </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
                  <div className="space-y-1.5">
                    <label htmlFor="settings-new-password" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">New Password</label>
                    <div className="relative">
                      <Key className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={16} />
                      <input
                        id="settings-new-password"
                        aria-label="New password"
                        type={showPassword ? "text" : "password"}
                        placeholder="Leave blank to keep current"
                        className="w-full pl-12 pr-14 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light"
                        value={newPassword}
                        onChange={e => setNewPassword(e.target.value)}
                      />
                      <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide passwords' : 'Show passwords'} title={showPassword ? 'Hide passwords' : 'Show passwords'} className="absolute right-2 top-1/2 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100">
                        {showPassword ? <EyeOff size={16}/> : <Eye size={16}/>}
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="settings-confirm-password" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Confirm New Password</label>
                    <div className="relative">
                      <Key className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={16} />
                      <input
                        id="settings-confirm-password"
                        aria-label="Confirm new password"
                        type={showPassword ? "text" : "password"}
                        placeholder="Confirm changes"
                        className="w-full pl-12 pr-4 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light"
                        value={confirmPassword}
                        onChange={e => setConfirmPassword(e.target.value)}
                      />
                    </div>
                  </div>
               </div>
            </div>

            <div className="flex justify-end pt-4">
              <button onClick={handleSave} disabled={isSaving} className="w-full sm:w-auto justify-center px-8 sm:px-12 py-4 sm:py-5 bg-primary text-white rounded-xl font-semibold uppercase text-xs tracking-widest shadow-xl transition-all flex items-center gap-3 hover:bg-primary-hover">
                {isSaving ? <RefreshCw className="animate-spin" size={18} /> : <Save size={18} />}
                Update My Info
              </button>
            </div>
          </div>
          )}
        </div>

        <div className="space-y-6 xl:col-span-5 2xl:col-span-4">
          {/* App updates (web + installed Android app) */}
          <AppUpdatesCard />

          {/* Re-enable Setup Guide (only shown if dismissed) */}
          <ReEnableSetupGuide userRole={user.role} />
        </div>
      </div>

      {/* Admin Verification Panel */}
      {isAdmin && (
        <div className="animate-in slide-in-from-bottom-8">
          <h3 className="text-xl font-bold text-slate-900 tracking-tight mb-6 flex items-center gap-2">
            <UserCheck size={24} className="text-emerald-500" /> Admin Tools
          </h3>
          <AdminVerificationPanel />
        </div>
      )}
    </div>
  );
};

export default Settings;
