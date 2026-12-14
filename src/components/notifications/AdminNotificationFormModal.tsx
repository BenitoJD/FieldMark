/**
 * Admin send-notification dialog.
 *
 * Composes one bulk request (ALL / BY_ROLE / SPECIFIC recipients) with a live
 * recipient count, 4 priorities, all notification types and an optional
 * internal deep link from the server's action_url allowlist. The server owns
 * delivery + real-time fan-out; this dialog only reports the delivered count.
 */

import React, { useMemo, useState } from 'react';
import { X, Send, RefreshCw, AlertCircle, Bell, Search, Users } from 'lucide-react';
import { notificationService } from '../../services/notification.service';
import { NotificationType, NotificationPriority } from '../../types';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import { NOTIFICATION_TYPES } from '../../utils/notificationPreferences';
import { ACTION_URL_OPTIONS, PRIORITY_OPTIONS, TYPE_LABELS } from './notificationMeta';

interface Employee {
  id: string;
  name: string;
  department: string;
  role?: string;
}

interface Props {
  employees: Employee[];
  onClose: () => void;
  onSent: (delivered: number) => void;
}

type RecipientMode = 'ALL' | 'BY_ROLE' | 'SPECIFIC';

const ROLES = ['EMPLOYEE', 'MANAGER', 'TEAM_LEAD', 'HR', 'ADMIN', 'MANAGEMENT'];

