import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { NotificationProvider, useNotificationContext } from '../context/NotificationContext';

const svc = vi.hoisted(() => ({
  fetchNotifications: vi.fn(),
  getPreferences: vi.fn(),
  getCounts: vi.fn(),
  getUnreadCount: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  deleteNotification: vi.fn(),
  savePreferences: vi.fn(),
}));

const stream = vi.hoisted(() => ({ options: null as any }));
// Stable identity: a new user object per render would make the provider's
// refresh callback (and its mount effect) re-run forever.
const auth = vi.hoisted(() => ({ user: { id: 'u1', role: 'EMPLOYEE' } }));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => auth,
}));

vi.mock('../services/notification.service', () => ({
  notificationService: svc,
  mapNotification: (raw: any) => ({
    id: raw.id,
    organizationId: raw.organization_id ?? 'o1',
    userId: raw.user_id ?? 'u1',
    type: raw.type,
    title: raw.title,
    message: raw.message ?? undefined,
    isRead: !!raw.is_read,
    readAt: raw.read_at ?? null,
    priority: raw.priority ?? 'NORMAL',
    actionUrl: raw.action_url ?? null,
    metadata: raw.metadata ?? null,
    created: raw.created ?? new Date().toISOString(),
    updated: raw.updated ?? new Date().toISOString(),
  }),
}));

vi.mock('../hooks/useNotificationStream', () => ({
  useNotificationStream: (options: any) => { stream.options = options; },
}));

const nowIso = () => new Date().toISOString();

const wireNotification = (overrides: Record<string, any> = {}) => ({
  id: 'live-1',
  organization_id: 'o1',
  user_id: 'u1',
  type: 'LEAVE',
  title: 'Live leave approval',
  message: 'Approved just now.',
  is_read: false,
  priority: 'NORMAL',
  action_url: 'leave',
  created: nowIso(),
  updated: nowIso(),
  ...overrides,
});

const emptyPage = () => ({
  data: [],
  page: { nextCursor: null, hasMore: false, limit: 20 },
  unreadCount: 0,
  total: 0,
});

const defaultPrefs = () => ({
  prefs: { mutedTypes: [], quietHours: null, toasts: true },
  org: { quietHours: null, enabledTypes: [] },
});

const Probe: React.FC = () => {
  const ctx = useNotificationContext();
  return (
    <div>
      <span data-testid="unread">{ctx.unreadCount}</span>
      <span data-testid="count">{ctx.notifications.length}</span>
      <span data-testid="prefs-toasts">{String(ctx.preferences.toasts)}</span>
      <span data-testid="live-event">{ctx.liveEvent ? ctx.liveEvent.kind + ':' + (ctx.liveEvent.notificationId ?? '') : ''}</span>
      <button type="button" onClick={() => ctx.markRead('a', true, { wasUnread: true })}>
        mark-a
      </button>
      <button type="button" onClick={() => ctx.markRead('fail', true, { wasUnread: true })}>
        mark-fail
      </button>
      <button
        type="button"
        onClick={() => { void ctx.updatePreferences({ ...ctx.preferences, toasts: !ctx.preferences.toasts }).catch(() => {}); }}
      >
        mute-toasts
      </button>
    </div>
  );
};

const renderProvider = () => render(
  <NotificationProvider onNavigate={vi.fn()}>
    <Probe />
  </NotificationProvider>,
);

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const emit = async (event: string, payload: any) => {
  await act(async () => {
    stream.options.onEvent({ event, data: JSON.stringify(payload) });
  });
};

let savedPrefs: any;

