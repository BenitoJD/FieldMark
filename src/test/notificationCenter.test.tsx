import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Notifications from '../pages/Notifications';
import type { AppNotification } from '../types';

const state = vi.hoisted(() => ({ context: null as any }));

vi.mock('../context/NotificationContext', () => ({
  useNotificationContext: () => state.context,
  useNotificationContextOptional: () => state.context,
  NotificationProvider: ({ children }: any) => children,
  default: {},
}));

vi.mock('../utils/appConfirm', () => ({
  appConfirm: vi.fn().mockResolvedValue(true),
}));

const nowIso = () => new Date().toISOString();

const makeNotification = (overrides: Partial<AppNotification> = {}): AppNotification => ({
  id: 'n1',
  organizationId: 'o1',
  userId: 'u1',
  type: 'LEAVE',
  title: 'Leave approved',
  message: 'Your leave request for 12 Dec was approved.',
  isRead: false,
  readAt: null,
  priority: 'NORMAL',
  actionUrl: 'leave',
  metadata: null,
  created: nowIso(),
  updated: nowIso(),
  ...overrides,
});

const page = (data: AppNotification[], options: { hasMore?: boolean; nextCursor?: string | null; total?: number; unreadCount?: number } = {}) => ({
  data,
  page: {
    nextCursor: options.hasMore ? (options.nextCursor ?? 'cursor-2') : null,
    hasMore: !!options.hasMore,
    limit: 20,
  },
  unreadCount: options.unreadCount ?? data.filter(item => !item.isRead).length,
  total: options.total ?? data.length,
});