const AdminNotificationFormModal: React.FC<Props> = ({ employees, onClose, onSent }) => {
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [recipientMode, setRecipientMode] = useState<RecipientMode>('ALL');
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [type, setType] = useState<NotificationType>('SYSTEM');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [priority, setPriority] = useState<NotificationPriority>('NORMAL');
  const [actionUrl, setActionUrl] = useState('');

  const dialog = useDialogA11y({ open: true, onClose });

  const filteredUsers = useMemo(() => {
    const query = userSearch.trim().toLowerCase();
    if (!query) return employees;
    return employees.filter(employee =>
      employee.name.toLowerCase().includes(query)
      || employee.department.toLowerCase().includes(query)
      || (employee.role || '').toLowerCase().includes(query.toLowerCase()),
    );
  }, [employees, userSearch]);

  const targetUserIds = useMemo((): string[] => {
    if (recipientMode === 'ALL') return employees.map(employee => employee.id);
    if (recipientMode === 'BY_ROLE') {
      return employees
        .filter(employee => selectedRoles.includes(employee.role || 'EMPLOYEE'))
        .map(employee => employee.id);
    }
    return selectedUserIds;
  }, [employees, recipientMode, selectedRoles, selectedUserIds]);

  const toggleRole = (role: string) => {
    setSelectedRoles(prev => prev.includes(role) ? prev.filter(item => item !== role) : [...prev, role]);
  };

  const toggleUser = (id: string) => {
    setSelectedUserIds(prev => prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!title.trim()) {
      setError('Title is required.');
      return;
    }
    if (title.trim().length > 200) {
      setError('Title must be 200 characters or fewer.');
      return;
    }
    if (message.length > 4000) {
      setError('Message must be 4000 characters or fewer.');
      return;
    }
    if (targetUserIds.length === 0) {
      setError('No recipients selected.');
      return;
    }
    if (targetUserIds.length > 500) {
      setError('Server rejects more than 500 recipients per request.');
      return;
    }

    setIsProcessing(true);
    try {
      const result = await notificationService.sendBulkNotification({
        userIds: targetUserIds,
        type,
        title: title.trim(),
        message: message.trim() || undefined,
        priority,
        actionUrl: actionUrl || null,
      });
      onSent(result.delivered || targetUserIds.length);
    } catch (err: any) {
      setError(err?.message || 'Failed to send notifications.');
    } finally {
      setIsProcessing(false);
    }
  };

  const recipientCount = targetUserIds.length;

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center p-3 sm:p-4">
      <div
        ref={dialog.ref}
        {...dialog.dialogProps}
        className="bg-white rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden max-h-[min(92dvh,calc(100dvh-1.5rem))] flex flex-col"
      >
        <div className="px-4 sm:px-8 py-4 sm:py-5 bg-primary text-white flex items-center justify-between gap-3 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <Bell size={20} aria-hidden="true" />
            <h2 id={dialog.titleId} className="text-base sm:text-lg font-semibold uppercase tracking-tight truncate">
              Send Notification
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="hover:bg-white/10 p-2 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
            aria-label="Close send notification"
            title="Close"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-8 space-y-4 sm:space-y-5">
          {error && (
            <div role="alert" className="p-3.5 bg-rose-50 text-rose-700 text-xs font-bold rounded-2xl flex gap-2 items-start">
              <AlertCircle size={16} className="flex-shrink-0 mt-0.5" aria-hidden="true" />
              {error}
            </div>
          )}

          {/* Recipient mode */}
          <fieldset>
            <legend className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1 mb-1.5">
              Recipients
            </legend>
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="Recipient mode">
              {([
                ['ALL', 'All Users'],
                ['BY_ROLE', 'By Role'],
                ['SPECIFIC', 'Specific Users'],
              ] as [RecipientMode, string][]).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setRecipientMode(value)}
                  aria-pressed={recipientMode === value}
                  className={
                    'flex min-h-11 items-center justify-center text-center leading-tight py-2.5 px-1.5 sm:px-2 rounded-xl text-[11px] sm:text-xs font-semibold border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ' +
                    (recipientMode === value
                      ? 'bg-primary text-white border-primary'
                      : 'bg-slate-50 text-slate-600 border-slate-100 hover:border-slate-200')
                  }
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>

          {recipientMode === 'BY_ROLE' && (
            <fieldset>
              <legend className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1 mb-1.5">
                Select roles
              </legend>
              <div className="flex flex-wrap gap-2 p-3 bg-slate-50 border border-slate-200 rounded-xl">
                {ROLES.map(role => (
                  <button
                    key={role}
                    type="button"
                    onClick={() => toggleRole(role)}
                    aria-pressed={selectedRoles.includes(role)}
                    className={
                      'px-3 py-1.5 rounded-lg text-[10px] font-semibold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ' +
                      (selectedRoles.includes(role)
                        ? 'bg-primary text-white'
                        : 'bg-white text-slate-500 border border-slate-200 hover:border-slate-300')
                    }
                  >
                    {role.replace(/_/g, ' ')}
                  </button>
                ))}
              </div>
            </fieldset>
          )}

          {recipientMode === 'SPECIFIC' && (
            <fieldset>
              <legend className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1 mb-1.5">
                Select users ({selectedUserIds.length})
              </legend>
              <div className="relative mb-2">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                <input
                  type="search"
                  value={userSearch}
                  onChange={event => setUserSearch(event.target.value)}
                  placeholder="Search people…"
                  aria-label="Search recipients"
                  className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-200 rounded-xl bg-slate-50 focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
              <div className="h-44 overflow-y-auto border border-slate-200 rounded-xl p-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5 bg-slate-50/50">
                {filteredUsers.length === 0 && (
                  <p className="col-span-2 text-center text-xs text-slate-400 py-6">No matching people.</p>
                )}
                {filteredUsers.map(employee => {
                  const checked = selectedUserIds.includes(employee.id);
                  return (
                    <label
                      key={employee.id}
                      title={employee.name + (employee.department ? ' · ' + employee.department : '')}
                      className={
                        'flex items-center gap-2 p-2 rounded-lg text-xs border cursor-pointer transition-colors ' +
                        (checked ? 'bg-primary-light/40 border-primary/30 text-primary' : 'bg-white border-slate-100 text-slate-600 hover:bg-slate-50')
                      }
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleUser(employee.id)}
                        className="w-3.5 h-3.5 accent-primary shrink-0"
                      />
                      <span className="min-w-0">
                        <span className="block font-semibold truncate">{employee.name}</span>
                        <span className="block text-[10px] text-slate-400 truncate">
                          {employee.department}{employee.role ? ' · ' + employee.role : ''}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}

          <div className="flex items-center gap-2 p-3 rounded-xl bg-primary/5 border border-primary/10">
            <Users size={15} className="text-primary shrink-0" aria-hidden="true" />
            <p className="text-xs font-semibold text-slate-600">
              {recipientCount} recipient{recipientCount === 1 ? '' : 's'} selected
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label htmlFor="notif-type" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">
                Type
              </label>
              <select
                id="notif-type"
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl font-semibold text-sm outline-none focus:ring-2 focus:ring-primary/20"
                value={type}
                onChange={event => setType(event.target.value as NotificationType)}
              >
                {NOTIFICATION_TYPES.map(option => (
                  <option key={option} value={option}>{TYPE_LABELS[option]}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="notif-action" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">
                Action link
              </label>
              <select
                id="notif-action"
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl font-semibold text-sm outline-none focus:ring-2 focus:ring-primary/20"
                value={actionUrl}
                onChange={event => setActionUrl(event.target.value)}
              >
                {ACTION_URL_OPTIONS.map(option => (
                  <option key={option.value || 'none'} value={option.value}>{option.label}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="notif-title" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">
              Title
            </label>
            <input
              id="notif-title"
              required
              maxLength={200}
              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl font-semibold text-sm outline-none focus:ring-2 focus:ring-primary/20"
              placeholder="Notification title…"
              value={title}
              onChange={event => setTitle(event.target.value)}
            />
            <p className="text-[10px] text-slate-400 px-1 text-right">{title.length}/200</p>
          </div>

          <div className="space-y-1">
            <label htmlFor="notif-message" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">
              Message <span className="normal-case tracking-normal font-medium text-slate-300">(optional)</span>
            </label>
            <textarea
              id="notif-message"
              maxLength={4000}
              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl font-medium text-sm min-h-[88px] outline-none focus:ring-2 focus:ring-primary/20"
              placeholder="Optional message body…"
              value={message}
              onChange={event => setMessage(event.target.value)}
            />
          </div>

          <fieldset>
            <legend className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1 mb-1.5">
              Priority
            </legend>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {PRIORITY_OPTIONS.map(option => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setPriority(option.value)}
                  aria-pressed={priority === option.value}
                  title={option.description}
                  className={
                    'py-2.5 px-2 rounded-xl text-[11px] font-semibold border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ' +
                    (priority === option.value
                      ? option.value === 'URGENT'
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-primary text-white border-primary'
                      : 'bg-slate-50 text-slate-600 border-slate-100 hover:border-slate-200')
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          </fieldset>

          </div>

          <div className="shrink-0 border-t border-slate-100 bg-white p-4 sm:px-8 sm:py-5">
          <button
            type="submit"
            disabled={isProcessing}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary py-4 text-[11px] font-semibold uppercase tracking-widest text-white shadow-lg transition-all hover:bg-primary-hover disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            {isProcessing
              ? <RefreshCw className="animate-spin" size={16} aria-hidden="true" />
              : <Send size={16} aria-hidden="true" />}
            {isProcessing ? 'Sending…' : 'Send to ' + recipientCount + ' recipient' + (recipientCount === 1 ? '' : 's')}
          </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default AdminNotificationFormModal;
