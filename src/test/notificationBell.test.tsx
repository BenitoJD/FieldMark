import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import NotificationBell from '../components/notifications/NotificationBell';

const state = vi.hoisted(() => ({
  markAsRead: vi.fn(),
  role: 'ADMIN',
}));

vi.mock('../hooks/notifications/useNotifications', () => ({
  useNotifications: () => ({
    notifications: [{
      id: 'n1',
      userId: 'u1',
      type: 'ATTENDANCE',
      title: 'Overtime approved',
      message: 'Your overtime for 1 Jun 2026 was approved: 1h 30m.',
      isRead: false,
      priority: 'NORMAL',
      actionUrl: 'overtime',
      metadata: { kind: 'OVERTIME_APPROVED' },
      organizationId: 'o1',
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
    }],
    unreadCount: 1,
    markAsRead: state.markAsRead,
    markAllAsRead: vi.fn(),
    userPreferences: { mutedTypes: [], emailDigestFrequency: 'IMMEDIATE' },
    updatePreferences: vi.fn(),
  }),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', role: state.role } }),
}));

beforeEach(() => {
  state.markAsRead.mockReset();
  state.markAsRead.mockResolvedValue(undefined);
  state.role = 'ADMIN';
});

afterEach(() => cleanup());

describe('NotificationBell', () => {
  it('opens the deep link and marks the notification read', async () => {
    const onNavigate = vi.fn();
    render(<NotificationBell onNavigate={onNavigate} />);

    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    fireEvent.click(screen.getByRole('button', { name: /Overtime approved/ }));

    await waitFor(() => expect(state.markAsRead).toHaveBeenCalledWith('n1'));
    expect(onNavigate).toHaveBeenCalledWith('overtime');
  });

  it('shows the management footer only to ADMIN/HR', () => {
    const onNavigate = vi.fn();
    const { unmount } = render(<NotificationBell onNavigate={onNavigate} />);

    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    expect(screen.getByText('Manage notifications')).toBeInTheDocument();

    unmount();
    state.role = 'EMPLOYEE';
    render(<NotificationBell onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    expect(screen.queryByText('Manage notifications')).toBeNull();
  });
});
