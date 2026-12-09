import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OVERTIME_POLICY,
  computeOvertimeMinutes,
  formatOvertimeMinutes,
  isAutoClosedRemarks,
  resolveOvertimePolicy,
} from '../../server/src/overtime';

const policy = { ...DEFAULT_OVERTIME_POLICY };

const session = (checkIn: string, checkOut: string, shiftMinutes = 540, overrides = {}) =>
  computeOvertimeMinutes({
    checkIn,
    checkOut,
    shiftMinutes,
    policy: { ...policy, ...overrides },
  });

describe('computeOvertimeMinutes', () => {
  it('counts time beyond a nine-hour shift once the minimum is cleared', () => {
    expect(session('2026-06-01T09:00:00Z', '2026-06-01T18:30:00Z')).toBe(30);
  });

  it('ignores extra time below the minimum threshold', () => {
    expect(session('2026-06-01T09:00:00Z', '2026-06-01T18:20:00Z')).toBe(0);
  });

  it('applies the grace period before the minimum check', () => {
    expect(session('2026-06-01T09:00:00Z', '2026-06-01T18:35:00Z', 540, { graceMinutes: 10 })).toBe(0);
    expect(session('2026-06-01T09:00:00Z', '2026-06-01T18:35:00Z', 540, { graceMinutes: 5 })).toBe(30);
  });

  it('rounds counted overtime down to the configured step', () => {
    expect(session('2026-06-01T09:00:00Z', '2026-06-01T18:50:00Z', 540, {
      minimumMinutes: 0,
      roundingMinutes: 15,
    })).toBe(45);
  });

  it('caps overtime per session (0 means no cap)', () => {
    expect(session('2026-06-01T09:00:00Z', '2026-06-01T21:00:00Z', 540, {
      minimumMinutes: 0,
      maxMinutesPerDay: 60,
    })).toBe(60);
    expect(session('2026-06-01T09:00:00Z', '2026-06-01T21:00:00Z', 540, {
      minimumMinutes: 0,
      maxMinutesPerDay: 0,
    })).toBe(180);
  });

  it('returns zero when the policy is disabled', () => {
    expect(session('2026-06-01T09:00:00Z', '2026-06-01T21:00:00Z', 540, { enabled: false })).toBe(0);
  });

  it('excludes sessions closed by the auto-close cron', () => {
    expect(computeOvertimeMinutes({
      checkIn: '2026-06-01T09:00:00Z',
      checkOut: '2026-06-01T23:59:00Z',
      shiftMinutes: 540,
      remarks: 'forgot to check out [System: Auto-Closed]',
      policy,
    })).toBe(0);
    expect(computeOvertimeMinutes({
      checkIn: '2026-06-01T09:00:00Z',
      checkOut: '2026-06-01T23:59:00Z',
      shiftMinutes: 540,
      remarks: '[System: Max Time Reached]',
      policy,
    })).toBe(0);
  });

  it('requires the full shift length first when the employee arrives late', () => {
    // 9-hour shift, arrives at 11:00: 20:00 is exactly 9 hours -> no overtime.
    expect(session('2026-06-01T11:00:00Z', '2026-06-01T20:00:00Z')).toBe(0);
    // 20:30 is 9h 30m -> 30 minutes.
    expect(session('2026-06-01T11:00:00Z', '2026-06-01T20:30:00Z')).toBe(30);
    // 21:00 is 10 hours -> 60 minutes.
    expect(session('2026-06-01T11:00:00Z', '2026-06-01T21:00:00Z')).toBe(60);
  });

  it('handles overnight shifts through the shift length, not the clock', () => {
    // 22:00 -> 06:45 next day on an eight-hour shift = 45 minutes over.
    expect(session('2026-06-01T22:00:00Z', '2026-06-02T06:45:00Z', 480)).toBe(45);
  });

  it('returns zero for incomplete, unassigned or inverted sessions', () => {
    expect(computeOvertimeMinutes({ checkIn: null, checkOut: null, shiftMinutes: 540, policy })).toBe(0);
    expect(computeOvertimeMinutes({
      checkIn: '2026-06-01T09:00:00Z',
      checkOut: '2026-06-01T18:30:00Z',
      shiftMinutes: 0,
      policy,
    })).toBe(0);
    expect(session('2026-06-01T18:30:00Z', '2026-06-01T09:00:00Z')).toBe(0);
  });

  it('returns zero at exactly the scheduled shift length', () => {
    expect(session('2026-06-01T09:00:00Z', '2026-06-01T18:00:00Z')).toBe(0);
  });
});

describe('resolveOvertimePolicy', () => {
  it('defaults to tracking enabled with sensible thresholds', () => {
    expect(resolveOvertimePolicy(null)).toEqual(DEFAULT_OVERTIME_POLICY);
    expect(resolveOvertimePolicy('not json').enabled).toBe(true);
  });

  it('reads a JSON string config (the settings row shape)', () => {
    const resolved = resolveOvertimePolicy(JSON.stringify({
      overtimeEnabled: false,
      overtimeMinimumMinutes: 45,
      overtimeGraceMinutes: 5,
      overtimeRoundingMinutes: 10,
      overtimeMaxMinutesPerDay: 120,
    }));
    expect(resolved).toEqual({
      enabled: false,
      minimumMinutes: 45,
      graceMinutes: 5,
      roundingMinutes: 10,
      maxMinutesPerDay: 120,
    });
  });

  it('clamps out-of-range and malformed values', () => {
    const resolved = resolveOvertimePolicy({
      overtimeMinimumMinutes: -20,
      overtimeGraceMinutes: 'abc',
      overtimeRoundingMinutes: 9999,
      overtimeMaxMinutesPerDay: 2.9,
    });
    expect(resolved.minimumMinutes).toBe(0);
    expect(resolved.graceMinutes).toBe(DEFAULT_OVERTIME_POLICY.graceMinutes);
    expect(resolved.roundingMinutes).toBe(1440);
    expect(resolved.maxMinutesPerDay).toBe(2);
  });
});

describe('formatOvertimeMinutes', () => {
  it('formats durations for notification copy', () => {
    expect(formatOvertimeMinutes(0)).toBe('0m');
    expect(formatOvertimeMinutes(45)).toBe('45m');
    expect(formatOvertimeMinutes(60)).toBe('1h');
    expect(formatOvertimeMinutes(90)).toBe('1h 30m');
    expect(formatOvertimeMinutes(-5)).toBe('0m');
  });
});

describe('isAutoClosedRemarks', () => {
  it('detects both cron markers only', () => {
    expect(isAutoClosedRemarks('[System: Auto-Closed]')).toBe(true);
    expect(isAutoClosedRemarks('[System: Max Time Reached]')).toBe(true);
    expect(isAutoClosedRemarks('normal notes')).toBe(false);
    expect(isAutoClosedRemarks(null)).toBe(false);
  });
});
