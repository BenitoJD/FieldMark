import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const {
  apiGetMock,
  apiPostMock,
  apiPatchMock,
  isNativeMock,
  dutyPingsPluginMock,
} = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
  apiPatchMock: vi.fn(),
  isNativeMock: vi.fn(() => false),
  dutyPingsPluginMock: {
    startTracking: vi.fn(),
    stopTracking: vi.fn(),
    updateToken: vi.fn(),
    getStatus: vi.fn(),
    runNow: vi.fn(),
    requestBackgroundPermission: vi.fn(),
    checkPermissions: vi.fn(),
    openAppSettings: vi.fn(),
  },
}));

vi.mock('../services/api', () => ({
  api: {
    get: (...args: any[]) => apiGetMock(...args),
    post: (...args: any[]) => apiPostMock(...args),
    patch: (...args: any[]) => apiPatchMock(...args),
  },
  getTokens: () => ({ accessToken: 'token', refreshToken: 'refresh' }),
  getApiBaseUrl: () => 'https://hr.example.com',
  getAttendancePhotoUrls: vi.fn(async () => ({})),
}));

vi.mock('../services/locationPings/native', () => ({
  DutyPings: dutyPingsPluginMock,
  isDutyPingsNative: () => isNativeMock(),
}));

import { useLocationPings } from '../hooks/attendance/useLocationPings';
import { refreshDutyTracking } from '../services/locationPings/tracking';
import { workdaySessionManager } from '../services/workday/workdaySessionManager';
import { DutyTrackingNotice } from '../components/attendance/DutyTrackingNotice';
import { LocationTrail } from '../components/attendance/LocationTrail';

const HookHarness: React.FC<{ sessionId: string | null | undefined }> = ({ sessionId }) => {
  useLocationPings(sessionId);
  return null;
};

const setUserAgent = (ua: string) => {
  Object.defineProperty(window.navigator, 'userAgent', {
    value: ua,
    configurable: true,
  });
};