beforeEach(() => {
  // Only fake the timer APIs the provider actually uses. Faking microtasks
  // deadlocks React 19's act() flushing.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  savedPrefs = defaultPrefs().prefs;
  svc.fetchNotifications.mockReset().mockResolvedValue(emptyPage());
  svc.getPreferences.mockReset().mockImplementation(() => Promise.resolve({
    prefs: { ...savedPrefs },
    org: defaultPrefs().org,
  }));
  svc.getCounts.mockReset().mockResolvedValue({ total: 0, unread: 0, byType: {}, unreadByType: {} });
  svc.getUnreadCount.mockReset().mockResolvedValue({ count: 0, byType: {} });
  svc.markRead.mockReset().mockResolvedValue({ notification: null, unreadCount: 0 });
  svc.markAllRead.mockReset().mockResolvedValue({ updated: 0, unreadCount: 0 });
  svc.deleteNotification.mockReset().mockResolvedValue(undefined);
  svc.savePreferences.mockReset().mockImplementation((prefs: any) => {
    savedPrefs = prefs;
    return Promise.resolve({ prefs, org: defaultPrefs().org });
  });
  stream.options = null;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('NotificationProvider', () => {
  it('loads the initial list, unread count and preferences', async () => {
    svc.fetchNotifications.mockResolvedValue({
      data: [wireNotification()],
      page: { nextCursor: null, hasMore: false, limit: 20 },
      unreadCount: 3,
      total: 1,
    });
    renderProvider();
    await flush();
    expect(svc.fetchNotifications).toHaveBeenCalledWith({ limit: 20 });
    expect(screen.getByTestId('unread').textContent).toBe('3');
    expect(screen.getByTestId('count').textContent).toBe('1');
  });

  it('shows a toast for a live arrival, increments unread and dedupes repeats', async () => {
    renderProvider();
    await flush();
    await emit('notification', { notification: wireNotification(), muted: false, silent: false });

    expect(screen.getByText('Live leave approval')).toBeInTheDocument();
    expect(screen.getByTestId('unread').textContent).toBe('1');
    expect(screen.getByTestId('count').textContent).toBe('1');

    await emit('notification', { notification: wireNotification(), muted: false, silent: false });
    expect(screen.getAllByText('Live leave approval')).toHaveLength(1);
    expect(screen.getByTestId('unread').textContent).toBe('1');
  });

  it('ignores muted events entirely', async () => {
    renderProvider();
    await flush();
    await emit('notification', { notification: wireNotification(), muted: true, silent: false });
    expect(screen.queryByText('Live leave approval')).toBeNull();
    expect(screen.getByTestId('count').textContent).toBe('0');
  });

  it('suppresses toasts for silent quiet-hours arrivals but still counts them', async () => {
    renderProvider();
    await flush();
    await emit('notification', { notification: wireNotification(), muted: false, silent: true });
    expect(screen.queryByText('Live leave approval')).toBeNull();
    expect(screen.getByTestId('unread').textContent).toBe('1');
  });

  it('lets URGENT notifications toast through quiet hours', async () => {
    renderProvider();
    await flush();
    await emit('notification', {
      notification: wireNotification({ priority: 'URGENT' }),
      muted: false,
      silent: true,
    });
    expect(screen.getByText('Live leave approval')).toBeInTheDocument();
  });

  it('auto-dismisses toasts after six seconds', async () => {
    renderProvider();
    await flush();
    await emit('notification', { notification: wireNotification(), muted: false, silent: false });
    expect(screen.getByText('Live leave approval')).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.queryByText('Live leave approval')).toBeNull();
  });

  it('applies unread/removed/cleared/prefs stream events', async () => {
    renderProvider();
    await flush();
    await emit('unread', { unreadCount: 7 });
    expect(screen.getByTestId('unread').textContent).toBe('7');

    await emit('notification', { notification: wireNotification(), muted: false, silent: false });
    expect(screen.getByTestId('count').textContent).toBe('1');
    await emit('removed', { id: 'live-1' });
    expect(screen.getByTestId('count').textContent).toBe('0');

    await emit('cleared', { scope: 'organization' });
    expect(screen.getByTestId('count').textContent).toBe('0');
    expect(screen.getByTestId('unread').textContent).toBe('0');

    savedPrefs = { mutedTypes: [], quietHours: null, toasts: false };
    await emit('prefs', { prefs: savedPrefs });
    await flush();
    expect(screen.getByTestId('prefs-toasts').textContent).toBe('false');

    await emit('notification', { notification: wireNotification({ id: 'live-2' }), muted: false, silent: true });
    expect(screen.getByTestId('live-event').textContent).toBe('notification:live-2');
    await emit('removed', { id: 'live-2' });
    expect(screen.getByTestId('live-event').textContent).toBe('removed:live-2');
    await emit('cleared', { scope: 'mine' });
    expect(screen.getByTestId('live-event').textContent).toBe('cleared:');
  });

  it('optimistically marks rows read and reverts when the server rejects', async () => {
    svc.fetchNotifications.mockResolvedValue({
      data: [wireNotification({ id: 'a' }), wireNotification({ id: 'fail' })],
      page: { nextCursor: null, hasMore: false, limit: 20 },
      unreadCount: 2,
      total: 2,
    });
    renderProvider();
    await flush();
    expect(screen.getByTestId('unread').textContent).toBe('2');

    fireEvent.click(screen.getByRole('button', { name: 'mark-a' }));
    await flush();
    expect(screen.getByTestId('unread').textContent).toBe('0');

    svc.markRead.mockRejectedValueOnce(new Error('nope'));
    fireEvent.click(screen.getByRole('button', { name: 'mark-fail' }));
    await flush();
    // Rolled back to the server's last authoritative count.
    expect(screen.getByTestId('unread').textContent).toBe('0');
    expect(svc.markRead).toHaveBeenLastCalledWith('fail', true);
  });

  it('saves preferences optimistically and rolls back on failure', async () => {
    renderProvider();
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'mute-toasts' }));
    await flush();
    expect(svc.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ toasts: false }));
    expect(screen.getByTestId('prefs-toasts').textContent).toBe('false');

    svc.savePreferences.mockRejectedValueOnce(new Error('bad'));
    fireEvent.click(screen.getByRole('button', { name: 'mute-toasts' }));
    await flush();
    expect(screen.getByTestId('prefs-toasts').textContent).toBe('false');
  });
});
