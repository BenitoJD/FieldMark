import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import NotificationToasts from '../components/notifications/NotificationToasts';
import type { NotificationToastItem } from '../context/NotificationContext';

const toast = (id: string, overrides: Record<string, any> = {}): NotificationToastItem => ({
  id,
  notification: {
    id,
    organizationId: 'o1',
    userId: 'u1',
    type: 'LEAVE',
    title: 'Leave approved ' + id,
    message: 'Your leave request was approved.',
    isRead: false,
    readAt: null,
    priority: 'NORMAL',
    actionUrl: 'leave',
    metadata: null,
    created: new Date().toISOString(),
    updated: new Date().toISOString(),
    ...overrides,
  },
});

const buildHandlers = () => ({
  onView: vi.fn(),
  onDismiss: vi.fn(),
  onPause: vi.fn(),
  onResume: vi.fn(),
});

afterEach(() => cleanup());

describe('NotificationToasts', () => {
  it('renders nothing when there are no toasts', () => {
    const { container } = render(
      <NotificationToasts toasts={[]} {...buildHandlers()} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders arrival title, message and a polite live region', () => {
    render(<NotificationToasts toasts={[toast('a')]} {...buildHandlers()} />);
    const live = screen.getByLabelText('New notifications');
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Leave approved a')).toBeInTheDocument();
    expect(screen.getByText(/Your leave request was approved/)).toBeInTheDocument();
  });

  it('View and dismiss wire to their handlers', () => {
    const handlers = buildHandlers();
    render(<NotificationToasts toasts={[toast('a')]} {...handlers} />);
    fireEvent.click(screen.getByRole('button', { name: /View notification: Leave approved a/ }));
    expect(handlers.onView).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Dismiss notification: Leave approved a/ }));
    expect(handlers.onDismiss).toHaveBeenCalledWith('a');
  });

  it('pauses timers on hover/focus and resumes on leave/blur', () => {
    const handlers = buildHandlers();
    render(<NotificationToasts toasts={[toast('a')]} {...handlers} />);
    const card = screen.getByText('Leave approved a').closest('[role="status"]') as HTMLElement;
    fireEvent.mouseEnter(card);
    expect(handlers.onPause).toHaveBeenCalledWith('a');
    fireEvent.mouseLeave(card);
    expect(handlers.onResume).toHaveBeenCalledWith('a');
    fireEvent.focus(screen.getByRole('button', { name: /View notification/ }));
    expect(handlers.onPause).toHaveBeenCalledWith('a');
  });

  it('Escape dismisses the focused toast', () => {
    const handlers = buildHandlers();
    render(<NotificationToasts toasts={[toast('a')]} {...handlers} />);
    const card = screen.getByText('Leave approved a').closest('[role="status"]') as HTMLElement;
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(handlers.onDismiss).toHaveBeenCalledWith('a');
  });

  it('renders an URGENT accent bar and up to three stacked toasts in order', () => {
    render(
      <NotificationToasts
        toasts={[toast('a'), toast('b', { priority: 'URGENT' }), toast('c')]}
        {...buildHandlers()}
      />,
    );
    expect(screen.getAllByRole('status')).toHaveLength(3);
    const urgent = screen.getByText('Leave approved b').closest('[role="status"]') as HTMLElement;
    expect(urgent.className).toContain('border-rose-200');
  });
});
