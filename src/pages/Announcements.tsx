
import React, { useState, useMemo } from 'react';
import { Megaphone, Plus, Loader2, AlertTriangle, Inbox } from 'lucide-react';
import { hrService } from '../services/hrService';
import { Announcement } from '../types';
import { useAnnouncements } from '../hooks/announcements/useAnnouncements';
import { useToast } from '../context/ToastContext';
import { AnnouncementCard } from '../components/announcements/AnnouncementCard';
import { AnnouncementFormModal } from '../components/announcements/AnnouncementFormModal';
import HelpButton from '../components/onboarding/HelpButton';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface Props {
  user: any;
}

const Announcements: React.FC<Props> = ({ user }) => {
  const { showToast } = useToast();
  const { announcements, visibleAnnouncements, isLoading } = useAnnouncements(user);
  const [showModal, setShowModal] = useState(false);
  const [editingAnnouncement, setEditingAnnouncement] = useState<Announcement | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  const deleteDialog = useDialogA11y({
    open: deleteConfirm !== null,
    onClose: () => setDeleteConfirm(null),
  });

  // Server-side authoring (POST/PATCH/DELETE /api/announcements) is ADMIN/HR
  // only. Gate the controls on the real role — the subscription check is
  // always true and used to expose authoring to every role, where the write
  // then failed with a swallowed 403.
  const isAdminHR = user.role === 'ADMIN' || user.role === 'HR';
  const canWrite = isAdminHR;

  // Show all announcements for admin/HR (even expired/targeted), visible for others
  const displayAnnouncements = isAdminHR ? announcements : visibleAnnouncements;

  // Sort: urgent first, then by created date desc
  const sortedAnnouncements = useMemo(() => {
    return [...displayAnnouncements].sort((a, b) => {
      if (a.priority === 'URGENT' && b.priority !== 'URGENT') return -1;
      if (a.priority !== 'URGENT' && b.priority === 'URGENT') return 1;
      return new Date(b.created).getTime() - new Date(a.created).getTime();
    });
  }, [displayAnnouncements]);

  /** Human-readable message for a failed announcement write. */
  const writeErrorMessage = (err: any, action: 'create' | 'update' | 'delete'): string => {
    if (err?.status === 403 || /forbidden|requires role|permission/i.test(String(err?.message || ''))) {
      return "You do not have permission to manage announcements — only ADMIN or HR can do that.";
    }
    return err?.message
      ? `Could not ${action} the announcement: ${err.message}`
      : `Could not ${action} the announcement. Please try again.`;
  };

  const handleCreate = async (data: any) => {
    try {
      await hrService.createAnnouncement({
        ...data,
        authorId: user.id,
        authorName: user.name,
      });
    } catch (err: any) {
      const message = writeErrorMessage(err, 'create');
      showToast(message, 'error');
      throw new Error(message);
    }
  };

  const handleEdit = (announcement: Announcement) => {
    setEditingAnnouncement(announcement);
    setShowModal(true);
  };

  const handleUpdate = async (data: any) => {
    if (!editingAnnouncement) return;
    try {
      await hrService.updateAnnouncement(editingAnnouncement.id, data);
    } catch (err: any) {
      const message = writeErrorMessage(err, 'update');
      showToast(message, 'error');
      throw new Error(message);
    }
  };

  const handleDelete = async (id: string) => {
    setDeleteConfirm(id);
  };

  const confirmDelete = async () => {
    if (!deleteConfirm) return;
    try {
      await hrService.deleteAnnouncement(deleteConfirm);
      setDeleteConfirm(null);
    } catch (e: any) {
      const message = writeErrorMessage(e, 'delete');
      console.error('Delete failed', e);
      showToast(message, 'error');
      setDeleteConfirm(null);
    }
  };

  if (isLoading) {
    return (
      <div className="h-64 flex items-center justify-center text-slate-400">
        <Loader2 className="animate-spin text-indigo-600" size={32} />
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-20">

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2.5 shrink-0 bg-primary-light rounded-2xl">
            <Megaphone size={22} className="text-primary" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap"><h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900">Announcements</h1><HelpButton helpPointId="announcements" size={16} /></div>
            <p className="text-xs text-slate-400 font-medium">{sortedAnnouncements.length} announcement{sortedAnnouncements.length !== 1 ? 's' : ''}</p>
          </div>
        </div>
        {canWrite && (
          <button
            onClick={() => { setEditingAnnouncement(null); setShowModal(true); }}
            className="ml-auto flex shrink-0 items-center gap-2 px-4 sm:px-5 py-2.5 sm:py-3 bg-primary text-white rounded-2xl font-semibold text-xs uppercase tracking-wider shadow-lg shadow-primary-light/50 hover:bg-primary-hover transition-all active:scale-95"
          >
            <Plus size={16} /> New
          </button>
        )}
      </div>

      {/* List */}
      {sortedAnnouncements.length === 0 ? (
        <div className="text-center py-16">
          <Inbox size={48} className="mx-auto text-slate-200 mb-4" />
          <p className="text-slate-400 font-medium">No announcements yet</p>
          <p className="text-xs text-slate-300 mt-1">Create one to get started</p>
        </div>
      ) : (
        <div className="space-y-3">
          {sortedAnnouncements.map(a => (
            <AnnouncementCard
              key={a.id}
              announcement={a}
              currentUserId={user.id}
              currentUserRole={user.role}
              onEdit={canWrite ? handleEdit : undefined}
              onDelete={canWrite ? handleDelete : undefined}
              truncate
            />
          ))}
        </div>
      )}

      {/* Form Modal */}
      <AnnouncementFormModal
        isOpen={showModal}
        onClose={() => { setShowModal(false); setEditingAnnouncement(null); }}
        onSubmit={editingAnnouncement ? handleUpdate : handleCreate}
        editingAnnouncement={editingAnnouncement}
      />

      {/* Delete Confirmation */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in duration-200">
          <div ref={deleteDialog.ref} {...deleteDialog.dialogProps} className="bg-white rounded-3xl shadow-2xl p-5 sm:p-8 max-w-sm w-full max-h-[min(90dvh,calc(100dvh-2rem))] overflow-y-auto text-center animate-in slide-in-from-bottom-4 duration-300">
            <div className="w-14 h-14 bg-rose-50 rounded-full flex items-center justify-center mx-auto mb-4">
              <AlertTriangle size={24} className="text-rose-500" />
            </div>
            <h2 id={deleteDialog.titleId} className="text-lg font-semibold text-slate-900 mb-2">Delete Announcement?</h2>
            <p className="text-sm text-slate-500 mb-6">This action cannot be undone.</p>
            <div className="flex gap-3">
              <button
                onClick={() => setDeleteConfirm(null)}
                className="flex-1 py-3 bg-slate-100 text-slate-600 rounded-xl font-semibold text-sm hover:bg-slate-200 transition-all"
              >
                Cancel
              </button>
              <button
                onClick={confirmDelete}
                className="flex-1 py-3 bg-rose-600 text-white rounded-xl font-semibold text-sm hover:bg-rose-700 transition-all"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}    </div>
  );
};

export default Announcements;
