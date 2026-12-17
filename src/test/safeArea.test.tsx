import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1', name: 'Test Admin', role: 'ADMIN', avatar: null },
    logout: vi.fn(async () => undefined),
  }),
}));
vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({ darkMode: false, setDarkModePreference: vi.fn() }),
}));
vi.mock('../context/SearchContext', () => ({
  useSearch: () => ({ setSearchOpen: vi.fn() }),
}));
vi.mock('../context/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock('../hooks/attendance/useLocationPings', () => ({
  useLocationPings: vi.fn(),
}));
vi.mock('../services/locationPings/tracking', () => ({
  stopDutyTracking: vi.fn(async () => undefined),
}));
vi.mock('../services/attendance.service', () => ({
  attendanceService: {
    getActiveAttendanceWithReconciliation: vi.fn(async () => ({ active: null })),
    drainCheckInQueue: vi.fn(async () => undefined),
  },
}));
vi.mock('../components/notifications/NotificationBell', () => ({
  default: () => <button type="button" aria-label="Notifications">bell</button>,
}));

import MainLayout from '../layouts/MainLayout';

afterEach(() => cleanup());

describe('mobile safe-area layout', () => {
  it('pads the sticky header by the top inset so its controls clear the status bar', () => {
    const { container } = render(
      <MainLayout currentPath="dashboard" onNavigate={vi.fn()}>
        <div>page</div>
      </MainLayout>,
    );
    const header = container.querySelector('header')!;
    expect(header.className).toContain('sticky top-0');
    expect(header.className).toContain('pt-[env(safe-area-inset-top)]');
    // The 64/80px row lives inside the inset wrapper, so the inset can never squeeze it.
    expect(header.className).not.toMatch(/\bh-16\b/);
    expect(header.firstElementChild!.className).toContain('h-16');
    expect(screen.getByRole('button', { name: 'Open navigation menu' })).toHaveAttribute('aria-controls', 'mobile-navigation');
  });

  it('reserves the same top inset at the top of the navigation drawer', () => {
    const { container } = render(
      <MainLayout currentPath="dashboard" onNavigate={vi.fn()}>
        <div>page</div>
      </MainLayout>,
    );
    const drawer = container.querySelector('#mobile-navigation')!;
    const spacer = drawer.querySelector('aside > div[aria-hidden="true"]')!;
    expect(spacer.className).toContain('h-[env(safe-area-inset-top)]');
    expect(drawer.querySelector('aside')!.className).toContain('pb-[env(safe-area-inset-bottom)]');
  });
});