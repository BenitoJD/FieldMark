import React, { useState, useEffect } from 'react';
import { verificationService } from '../../services/verification.service';
import { employeeService } from '../../services/employee.service';
import { appConfirm } from '../../utils/appConfirm';
import { useMediaQuery } from '../../hooks/useMediaQuery';

interface UnverifiedUser {
  id: string;
  email: string;
  name: string;
  role: string;
  created: string;
  updated: string;
}

export const AdminVerificationPanel: React.FC = () => {
  const [users, setUsers] = useState<UnverifiedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [featureAvailable, setFeatureAvailable] = useState(true);
  // Render exactly one presentation: a phone card list OR the desktop table.
  // Mounting both duplicated every Verify/Reject button and its aria-label in
  // the DOM (and fired two sets of handlers for list rows that are unbounded).
  // The five-column table only gets enough width in the xl layout (the panel
  // sits beside the profile form at 1280+). Below that, use the card list so
  // names/dates are not squeezed into six-line columns.
  const isWideUp = useMediaQuery('(min-width: 1280px)', true);

  useEffect(() => {
    loadUnverifiedUsers();
    let interval = setInterval(loadUnverifiedUsers, 30000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        loadUnverifiedUsers();
        interval = setInterval(loadUnverifiedUsers, 30000);
      } else {
        clearInterval(interval);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const loadUnverifiedUsers = async () => {
    setLoading(true);
    const result = await verificationService.getUnverifiedUsers();

    if (result.success) {
      setUsers(result.users);
      setMessage('');
      setFeatureAvailable(true);
    } else {
      // If unauthorized/forbidden, the feature is not available (hooks not deployed)
      if (result.error?.includes('Unauthorized') || result.error?.includes('Forbidden') || result.error?.includes('404')) {
        setFeatureAvailable(false);
        setMessage('');
      } else {
        setMessage(`Error: ${result.error}`);
      }
      setUsers([]);
    }

    setLoading(false);
  };

  const handleVerifyUser = async (userId: string, email: string) => {
    setVerifyingId(userId);
    setMessage('Verifying user...');

    const result = await verificationService.manuallyVerifyUser(userId);
    
    if (result.success) {
      setMessage(`✅ ${email} verified successfully`);
      // Refresh list
      await loadUnverifiedUsers();
    } else {
      setMessage(`❌ Error: ${result.message}`);
    }
    
    setVerifyingId(null);
  };

  /**
   * Reject a pending account: unverified users cannot sign in, and the admin
   * API has no "reject" verb — the existing DELETE /api/employees/:id cascade
   * is the correct way to remove the never-activated account entirely.
   */
  const handleRejectUser = async (user: UnverifiedUser) => {
    const confirmed = await appConfirm({
      title: 'Reject Pending Account',
      message: `Reject and permanently remove the unverified account for ${user.email}? ` +
        'The user will not be able to sign in and the profile cannot be recovered. ' +
        'This cannot be undone.',
      confirmText: 'Reject & Remove',
      danger: true,
    });
    if (!confirmed) return;

    setRejectingId(user.id);
    setMessage('Removing unverified account...');
    try {
      await employeeService.deleteEmployee(user.id);
      await loadUnverifiedUsers();
      setMessage(`✅ ${user.email} rejected and removed`);
    } catch (err: any) {
      setMessage(`❌ Error: ${err?.message || 'Failed to remove account'}`);
    } finally {
      setRejectingId(null);
    }
  };

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const renderActions = (user: UnverifiedUser) => (
    <div style={styles.actionRow}>
      <button
        onClick={() => handleVerifyUser(user.id, user.email)}
        disabled={verifyingId === user.id || rejectingId === user.id}
        aria-label={`Verify account for ${user.email}`}
        title="Verify account"
        style={{
          ...styles.button,
          ...styles.buttonSmall,
          ...styles.buttonSuccess,
          opacity: verifyingId === user.id ? 0.6 : 1
        }}
      >
        {verifyingId === user.id ? '⏳' : '✓'} Verify
      </button>
      <button
        onClick={() => handleRejectUser(user)}
        disabled={verifyingId === user.id || rejectingId === user.id}
        aria-label={`Reject and remove unverified account for ${user.email}`}
        title="Reject & remove account"
        style={{
          ...styles.button,
          ...styles.buttonSmall,
          ...styles.buttonDanger,
          opacity: rejectingId === user.id ? 0.6 : 1
        }}
      >
        {rejectingId === user.id ? '⏳' : '✕'} Reject
      </button>
    </div>
  );

  // Don't render if feature is not available
  if (!featureAvailable && !loading) {
    return null;
  }

  return (
    <div className="admin-verify-panel rounded-lg bg-white p-5 shadow-sm dark:bg-slate-900">
      <div className="mb-5">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">👤 Pending User Verification</h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Manually verify users who haven't clicked their email link</p>
      </div>

      {/* Theme-aware status banner: the old inline #d4edda/#155724 pair stayed
          light green in dark mode, which looked like a broken surface. */}
      {message && (
        <div
          role="status"
          className={`mb-4 rounded border p-3 text-sm font-semibold ${
            message.includes('✅')
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200'
          }`}
        >
          {message}
        </div>
      )}

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <button
          onClick={loadUnverifiedUsers}
          disabled={loading}
          className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-primary-hover disabled:opacity-60"
        >
          🔄 Refresh
        </button>
        <span className="text-sm text-slate-600 dark:text-slate-300">
          {loading ? 'Loading...' : `${users.length} users pending verification`}
        </span>
      </div>

      {loading ? (
        <div className="py-8 text-center text-slate-400 dark:text-slate-500">Loading unverified users...</div>
      ) : users.length === 0 ? (
        <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-8 text-center text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200">
          <p>✅ All users have verified their emails!</p>
        </div>
      ) : (
        <>
          {/* Phones: one card per pending account — a five-column table
              cannot show an email, a name and two actions at 320px. */}
          {!isWideUp && (
          <ul className="mb-5 space-y-2">
            {users.map(user => (
              <li key={user.id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 break-words">{user.name}</p>
                <p className="mt-0.5 font-mono text-xs text-slate-600 dark:text-slate-300 break-all">{user.email}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span style={{
                    ...styles.badge,
                    backgroundColor: user.role === 'ADMIN' ? '#ffc107' : '#6c757d'
                  }}>
                    {user.role}
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">{formatDate(user.created)}</span>
                </div>
                <div className="mt-3">{renderActions(user)}</div>
              </li>
            ))}
          </ul>
          )}

          {isWideUp && (
          <div className="mb-5 overflow-x-auto">
          <table className="w-full min-w-[34rem] border-collapse text-sm">
            <thead>
              <tr className="border-b-2 border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800">
                <th className="min-w-[15rem] p-3 text-left font-bold text-slate-700 dark:text-slate-200">Email</th>
                <th className="p-3 text-left font-bold text-slate-700 dark:text-slate-200">Name</th>
                <th className="p-3 text-left font-bold text-slate-700 dark:text-slate-200">Role</th>
                <th className="p-3 text-left font-bold text-slate-700 dark:text-slate-200">Registered</th>
                <th className="p-3 text-left font-bold text-slate-700 dark:text-slate-200">Action</th>
              </tr>
            </thead>
            <tbody>
              {users.map(user => (
                <tr key={user.id} className="border-b border-slate-200 dark:border-slate-700">
                  <td className="min-w-[15rem] p-3 align-top">
                    <code className="break-all rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-800 dark:bg-slate-800 dark:text-slate-200">{user.email}</code>
                  </td>
                  <td className="p-3 text-slate-700 dark:text-slate-200 break-words">{user.name}</td>
                  <td className="p-3">
                    <span style={{
                      ...styles.badge,
                      backgroundColor: user.role === 'ADMIN' ? '#ffc107' : '#6c757d'
                    }}>
                      {user.role}
                    </span>
                  </td>
                  <td className="p-3 text-slate-700 dark:text-slate-200" title={user.created}>
                    {formatDate(user.created)}
                  </td>
                  <td className="p-3">
                    {renderActions(user)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          )}
        </>
      )}

      <div className="admin-verify-panel-info rounded border border-sky-200 bg-sky-50 p-4 dark:border-sky-500/30 dark:bg-sky-500/10">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">ℹ️ About Manual Verification</h3>
        <ul className="mt-2 list-disc pl-5 text-sm leading-7 text-slate-700 dark:text-slate-300">
          <li>Admins create accounts directly — they are active immediately; no email is involved</li>
          <li>This panel only matters for accounts that were imported or left unverified</li>
          <li>Verified users can sign in right away with the password the admin set</li>
          <li>Password resets are done from the Team Directory — there is no email reset</li>
        </ul>
      </div>
    </div>
  );
};

const styles = {
  container: {
    padding: '20px',
    backgroundColor: '#fff',
    borderRadius: '8px',
    boxShadow: '0 2px 10px rgba(0,0,0,0.1)'
  } as React.CSSProperties,

  header: {
    marginBottom: '20px'
  } as React.CSSProperties,

  message: {
    padding: '12px 15px',
    borderRadius: '4px',
    marginBottom: '15px',
    border: '1px solid'
  } as React.CSSProperties,

  controls: {
    display: 'flex',
    gap: '15px',
    alignItems: 'center',
    marginBottom: '20px'
  } as React.CSSProperties,

  button: {
    padding: '8px 16px',
    minHeight: '40px',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '6px',
    border: 'none',
    borderRadius: '4px',
    cursor: 'pointer',
    fontWeight: 'bold',
    transition: 'all 0.3s ease',
    fontSize: '14px'
  } as React.CSSProperties,

  buttonPrimary: {
    backgroundColor: '#4c51bf',
    color: 'white'
  } as React.CSSProperties,

  buttonSuccess: {
    // #28a745 with white 12px bold text was 3.13:1 (axe); #1e7e34 is 5.9:1.
    backgroundColor: '#1e7e34',
    color: 'white',
    padding: '6px 12px'
  } as React.CSSProperties,

  buttonDanger: {
    backgroundColor: '#dc3545',
    color: 'white',
    padding: '6px 12px'
  } as React.CSSProperties,

  actionRow: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    flexWrap: 'wrap'
  } as React.CSSProperties,

  buttonSmall: {
    fontSize: '12px',
    padding: '6px 12px'
  } as React.CSSProperties,

  count: {
    color: '#666',
    fontSize: '14px'
  } as React.CSSProperties,

  loading: {
    textAlign: 'center',
    padding: '30px',
    color: '#999'
  } as React.CSSProperties,

  empty: {
    textAlign: 'center',
    padding: '30px',
    backgroundColor: '#d4edda',
    borderRadius: '4px',
    color: '#155724'
  } as React.CSSProperties,

  tableWrapper: {
    overflowX: 'auto',
    marginBottom: '20px'
  } as React.CSSProperties,

  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '14px'
  } as React.CSSProperties,

  headerRow: {
    backgroundColor: '#f8f9fa',
    borderBottom: '2px solid #dee2e6'
  } as React.CSSProperties,

  th: {
    padding: '12px',
    textAlign: 'left',
    fontWeight: 'bold',
    color: '#333'
  } as React.CSSProperties,

  tableRow: {
    borderBottom: '1px solid #dee2e6'
  } as React.CSSProperties,

  td: {
    padding: '12px'
  } as React.CSSProperties,

  email: {
    backgroundColor: '#f5f5f5',
    padding: '2px 6px',
    borderRadius: '3px',
    fontFamily: 'monospace',
    fontSize: '12px'
  } as React.CSSProperties,

  badge: {
    padding: '4px 8px',
    borderRadius: '12px',
    color: 'white',
    fontSize: '12px',
    fontWeight: 'bold'
  } as React.CSSProperties,

  infoBox: {
    backgroundColor: '#e8f4f8',
    border: '1px solid #b3d9e6',
    borderRadius: '4px',
    padding: '15px'
  } as React.CSSProperties,

  infoList: {
    margin: '10px 0',
    paddingLeft: '20px',
    lineHeight: '1.8'
  } as React.CSSProperties
};
