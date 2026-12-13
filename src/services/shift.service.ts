
import { todayYMD } from '../utils/date';
import { api } from './api';
import { apiClient } from './api.client';
import { Shift, ShiftOverride } from '../types';

let cachedShifts: Shift[] | null = null;
let cachedOverrides: ShiftOverride[] | null = null;

// The DB uses snake_case; the app model uses camelCase.
const mapShift = (r: any): Shift => ({
  id: r.id,
  name: r.name,
  startTime: r.start_time,
  endTime: r.end_time,
  lateGracePeriod: r.late_grace_period,
  earlyOutGracePeriod: r.early_out_grace_period,
  earliestCheckIn: r.earliest_check_in,
  autoSessionCloseTime: r.auto_session_close_time,
  workingDays: r.working_days,
  isDefault: r.is_default,
});

export const shiftService = {
  clearCache() {
    cachedShifts = null;
    cachedOverrides = null;
  },

  async getShifts(): Promise<Shift[]> {
    if (cachedShifts) return cachedShifts;
    try {
      const { data } = await api.get<{ data: any[] }>('/api/shifts');
      cachedShifts = (data ?? []).map(mapShift);
      return cachedShifts;
    } catch (e: any) {
      console.error('[ShiftService] Failed to fetch shifts:', e?.message || e);
      return [];
    }
  },

  async createShift(shift: Partial<Shift>): Promise<Shift> {
    if (shift.isDefault) await this.clearOtherDefaults();

    const payload = {
      name: shift.name,
      start_time: shift.startTime,
      end_time: shift.endTime,
      late_grace_period: shift.lateGracePeriod ?? 15,
      early_out_grace_period: shift.earlyOutGracePeriod ?? 15,
      earliest_check_in: shift.earliestCheckIn ?? '06:00',
      auto_session_close_time: shift.autoSessionCloseTime ?? '23:59',
      working_days: shift.workingDays ?? ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Sunday'],
      is_default: shift.isDefault ?? false,
    };

    const { data } = await api.post<{ data: any }>('/api/shifts', payload);
    this.clearCache();
    apiClient.notify();
    return mapShift(data);
  },

  async updateShift(id: string, shift: Partial<Shift>): Promise<void> {
    const payload: any = {};
    if (shift.name !== undefined)                payload.name = shift.name;
    if (shift.startTime !== undefined)           payload.start_time = shift.startTime;
    if (shift.endTime !== undefined)             payload.end_time = shift.endTime;
    if (shift.lateGracePeriod !== undefined)     payload.late_grace_period = shift.lateGracePeriod;
    if (shift.earlyOutGracePeriod !== undefined) payload.early_out_grace_period = shift.earlyOutGracePeriod;
    if (shift.earliestCheckIn !== undefined)     payload.earliest_check_in = shift.earliestCheckIn;
    if (shift.autoSessionCloseTime !== undefined) payload.auto_session_close_time = shift.autoSessionCloseTime;
    if (shift.workingDays !== undefined)         payload.working_days = shift.workingDays;
    if (shift.isDefault !== undefined)           payload.is_default = shift.isDefault;

    if (payload.is_default) await this.clearOtherDefaults(id);

    await api.patch(`/api/shifts/${id}`, payload);
    this.clearCache();
    apiClient.notify();
  },

  async deleteShift(id: string): Promise<void> {
    await api.del(`/api/shifts/${id}`);
    this.clearCache();
    apiClient.notify();
    await this.ensureDefaultShift();
  },

  async clearOtherDefaults(exceptId?: string): Promise<void> {
    try {
      const { data } = await api.get<{ data: any[] }>('/api/shifts');
      for (const s of data ?? []) {
        if (s.is_default && s.id !== exceptId) {
          await api.patch(`/api/shifts/${s.id}`, { is_default: false });
        }
      }
    } catch (e: any) {
      console.error('[ShiftService] Failed to clear other defaults:', e?.message || e);
    }
  },

  async ensureDefaultShift(): Promise<void> {
    try {
      const shifts = await this.getShifts();
      if (shifts.length === 0) return;
      if (shifts.some(s => s.isDefault)) return;
      await api.patch(`/api/shifts/${shifts[0].id}`, { is_default: true });
      this.clearCache();
    } catch (e: any) {
      console.error('[ShiftService] Failed to ensure default shift:', e?.message || e);
    }
  },

  /**
   * Temporary shift overrides are organization settings, not session state:
   * they used to live in a module variable, so every "Created successfully."
   * toast was followed by silent loss on reload and the leave/attendance day
   * maths never saw a scheduled shift change.
   */
  async getShiftOverrides(): Promise<ShiftOverride[]> {
    if (cachedOverrides) return cachedOverrides;
    try {
      const res = await api.get<{ value: string | null }>('/api/settings/shift_overrides');
      const parsed = res?.value ? JSON.parse(res.value) : [];
      cachedOverrides = Array.isArray(parsed) ? (parsed as ShiftOverride[]) : [];
    } catch (e: any) {
      console.warn('[ShiftService] Failed to load shift overrides:', e?.message || e);
      cachedOverrides = [];
    }
    return cachedOverrides;
  },

  async setShiftOverrides(overrides: ShiftOverride[]) {
    cachedOverrides = overrides;
    await api.put('/api/settings/shift_overrides', { value: overrides });
    apiClient.notify();
  },

  async resolveShiftForEmployee(
    employeeId: string,
    employeeShiftId: string | undefined,
    date?: string
  ): Promise<Shift | null> {
    const shifts = await this.getShifts();
    if (shifts.length === 0) return null;
    const targetDate = date || todayYMD();

    // 1. Overrides
    const overrides = await this.getShiftOverrides();
    const activeOverride = overrides.find(
      o => o.employeeId === employeeId && targetDate >= o.startDate && targetDate <= o.endDate
    );
    if (activeOverride) {
      const overrideShift = shifts.find(s => s.id === activeOverride.shiftId);
      if (overrideShift) return overrideShift;
    }

    // 2. Employee assignment
    if (employeeShiftId) {
      const assignedShift = shifts.find(s => s.id === employeeShiftId);
      if (assignedShift) return assignedShift;
    }

    // 3. Default
    return shifts.find(s => s.isDefault) || null;
  },
};
