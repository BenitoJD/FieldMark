import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import NotificationBell from '../components/notifications/NotificationBell';

const makeNotification = (overrides: Record<string, any> = {}) => ({
  id: 'n1',
  organizationId: 'o1',
  userId: 'u1',
  type: 'ATTENDANCE',
  title: 'Overtime approved',
  message: 'Your overtime for 1 Jun 2026 was approved: 1h 30m.',
  isRead: false,
  readAt: null,
  priority: 'NORMAL',
  actionUrl: 'overtime',
  metadata: { kind: 'OVERTIME_APPROVED' },
  created: new Date().toISOString(),
  updated: new Date().toISOString(),
  ...overrides,
});

const state = vi.hoisted(() => ({
  role: 'ADMIN',
  context: null as any,
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', role: state.role } }),
}));

vi.mock('../context/NotificationContext', () => ({
  useNotificationContext: () => state.context,
  useNotificationContextOptional: () => state.context,
  NotificationProvider: ({ children }: any) => children,
  default: {},
}));

const buildContext = (overrides: Record<string, any> = {}) => ({
  notifications: [makeNotification()],
  unreadCount: 1,
  counts: null,
  preferences: { mutedTypes: [], quietHours: null, toasts: true },
  org: { quietHours: null, enabledTypes: ['ANNOUNCEMENT', 'LEAVE', 'ATTENDANCE', 'REVIEW', 'SYSTEM'] },
  isLoading: false,
  error: null,
  streamStatus: 'open',
  toasts: [],
  refresh: vi.fn().mockResolvedValue(undefined),
  refreshCounts: vi.fn().mockResolvedValue(undefined),
  fetchPage: vi.fn(),
  syncUnreadCount: vi.fn(),
  markRead: vi.fn().mockResolvedValue(true),
  markAllRead: vi.fn().mockResolvedValue(true),
  remove: vi.fn().mockResolvedValue(true),
  updatePreferences: vi.fn().mockResolvedValue({ prefs: {}, org: {} }),
  dismissToast: vi.fn(),
  pauseToast: vi.fn(),
  resumeToast: vi.fn(),
  ...overrides,
});

beforeEach(() => {
  state.role = 'ADMIN';
  state.context = buildContext();
});

afterEach(() => cleanup());

describe('NotificationBell', () => {
  it('shows the unread badge and an accessible unread label', () => {
    render(<NotificationBell onNavigate={vi.fn()} />);
    expect(screen.getByRole('button', { name: /^Notifications, 1 unread/ })).toBeInTheDocument();
    expect(screen.getByText('1 unread notification')).toBeInTheDocument();
  });

  it('opens the panel, lists recent notifications and follows the deep link', async () => {
    const onNavigate = vi.fn();
    render(<NotificationBell onNavigate={onNavigate} />);

    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));

    const panel = screen.getByRole('dialog', { name: 'Notifications' });
    expect(within(panel).getByText('Overtime approved')).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole('button', { name: /Overtime approved, unread/ }));

    await waitFor(() => expect(state.context.markRead).toHaveBeenCalledWith('n1', true, { wasUnread: true }));
    expect(onNavigate).toHaveBeenCalledWith('overtime');
  });

  it('mark all read calls the provider and refreshes the label', async () => {
    render(<NotificationBell onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    fireEvent.click(screen.getByRole('button', { name: /Mark all read/ }));
    await waitFor(() => expect(state.context.markAllRead).toHaveBeenCalled());
  });

  it('shows the admin management shortcut only for ADMIN/HR', async () => {
    const onNavigate = vi.fn();
    const { unmount } = render(<NotificationBell onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage notifications' }));
    expect(onNavigate).toHaveBeenCalledWith('admin-notifications');

    unmount();
    cleanup();
    state.role = 'EMPLOYEE';
    state.context = buildContext();
    render(<NotificationBell onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    expect(screen.queryByRole('button', { name: 'Manage notifications' })).toBeNull();
  });

  it('Escape closes the panel and returns focus to the bell', async () => {
    render(<NotificationBell onNavigate={vi.fn()} />);
    const bell = screen.getByRole('button', { name: /^Notifications/ });
    fireEvent.click(bell);
    expect(screen.getByRole('dialog', { name: 'Notifications' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Notifications' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(bell));
  });

  it('renders an empty state and a retry state', () => {
    state.context = buildContext({ notifications: [], unreadCount: 0 });
    const { unmount } = render(<NotificationBell onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    expect(screen.getByText("You're all caught up")).toBeInTheDocument();
    unmount();
    cleanup();

    state.context = buildContext({ notifications: [], unreadCount: 0, error: 'Network down' });
    render(<NotificationBell onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    expect(screen.getByText('Network down')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(state.context.refresh).toHaveBeenCalled();
  });

  it('opens the preferences dialog from the bell and restores focus to the bell on close', async () => {
    render(<NotificationBell onNavigate={vi.fn()} />);
    const bell = screen.getByRole('button', { name: /^Notifications/ });
    fireEvent.click(bell);
    fireEvent.click(screen.getAllByRole('button', { name: 'Notification preferences' })[0]);
    expect(screen.getByRole('dialog', { name: 'Notification Preferences' })).toBeInTheDocument();
    expect(screen.getByText('Show arrival toasts')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Notification Preferences' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(bell));
    // The popover closes with the modal instead of reopening underneath it.
    expect(screen.queryByRole('dialog', { name: 'Notifications' })).toBeNull();
  });
});