describe('Live GPS duty pings fixes', () => {
  const origUserAgent = window.navigator.userAgent;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    isNativeMock.mockReturnValue(false);
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0');
  });

  afterEach(() => {
    vi.useRealTimers();
    setUserAgent(origUserAgent);
  });

  it('falls back to network location when high-accuracy GPS times out indoors', async () => {
    const getCurrentPosition = vi.fn((success: PositionCallback, error: PositionErrorCallback, options?: PositionOptions) => {
      if (options?.enableHighAccuracy) {
        error({ code: 3, message: 'Timeout' } as GeolocationPositionError);
      } else {
        success({
          coords: { latitude: 8.17369, longitude: 77.43049, accuracy: 45 },
          timestamp: Date.now(),
        } as GeolocationPosition);
      }
    });
    Object.defineProperty(window.navigator, 'geolocation', {
      value: { getCurrentPosition },
      configurable: true,
    });
    apiPostMock.mockResolvedValue({ inserted: 1 });

    render(<HookHarness sessionId="att-indoor-1" />);

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1));
    expect(getCurrentPosition).toHaveBeenCalledTimes(2);
    expect(getCurrentPosition.mock.calls[0][2]?.enableHighAccuracy).toBe(true);
    expect(getCurrentPosition.mock.calls[1][2]?.enableHighAccuracy).toBe(false);
    expect(apiPostMock).toHaveBeenCalledWith('/api/pings', {
      pings: [
        expect.objectContaining({
          latitude: 8.17369,
          longitude: 77.43049,
          accuracy: 45,
        }),
      ],
    });
  });

  it('captures a due web ping when returning to a backgrounded tab via visibilitychange', async () => {
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({
        coords: { latitude: 8.18, longitude: 77.43, accuracy: 15 },
        timestamp: Date.now(),
      } as GeolocationPosition);
    });
    Object.defineProperty(window.navigator, 'geolocation', {
      value: { getCurrentPosition },
      configurable: true,
    });
    apiPostMock.mockResolvedValue({ inserted: 1 });

    // Pretend the first ping happened 20 minutes ago for the same session.
    localStorage.setItem('gw_last_ping_session', 'att-vis-1');
    localStorage.setItem('gw_last_ping_at', String(Date.now() - 2 * 60 * 1000));

    render(<HookHarness sessionId="att-vis-1" />);
    await act(async () => { await Promise.resolve(); });
    // Only 2 minutes elapsed -> no immediate ping yet.
    expect(apiPostMock).not.toHaveBeenCalled();

    // Simulate 20 minutes passing while the tab was hidden, then returning to visible.
    localStorage.setItem('gw_last_ping_at', String(Date.now() - 20 * 60 * 1000));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1));
  });

  it('drops permanently rejected HTTP 400 pending pings instead of jamming the web queue', async () => {
    const getCurrentPosition = vi.fn();
    Object.defineProperty(window.navigator, 'geolocation', {
      value: { getCurrentPosition },
      configurable: true,
    });
    localStorage.setItem('gw_last_ping_session', 'att-q-1');
    localStorage.setItem('gw_last_ping_at', String(Date.now()));
    localStorage.setItem('gw_pending_pings', JSON.stringify([
      { latitude: 8.17, longitude: 77.43, capturedAt: '2026-12-10T04:00:00.000Z' },
    ]));
    apiPostMock.mockRejectedValueOnce({ status: 400, message: "No open duty session" });

    render(<HookHarness sessionId="att-q-1" />);

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(localStorage.getItem('gw_pending_pings')).toBeNull());
  });

  it('refreshDutyTracking restarts the native worker when stopped or bound to an older session', async () => {
    isNativeMock.mockReturnValue(true);
    apiPostMock.mockResolvedValue({
      token: 'tok-day-2',
      attendanceId: 'att-day-2',
      intervalSeconds: 900,
    });
    dutyPingsPluginMock.updateToken.mockResolvedValueOnce({
      running: false,
      attendanceId: 'att-day-1',
      pending: 0,
      lastPingAt: 0,
      lastPingText: null,
      lastError: null,
      intervalMinutes: 15,
      location: 'granted',
      backgroundLocation: 'granted',
    });
    dutyPingsPluginMock.startTracking.mockResolvedValueOnce({
      running: true,
      started: true,
      attendanceId: 'att-day-2',
      pending: 0,
      lastPingAt: 0,
      lastPingText: null,
      lastError: null,
      intervalMinutes: 15,
      location: 'granted',
      backgroundLocation: 'granted',
    });

    const result = await refreshDutyTracking('att-day-2');
    expect(result.started).toBe(true);
    expect(dutyPingsPluginMock.startTracking).toHaveBeenCalledWith(
      expect.objectContaining({ attendanceId: 'att-day-2', token: 'tok-day-2' }),
    );
  });

  it('refreshDutyTracking stops the native worker when the server reports no open session (400)', async () => {
    isNativeMock.mockReturnValue(true);
    apiPostMock.mockRejectedValueOnce({ status: 400, message: 'No open duty session' });
    dutyPingsPluginMock.stopTracking.mockResolvedValueOnce({ running: false });

    const result = await refreshDutyTracking('att-old');
    expect(result.started).toBe(false);
    expect(result.reason).toBe('no-session');
    expect(dutyPingsPluginMock.stopTracking).toHaveBeenCalledTimes(1);
  });

  it('workdaySessionManager flags lookupFailed=true on network error so MainLayout does not stop GPS', async () => {
    apiGetMock.mockRejectedValueOnce(new Error('Network offline'));
    const result = await workdaySessionManager.reconcileOpenSessions('profile-1');
    expect(result.active).toBeUndefined();
    expect(result.lookupFailed).toBe(true);
  });

  it('DutyTrackingNotice surfaces lastError and shows Retry + runs worker immediately when stale', async () => {
    vi.useFakeTimers();
    isNativeMock.mockReturnValue(true);
    const staleStatus = {
      running: true,
      attendanceId: 'att-1',
      pending: 1,
      lastPingAt: Date.now() - 45 * 60 * 1000,
      lastPingText: '09:00',
      lastError: 'No fresh GPS fix yet — will retry in 15 minutes',
      intervalMinutes: 15,
      location: 'granted',
      backgroundLocation: 'granted',
    };
    dutyPingsPluginMock.getStatus.mockResolvedValue(staleStatus);
    apiPostMock.mockResolvedValue({ token: 'tok-1', attendanceId: 'att-1', intervalSeconds: 900 });
    dutyPingsPluginMock.startTracking.mockResolvedValue(staleStatus);
    dutyPingsPluginMock.runNow.mockResolvedValue({ enqueued: true });

    render(<DutyTrackingNotice active={true} />);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(8500); });

    expect(screen.getByText('Duty GPS has not logged recently')).toBeInTheDocument();
    expect(screen.getByText('No fresh GPS fix yet — will retry in 15 minutes')).toBeInTheDocument();
    const retryBtn = screen.getByRole('button', { name: 'Retry' });
    await act(async () => {
      fireEvent.click(retryBtn);
      await Promise.resolve();
    });
    expect(dutyPingsPluginMock.runNow).toHaveBeenCalledWith({ force: true, delaySeconds: 0 });
  });

  it('DutyTrackingNotice warns mobile web browser users that browser GPS pauses when closed', () => {
    isNativeMock.mockReturnValue(false);
    setUserAgent('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36');
    render(<DutyTrackingNotice active={true} />);
    expect(screen.getByText('Browser GPS pauses when this tab is closed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Log GPS now/i })).toBeInTheDocument();
  });

  it('LocationTrail keeps bare YYYY-MM-DD dates intact and renders worded address + Google Maps link', async () => {
    apiGetMock.mockResolvedValueOnce({
      data: [
        {
          id: 'p1',
          latitude: 8.24584,
          longitude: 77.43243,
          accuracy: 8,
          address: 'Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu, 629002, India',
          captured_at: '2026-12-10T16:11:50.000Z',
        },
      ],
    });
    render(<LocationTrail employeeId="emp-1" date="2026-12-10" />);
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenCalledWith('/api/pings?employeeId=emp-1&date=2026-12-10'),
    );
    expect(
      await screen.findByText('Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu, 629002, India'),
    ).toBeInTheDocument();
    const mapLink = screen.getByRole('link', { name: 'Open ping location in Google Maps' });
    expect(mapLink).toHaveAttribute('href', 'https://www.google.com/maps?q=8.24584,77.43243');
  });
});
