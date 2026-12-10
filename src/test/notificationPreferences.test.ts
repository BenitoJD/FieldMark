import { describe, expect, it } from 'vitest';
import {
  activeQuietHoursWindow, effectiveQuietHours, isMutedType, isQuietHoursNow,
  isWithinQuietHours, normalizeOrgNotificationConfig, normalizePreferences,
  normalizeQuietHours, shouldToast, toPreferencePayload, validateQuietHoursInput,
} from '../utils/notificationPreferences';

const at = (hhmm: string): Date => {
  const [h, m] = hhmm.split(':').map(Number);
  const date = new Date(2026, 11, 10, h, m, 0, 0);
  return date;
};

const prefs = (overrides: Record<string, any> = {}) => ({
  mutedTypes: [] as any[],
  quietHours: null as any,
  toasts: true,
  ...overrides,
});

const org = (overrides: Record<string, any> = {}) => ({
  quietHours: null as any,
  enabledTypes: [] as any[],
  ...overrides,
});

describe('notification preferences normalization', () => {
  it('normalizes muted types to the canonical order and dedupes', () => {
    const normalized = normalizePreferences({ mutedTypes: ['SYSTEM', 'LEAVE', 'SYSTEM', 'BOGUS'] });
    expect(normalized.mutedTypes).toEqual(['LEAVE', 'SYSTEM']);
  });

  it('defaults toasts on and quiet hours inherited when keys are missing', () => {
    expect(normalizePreferences({})).toEqual({ mutedTypes: [], quietHours: null, toasts: true });
    expect(normalizePreferences(null)).toEqual({ mutedTypes: [], quietHours: null, toasts: true });
  });

  it('keeps off and explicit windows while validating times', () => {
    expect(normalizeQuietHours(false)).toBe(false);
    expect(normalizeQuietHours(null)).toBeNull();
    expect(normalizeQuietHours({ start: '22:00', end: '07:00' })).toEqual({ start: '22:00', end: '07:00' });
    expect(normalizeQuietHours({ start: '25:99', end: 'oops' })).toEqual({ start: '22:00', end: '07:00' });
    expect(normalizeQuietHours('nonsense')).toBeNull();
  });

  it('absorbs legacy settings-row keys', () => {
    const legacy = normalizePreferences({
      mutedTypes: ['ATTENDANCE'],
      quietHoursEnabled: true,
      quietHoursStart: '21:30',
      quietHoursEnd: '06:15',
    });
    expect(legacy.quietHours).toEqual({ start: '21:30', end: '06:15' });
    expect(legacy.toasts).toBe(true);
  });

  it('normalizes org config including legacy keys and drops digest settings', () => {
    const config = normalizeOrgNotificationConfig({
      enabledTypes: ['LEAVE', 'SYSTEM', 'NOPE'],
      digestFrequency: 'DAILY',
      quietHoursEnabled: true,
      quietHoursStart: '20:00',
      quietHoursEnd: '08:00',
    });
    expect(config.enabledTypes).toEqual(['LEAVE', 'SYSTEM']);
    expect(config.quietHours).toEqual({ start: '20:00', end: '08:00' });
    expect(config).not.toHaveProperty('digestFrequency');

    const empty = normalizeOrgNotificationConfig({ enabledTypes: [] });
    expect(empty.enabledTypes).toEqual([]);
  });

  it('produces a canonical PUT payload', () => {
    expect(toPreferencePayload(prefs({
      mutedTypes: ['SYSTEM'],
      quietHours: false,
      toasts: false,
    }))).toEqual({ mutedTypes: ['SYSTEM'], quietHours: false, toasts: false });
  });

  it('flags invalid HH:MM input', () => {
    expect(validateQuietHoursInput('22:00', '07:00')).toBeNull();
    expect(validateQuietHoursInput('', '07:00')).toBeTruthy();
    expect(validateQuietHoursInput('24:00', '07:00')).toBeTruthy();
  });
});