const buildContext = (overrides: Record<string, any> = {}) => ({
  notifications: [],
  unreadCount: 0,
  counts: { total: 1, unread: 1, byType: { LEAVE: 1 }, unreadByType: { LEAVE: 1 } },
  preferences: { mutedTypes: [], quietHours: null, toasts: true },
  org: { quietHours: null, enabledTypes: [] },
  isLoading: false,
  error: null,
  streamStatus: 'open',
  liveEvent: null,
  toasts: [],
  refresh: vi.fn().mockResolvedValue(undefined),
  refreshCounts: vi.fn().mockResolvedValue(undefined),
  fetchPage: vi.fn().mockResolvedValue(page([makeNotification()])),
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
  state.context = buildContext();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Notification Center', () => {
  it('loads page 1 through the context and renders day-grouped rows', async () => {
    render(<Notifications onNavigate={vi.fn()} />);
    expect(await screen.findByText('Leave approved')).toBeInTheDocument();
    expect(state.context.fetchPage).toHaveBeenCalledWith({
      limit: 20, cursor: null, type: 'ALL', unread: false, q: '',
    });
    expect(screen.getByRole('heading', { name: 'Notifications' })).toBeInTheDocument();
    expect(screen.getByText('Today')).toBeInTheDocument();
    expect(state.context.syncUnreadCount).toHaveBeenCalledWith(1);
  });

  it('loads more with the returned cursor and appends instead of replacing', async () => {
    const first = makeNotification({ id: 'a', title: 'First notification' });
    const second = makeNotification({ id: 'b', title: 'Second notification' });
    state.context.fetchPage = vi.fn()
      .mockResolvedValueOnce(page([first], { hasMore: true, total: 2 }))
      .mockResolvedValueOnce(page([second], { total: 2 }));

    render(<Notifications onNavigate={vi.fn()} />);
    expect(await screen.findByText('First notification')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Load more/ }));

    await waitFor(() => expect(screen.getByText('Second notification')).toBeInTheDocument());
    expect(screen.getByText('First notification')).toBeInTheDocument();
    expect(state.context.fetchPage).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'cursor-2' }));
    expect(screen.getByText(/end of your inbox/)).toBeInTheDocument();
  });

  it('re-queries on unread tab and type chip changes', async () => {
    render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Leave approved');
    fireEvent.click(screen.getByRole('tab', { name: /Unread/ }));
    await waitFor(() => expect(state.context.fetchPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ unread: true }),
    ));

    fireEvent.click(screen.getByRole('button', { name: /All types/ }));
    await waitFor(() => expect(state.context.fetchPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ unread: true, type: 'ALL' }),
    ));
  });

  it('debounces search before querying the server', async () => {
    render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Leave approved');
    const search = screen.getByRole('searchbox', { name: 'Search notifications' });
    fireEvent.change(search, { target: { value: 'overtime' } });
    expect(state.context.fetchPage).not.toHaveBeenLastCalledWith(expect.objectContaining({ q: 'overtime' }));
    await waitFor(
      () => expect(state.context.fetchPage).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'overtime' })),
      { timeout: 1500 },
    );
  });

  it('optimistically toggles read state and calls the provider', async () => {
    render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Leave approved');
    fireEvent.click(screen.getByRole('button', { name: /Mark as read: Leave approved/ }));
    await waitFor(() => expect(state.context.markRead).toHaveBeenCalledWith('n1', true, { wasUnread: true }));
    expect(await screen.findByRole('button', { name: /Mark as unread: Leave approved/ })).toBeInTheDocument();
  });

  it('deletes a row after confirmation', async () => {
    render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Leave approved');
    fireEvent.click(screen.getByRole('button', { name: /Delete notification: Leave approved/ }));
    await waitFor(() => expect(state.context.remove).toHaveBeenCalledWith('n1'));
    await waitFor(() => expect(screen.queryByText('Leave approved')).toBeNull());
  });

  it('supports selection mode bulk mark-read', async () => {
    render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Leave approved');
    fireEvent.click(screen.getByRole('button', { name: 'Select notifications' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Select notification: Leave approved/ }));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Mark read/ }));
    await waitFor(() => expect(state.context.markRead).toHaveBeenCalledWith('n1', true, { wasUnread: true }));
  });

  it('gives the selection toggle an accessible name at every breakpoint', async () => {
    render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Leave approved');
    const toggle = screen.getByRole('button', { name: 'Select notifications' });
    expect(toggle).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Cancel notification selection' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('moves focus with the tabs pattern on arrow keys', async () => {
    render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Leave approved');
    const allTab = screen.getByRole('tab', { name: 'All notifications' });
    const unreadTab = screen.getByRole('tab', { name: /^Unread notifications/ });
    allTab.focus();
    fireEvent.keyDown(allTab, { key: 'ArrowRight' });
    await waitFor(() => expect(unreadTab).toHaveAttribute('aria-selected', 'true'));
    expect(document.activeElement).toBe(unreadTab);
  });

  it('prepends a live arrival newer than the loaded page without reloading', async () => {
    const { rerender } = render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Leave approved');
    const callsBefore = (state.context.fetchPage as any).mock.calls.length;

    const live = makeNotification({
      id: 'live-1',
      title: 'Live arrival',
      created: new Date(Date.now() + 60_000).toISOString(),
    });
    state.context = {
      ...state.context,
      notifications: [live],
      unreadCount: 2,
      liveEvent: { seq: 1, kind: 'notification', notification: live, notificationId: live.id },
    };
    rerender(<Notifications onNavigate={vi.fn()} />);

    expect(await screen.findByText('Live arrival')).toBeInTheDocument();
    expect((state.context.fetchPage as any).mock.calls.length).toBe(callsBefore);
  });

  it('does not prepend a lagging live arrival older than the newest loaded row', async () => {
    state.context.fetchPage = vi.fn().mockResolvedValue(page([
      makeNotification({ id: 'newer', title: 'Newest loaded row', created: new Date(Date.now() + 60_000).toISOString() }),
      makeNotification({ id: 'older', title: 'Older loaded row', created: new Date(Date.now() - 60_000).toISOString() }),
    ]));
    const { rerender } = render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Newest loaded row');
    const callsBefore = (state.context.fetchPage as any).mock.calls.length;

    const stale = makeNotification({
      id: 'stale-1',
      title: 'Stale arrival',
      created: new Date(Date.now() - 3_600_000).toISOString(),
    });
    state.context = {
      ...state.context,
      notifications: [stale],
      liveEvent: { seq: 2, kind: 'notification', notification: stale, notificationId: stale.id },
    };
    rerender(<Notifications onNavigate={vi.fn()} />);

    await waitFor(() => expect((state.context.fetchPage as any).mock.calls.length).toBe(callsBefore));
    // Ignored for live insertion: no duplicate, no out-of-order jump, list intact.
    expect(screen.queryByText('Stale arrival')).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getAllByText('Newest loaded row')).toHaveLength(1);
  });

  it('still updates an existing row in place from a live event', async () => {
    const { rerender } = render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Leave approved');
    expect(screen.getByRole('button', { name: /Mark as read: Leave approved/ })).toBeInTheDocument();
    const callsBefore = (state.context.fetchPage as any).mock.calls.length;

    const updated = makeNotification({ isRead: true, readAt: new Date().toISOString() });
    state.context = {
      ...state.context,
      notifications: [updated],
      liveEvent: { seq: 3, kind: 'notification', notification: updated, notificationId: updated.id },
    };
    rerender(<Notifications onNavigate={vi.fn()} />);

    expect(await screen.findByRole('button', { name: /Mark as unread: Leave approved/ })).toBeInTheDocument();
    expect(screen.getAllByText('Leave approved')).toHaveLength(1);
    expect((state.context.fetchPage as any).mock.calls.length).toBe(callsBefore);
  });

  it('mirrors cross-tab read state changes from context onto existing rows', async () => {
    const { rerender } = render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Leave approved');
    expect(screen.getByRole('button', { name: /Mark as read: Leave approved/ })).toBeInTheDocument();

    state.context = {
      ...state.context,
      notifications: [makeNotification({ isRead: true, readAt: new Date().toISOString() })],
    };
    rerender(<Notifications onNavigate={vi.fn()} />);
    expect(await screen.findByRole('button', { name: /Mark as unread: Leave approved/ })).toBeInTheDocument();
  });

  it('renders the empty state when the server returns no rows', async () => {
    state.context.fetchPage = vi.fn().mockResolvedValue(page([]));
    render(<Notifications onNavigate={vi.fn()} />);
    expect(await screen.findByText('No notifications yet')).toBeInTheDocument();
  });

  it('renders an error with retry', async () => {
    state.context.fetchPage = vi.fn().mockRejectedValueOnce(new Error('Boom')).mockResolvedValueOnce(page([makeNotification()]));
    render(<Notifications onNavigate={vi.fn()} />);
    expect(await screen.findByText('Could not load notifications')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByText('Leave approved')).toBeInTheDocument();
  });

  it('opens the preferences dialog', async () => {
    render(<Notifications onNavigate={vi.fn()} />);
    await screen.findByText('Leave approved');
    fireEvent.click(screen.getByRole('button', { name: /Preferences/ }));
    expect(screen.getByRole('dialog', { name: 'Notification Preferences' })).toBeInTheDocument();
  });
});
