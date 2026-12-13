import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { apiGetMock, apiPostMock, apiPatchMock, getTokensMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
  apiPatchMock: vi.fn(),
  // Return type includes null so the sign-out case can be simulated.
  getTokensMock: vi.fn((): { accessToken: string; refreshToken: string } | null => ({
    accessToken: 'token',
    refreshToken: 'refresh',
  })),
}));

vi.mock('../services/api', () => ({
  api: {
    get: (...a: any[]) => apiGetMock(...a),
    post: (...a: any[]) => apiPostMock(...a),
    patch: (...a: any[]) => apiPatchMock(...a),
    del: vi.fn(),
    put: vi.fn(),
  },
  apiFetch: vi.fn(),
  getTokens: getTokensMock,
  setTokens: vi.fn(),
  clearTokens: vi.fn(),
  getApiBaseUrl: () => "https://hr.example.com",
  getAttendancePhotoUrls: vi.fn(async () => ({})),
  buildUserFromProfile: (p: any) => p,
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) { super(message); this.status = status; }
  },
}));

import { attendanceService } from '../services/attendance.service';
import { orgWallClockToISO, hmInTimeZone, setOrgTimeZone } from '../utils/date';
import { matchOfficeFence } from '../hooks/attendance/useGeoLocation';
import { workdaySessionManager } from '../services/workday/workdaySessionManager';
import { consolidateAttendance } from '../utils/attendanceUtils';

const attendanceRow = (over: Record<string, any> = {}) => ({
  id: "att-1",
  profile_id: "profile-1",
  employee_id: "profile-1",
  employee_name: "Employee",
  date: "2026-12-13",
  check_in: "2026-12-13T04:05:00.000Z",
  check_out: null,
  status: "PRESENT" as const,
  location: "JACOB DESIGN STUDIO",
  latitude: 8.17,
  longitude: 77.43,
  remarks: "",
  ...over,
});

describe('full-application audit fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    attendanceService.clearCache();
  });

  afterEach(() => {
    setOrgTimeZone(null);
  });

  it('attendance cache key separates rows and selfie-url shape', async () => {
    apiGetMock.mockResolvedValue({ data: [attendanceRow()] });
    await attendanceService.getAttendance({ since: "2026-12-01", maxRows: 500, skipSelfieUrls: false });
    await attendanceService.getAttendance({ since: "2026-12-01", maxRows: 10000, skipSelfieUrls: true });
    // Two different fetch shapes must not share one cached entry.
    expect(apiGetMock).toHaveBeenCalledTimes(2);
    const urls = apiGetMock.mock.calls.map(([u]: any[]) => String(u));
    expect(urls.some(u => u.includes("maxRows=500") && u.includes("selfieUrls=1"))).toBe(true);
    expect(urls.some(u => u.includes("maxRows=10000") && !u.includes("selfieUrls=1"))).toBe(true);
  });

  it('rethrows a server outage instead of pretending there are no records', async () => {
    apiGetMock.mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }));
    await expect(attendanceService.getAttendance({ since: "2026-12-01" })).rejects.toThrow();
    // A deliberate role-scope 403 is a legitimate empty result.
    apiGetMock.mockRejectedValueOnce(Object.assign(new Error("forbidden"), { status: 403 }));
    await expect(attendanceService.getAttendance({ since: "2026-12-02" })).resolves.toEqual([]);
  });

  it('converts organization wall-clock times to the correct UTC instant', () => {
    setOrgTimeZone("Asia/Kolkata");
    expect(orgWallClockToISO("2026-12-13", "09:15:00")).toBe("2026-12-13T03:45:00.000Z");
    setOrgTimeZone("America/New_York");
    expect(orgWallClockToISO("2026-01-05", "09:15:00")).toBe("2026-01-05T14:15:00.000Z");
    setOrgTimeZone("Asia/Kolkata");
    expect(hmInTimeZone(new Date("2026-12-13T03:45:00.000Z"), "Asia/Kolkata")).toBe("09:15");
  });

  it('honours the configured geofence radius instead of a fixed ~550 m box', () => {
    const fences = [
      { name: "JACOB DESIGN STUDIO", lat: 8.173875, lng: 77.430498, radius: 500 },
      { name: "Factory Zone", lat: 8.24584, lng: 77.43243, radius: 2000 },
    ];
    // ~1.1 km from the factory centre: inside its 2 km fence (old box said no).
    expect(matchOfficeFence(8.25584, 77.43243, fences)).toBe("Factory Zone");
    // ~1.1 km from the office: outside its 500 m fence.
    expect(matchOfficeFence(8.183875, 77.430498, fences)).toBeNull();
    expect(matchOfficeFence(8.17369, 77.43049, fences)).toBe("JACOB DESIGN STUDIO");
  });

  it('never treats a manual ABSENT row as an open work session', async () => {
    const today = new Date().toLocaleDateString("en-CA");
    apiGetMock.mockResolvedValue({
      data: [attendanceRow({ id: "absent-1", date: today, check_in: null, status: "ABSENT" })],
    });
    const result = await workdaySessionManager.reconcileOpenSessions("profile-1");
    expect(result.active).toBeUndefined();
  });

  it('returns a real open session and single-flights concurrent reconciles', async () => {
    const today = new Date().toLocaleDateString("en-CA");
    apiGetMock.mockResolvedValue({ data: [attendanceRow({ date: today })] });
    const [a, b] = await Promise.all([
      workdaySessionManager.reconcileOpenSessions("profile-1"),
      workdaySessionManager.reconcileOpenSessions("profile-1"),
    ]);
    expect(a.active?.id).toBe("att-1");
    expect(b.active?.id).toBe("att-1");
    // One shared fetch instead of two concurrent /api/attendance/open calls.
    expect(apiGetMock).toHaveBeenCalledTimes(1);
  });

  it('never calls the API for a session after sign-out cleared the tokens', async () => {
    apiGetMock.mockReset();
    getTokensMock.mockReturnValueOnce(null);
    const result = await workdaySessionManager.reconcileOpenSessions("profile-1");
    expect(result.lookupFailed).toBe(true);
    expect(apiGetMock).not.toHaveBeenCalled();
  });

  it('marks a split shift so the merged day cannot be written onto one row', () => {
    const day = "2026-12-13";
    const base = {
      profileId: "profile-1",
      employeeId: "GW-1001",
      employeeName: "Employee",
      date: day,
      status: "PRESENT" as const,
      location: { lat: 8.17, lng: 77.43, address: "JACOB DESIGN STUDIO" },
      remarks: "",
    };
    const merged = consolidateAttendance([
      { ...base, id: "s1", checkIn: "09:00", checkOut: "13:00" },
      { ...base, id: "s2", checkIn: "14:00", checkOut: "21:00" },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].sessionCount).toBe(2);
    expect(merged[0].checkIn).toBe("09:00");
    expect(merged[0].checkOut).toBe("21:00");
    expect(merged[0].id).toBe("s2");
  });
});