describe('quiet hours math', () => {
  it('treats start === end as disabled', () => {
    expect(activeQuietHoursWindow({ start: '22:00', end: '22:00' })).toBeNull();
    expect(isWithinQuietHours({ start: '09:00', end: '09:00' }, at('09:00'))).toBe(false);
  });

  it('supports same-day windows', () => {
    const window = { start: '09:00', end: '17:00' };
    expect(isWithinQuietHours(window, at('08:59'))).toBe(false);
    expect(isWithinQuietHours(window, at('09:00'))).toBe(true);
    expect(isWithinQuietHours(window, at('16:59'))).toBe(true);
    expect(isWithinQuietHours(window, at('17:00'))).toBe(false);
  });

  it('supports cross-midnight windows', () => {
    const window = { start: '22:00', end: '07:00' };
    expect(isWithinQuietHours(window, at('23:30'))).toBe(true);
    expect(isWithinQuietHours(window, at('00:15'))).toBe(true);
    expect(isWithinQuietHours(window, at('06:59'))).toBe(true);
    expect(isWithinQuietHours(window, at('07:00'))).toBe(false);
    expect(isWithinQuietHours(window, at('12:00'))).toBe(false);
  });

  it('resolves inherit / custom / off against the org window', () => {
    const orgWindow = org({ quietHours: { start: '22:00', end: '07:00' } });
    expect(effectiveQuietHours(prefs(), orgWindow)).toEqual({ start: '22:00', end: '07:00' });
    expect(effectiveQuietHours(prefs({ quietHours: false }), orgWindow)).toBeNull();
    expect(effectiveQuietHours(
      prefs({ quietHours: { start: '12:00', end: '13:00' } }),
      orgWindow,
    )).toEqual({ start: '12:00', end: '13:00' });
    expect(isQuietHoursNow(prefs(), orgWindow, at('23:00'))).toBe(true);
    expect(isQuietHoursNow(prefs({ quietHours: false }), orgWindow, at('23:00'))).toBe(false);
  });
});

describe('shouldToast', () => {
  const notification = { type: 'LEAVE' as const, priority: 'NORMAL' as const };

  it('never toasts when the user disabled toasts', () => {
    expect(shouldToast(notification, prefs({ toasts: false }), org(), { now: at('12:00') })).toBe(false);
  });

  it('never toasts muted types', () => {
    expect(isMutedType('LEAVE', prefs({ mutedTypes: ['LEAVE'] }))).toBe(true);
    expect(shouldToast(notification, prefs({ mutedTypes: ['LEAVE'] }), org(), { now: at('12:00') })).toBe(false);
  });

  it('never toasts while the tab is hidden', () => {
    expect(shouldToast(notification, prefs(), org(), { hidden: true, now: at('12:00') })).toBe(false);
  });

  it('suppresses normal toasts during quiet hours but lets URGENT through', () => {
    const quietPrefs = prefs({ quietHours: { start: '22:00', end: '07:00' } });
    expect(shouldToast(notification, quietPrefs, org(), { now: at('23:00') })).toBe(false);
    expect(shouldToast({ ...notification, priority: 'URGENT' }, quietPrefs, org(), { now: at('23:00') })).toBe(true);
    // URGENT still respects muting.
    expect(shouldToast(
      { ...notification, priority: 'URGENT' },
      prefs({ mutedTypes: ['LEAVE'] }),
      org(),
      { now: at('23:00') },
    )).toBe(false);
  });

  it('prefers the server-computed silent flag', () => {
    expect(shouldToast(notification, prefs(), org(), { silent: true, now: at('12:00') })).toBe(false);
    expect(shouldToast({ ...notification, priority: 'URGENT' }, prefs(), org(), { silent: true })).toBe(true);
  });

  it('does not toast during inherited org quiet hours', () => {
    const quietOrg = org({ quietHours: { start: '22:00', end: '07:00' } });
    expect(shouldToast(notification, prefs(), quietOrg, { now: at('23:00') })).toBe(false);
    expect(shouldToast(notification, prefs(), quietOrg, { now: at('12:00') })).toBe(true);
  });
});
