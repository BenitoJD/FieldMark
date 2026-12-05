import React, { useState, useEffect } from 'react';
import { verificationService } from '../../services/verification.service';
import { employeeService } from '../../services/employee.service';
import { appConfirm } from '../../utils/appConfirm';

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

  // Don't render if feature is not available
  if (!featureAvailable && !loading) {
    return null;
  }

  return (
    <div style={styles.container} className="admin-verify-panel">
      <div style={styles.header}>
        <h2>👤 Pending User Verification</h2>
        <p>Manually verify users who haven't clicked their email link</p>
      </div>

      {message && (
        <div style={{
          ...styles.message,
          backgroundColor: message.includes('✅') ? '#d4edda' : '#f8d7da',
          color: message.includes('✅') ? '#155724' : '#721c24'
        }}>
          {message}
        </div>
      )}

      <div style={styles.controls}>
        <button
          onClick={loadUnverifiedUsers}
          disabled={loading}
          style={{
            ...styles.button,
            ...styles.buttonPrimary,
            opacity: loading ? 0.6 : 1
          }}
        >
          🔄 Refresh
        </button>
        <span style={styles.count}>
          {loading ? 'Loading...' : `${users.length} users pending verification`}
        </span>
      </div>

      {loading ? (
        <div style={styles.loading}>Loading unverified users...</div>
      ) : users.length === 0 ? (
        <div style={styles.empty}>
          <p>✅ All users have verified their emails!</p>
        </div>
      ) : (
        <div style={styles.tableWrapper}>
          <table style={styles.table}>
            <thead>
              <tr style={styles.headerRow}>
                <th style={styles.th}>Email</th>
                <th style={styles.th}>Name</th>
                <th style={styles.th}>Role</th>
                <th style={styles.th}>Registered</th>
                <th style={styles.th}>Action</th>
              </tr>
            </thead>
            <tbody>
              {users.map(user => (
                <tr key={user.id} style={styles.tableRow}>
                  <td style={styles.td}>
                    <code style={styles.email}>{user.email}</code>
                  </td>
                  <td style={styles.td}>{user.name}</td>
                  <td style={styles.td}>
                    <span style={{
                      ...styles.badge,
                      backgroundColor: user.role === 'ADMIN' ? '#ffc107' : '#6c757d'
                    }}>
                      {user.role}
                    </span>
                  </td>
                  <td style={styles.td} title={user.created}>
                    {formatDate(user.created)}
                  </td>
                  <td style={styles.td}>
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
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div style={styles.infoBox} className="admin-verify-panel-info">
        <h4>ℹ️ About Manual Verification</h4>
        <ul style={styles.infoList}>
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
    backgroundColor: '#28a745',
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