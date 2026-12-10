/**
 * Unit tests for the pure notification rules (no database required).
 * Run with: npm run test:server
 */
import { describe, expect, it } from 'vitest';
import {
  buildDedupeKey,
  decodeCursor,
  encodeCursor,
  encodeCursorTimestamp,
  escapeLikePattern,
  formatNotificationDate,
  isNotificationType,
  isUuid,
  isWithinQuietHours,
  normalizeOrgConfig,
  normalizePreferences,
  parseQuietHours,
  resolveQuietHours,
  shouldSilence,
  validateActionUrl,
  validatePreferences,
  validatePriority,
  validateSearchQuery,
  validateType,
} from './notificationRules';

describe('enum validation', () => {
  it('accepts every documented type and rejects unknown ones', () => {
    for (const type of ['ANNOUNCEMENT', 'LEAVE', 'ATTENDANCE', 'REVIEW', 'SYSTEM', 'NEW_REGISTRATION', 'UPGRADE_REQUEST']) {
      expect(validateType(type)).toEqual({ ok: true, value: type });
      expect(isNotificationType(type)).toBe(true);
    }
    expect(validateType('DANGER').ok).toBe(false);
    expect(validateType(42).ok).toBe(false);
  });

  it('defaults priority to NORMAL and rejects unknown levels', () => {
    expect(validatePriority(undefined)).toEqual({ ok: true, value: 'NORMAL' });
    expect(validatePriority('URGENT')).toEqual({ ok: true, value: 'URGENT' });
    expect(validatePriority('CRITICAL').ok).toBe(false);
  });

  it('validates UUIDs', () => {
    expect(isUuid('3fad5aa7-380d-4b68-87f5-5bc7a1fe1114')).toBe(true);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid(null)).toBe(false);
  });
});

describe('action URLs', () => {
  it('accepts bare, hash and slash-prefixed internal routes', () => {
    expect(validateActionUrl('overtime')).toEqual({ ok: true, value: 'overtime' });
    expect(validateActionUrl('#/overtime')).toEqual({ ok: true, value: 'overtime' });
    expect(validateActionUrl('/announcements/')).toEqual({ ok: true, value: 'announcements' });
    expect(validateActionUrl('')).toEqual({ ok: true, value: null });
    expect(validateActionUrl(undefined)).toEqual({ ok: true, value: null });
  });

  it('rejects external, script and unknown routes', () => {
    expect(validateActionUrl('javascript:alert(1)').ok).toBe(false);
    expect(validateActionUrl('https://evil.example').ok).toBe(false);
    expect(validateActionUrl('//evil.example').ok).toBe(false);
    expect(validateActionUrl('dashboard?x=1').ok).toBe(false);
    expect(validateActionUrl('admin/secret').ok).toBe(false);
  });

  it('caps the length', () => {
    expect(validateActionUrl('a'.repeat(201)).ok).toBe(false);
  });
});

describe('quiet hours parsing', () => {
  it('parses null, false and HH:MM windows', () => {
    expect(parseQuietHours(null)).toEqual({ ok: true, value: null });
    expect(parseQuietHours(false)).toEqual({ ok: true, value: false });
    expect(parseQuietHours({ start: '22:00', end: '07:00' }))
      .toEqual({ ok: true, value: { start: '22:00', end: '07:00' } });
  });

  it('rejects malformed times and non-objects', () => {
    expect(parseQuietHours({ start: '24:00', end: '07:00' }).ok).toBe(false);
    expect(parseQuietHours({ start: '9:00', end: '07:00' }).ok).toBe(false);
    expect(parseQuietHours('22:00-07:00').ok).toBe(false);
  });
});

describe('user preferences', () => {
  it('normalises valid preferences and drops legacy keys', () => {
    const { prefs, errors } = validatePreferences({
      mutedTypes: ['LEAVE', 'LEAVE', 'ATTENDANCE'],
      quietHours: { start: '22:00', end: '07:00' },
      toasts: false,
      emailDigestFrequency: 'DAILY',
    });
    expect(errors).toEqual([]);
    expect(prefs).toEqual({
      mutedTypes: ['LEAVE', 'ATTENDANCE'],
      quietHours: { start: '22:00', end: '07:00' },
      toasts: false,
    });
    expect(prefs).not.toHaveProperty('emailDigestFrequency');
  });

  it('reports strict errors for invalid values', () => {
    const { errors } = validatePreferences({ mutedTypes: ['NOPE'], toasts: 'yes' }, { strict: true });
    expect(errors.length).toBe(2);
    expect(validatePreferences({ quietHours: { start: '99:99', end: '07:00' } }).errors.length).toBe(1);
  });

  it('is tolerant on read (invalid stored values fall back)', () => {
    expect(normalizePreferences({ mutedTypes: 'LEAVE', toasts: 1 })).toEqual({
      mutedTypes: [], quietHours: null, toasts: true,
    });
    expect(normalizePreferences(null)).toEqual({ mutedTypes: [], quietHours: null, toasts: true });
  });

  it('resolves org defaults, overrides and off', () => {
    const org = normalizeOrgConfig({ quietHours: { start: '22:00', end: '07:00' } });
    expect(resolveQuietHours(normalizePreferences({}), org)).toEqual({ start: '22:00', end: '07:00' });
    expect(resolveQuietHours(normalizePreferences({ quietHours: false }), org)).toBeNull();
    expect(resolveQuietHours(
      normalizePreferences({ quietHours: { start: '01:00', end: '02:00' } }), org,
    )).toEqual({ start: '01:00', end: '02:00' });
  });
});

describe('org notification config', () => {
  it('falls back to defaults when the value is missing', () => {
    const config = normalizeOrgConfig(null);
    expect(config.enabledTypes).toEqual(['ANNOUNCEMENT', 'LEAVE', 'ATTENDANCE', 'REVIEW', 'SYSTEM']);
    expect(config.quietHours).toBeNull();
  });

  it('keeps an explicit empty list (all automatic types off)', () => {
    expect(normalizeOrgConfig({ enabledTypes: [] }).enabledTypes).toEqual([]);
  });

  it('drops invalid/legacy keys', () => {
    const config = normalizeOrgConfig({
      enabledTypes: ['LEAVE', 'BOGUS', 'LEAVE'],
      digestFrequency: 'WEEKLY',
      quietHoursEnabled: true,
      quietHoursStart: '22:00',
    });
    expect(config.enabledTypes).toEqual(['LEAVE']);
    expect(config.quietHours).toBeNull();
  });
});

describe('quiet hours math', () => {
  const day = { start: '09:00', end: '17:00' };
  const night = { start: '22:00', end: '07:00' };

  it('handles same-day windows with inclusive start and exclusive end', () => {
    expect(isWithinQuietHours(day, 9 * 60)).toBe(true);
    expect(isWithinQuietHours(day, 12 * 60)).toBe(true);
    expect(isWithinQuietHours(day, 17 * 60)).toBe(false);
    expect(isWithinQuietHours(day, 8 * 60 + 59)).toBe(false);
  });

  it('handles windows crossing midnight', () => {
    expect(isWithinQuietHours(night, 23 * 60)).toBe(true);
    expect(isWithinQuietHours(night, 3 * 60)).toBe(true);
    expect(isWithinQuietHours(night, 12 * 60)).toBe(false);
    expect(isWithinQuietHours(night, 22 * 60)).toBe(true);
    expect(isWithinQuietHours(night, 7 * 60)).toBe(false);
  });

  it('treats start === end as disabled and normalises out-of-range minutes', () => {
    expect(isWithinQuietHours({ start: '22:00', end: '22:00' }, 22 * 60)).toBe(false);
    // Out-of-range wall-clock minutes are normalised into a day (00:30 / 23:30).
    expect(isWithinQuietHours(night, 24 * 60 + 30)).toBe(true);
    expect(isWithinQuietHours(night, -30)).toBe(true);
    expect(isWithinQuietHours(null, 300)).toBe(false);
  });

  it('never silences URGENT notifications', () => {
    expect(shouldSilence('URGENT', night, 23 * 60)).toBe(false);
    expect(shouldSilence('NORMAL', night, 23 * 60)).toBe(true);
    expect(shouldSilence('HIGH', night, 12 * 60)).toBe(false);
  });
});

describe('search + cursor', () => {
  it('escapes LIKE wildcards and the escape character', () => {
    expect(escapeLikePattern('100%')).toBe('100\\%');
    expect(escapeLikePattern('a_b')).toBe('a\\_b');
    // A literal backslash is itself escaped (one character becomes two).
    expect(escapeLikePattern('c:\\d')).toBe('c:\\\\d');
  });

  it('validates search queries', () => {
    expect(validateSearchQuery(' leave ')).toEqual({ ok: true, value: 'leave' });
    expect(validateSearchQuery('')).toEqual({ ok: true, value: null });
    expect(validateSearchQuery('x'.repeat(101)).ok).toBe(false);
    expect(validateSearchQuery(7).ok).toBe(false);
  });

  it('round-trips a cursor and rejects tampered values', () => {
    const id = '3fad5aa7-380d-4b68-87f5-5bc7a1fe1114';
    const created = '2026-06-01T10:20:30.000Z';
    const cursor = encodeCursor(created, id);
    expect(cursor).not.toContain('|');
    expect(decodeCursor(cursor)).toEqual({ createdAt: created, id });
    expect(decodeCursor('bogus')).toBeNull();
    expect(decodeCursor(cursor.slice(0, -2) + 'zz')).toBeNull(); // corrupted payload fails the iso/uuid check
    expect(decodeCursor(null)).toBeNull();
    expect(decodeCursor(12)).toBeNull();
  });

  it('encodes DB-precision (microsecond) timestamps without truncation', () => {
    const createdAt = '2026-12-09T20:17:24.154167Z';
    const id = '3fad5aa7-380d-4b68-87f5-5bc7a1fe1114';
    const cursor = encodeCursorTimestamp(createdAt, id);
    expect(Buffer.from(cursor, 'base64url').toString('utf8')).toBe(createdAt + '|' + id);
    expect(decodeCursor(cursor)).toEqual({ createdAt, id });
  });

  it('rejects a cursor whose payload is not a uuid/iso pair', () => {
    const bad = Buffer.from('not-a-date|not-a-uuid').toString('base64url');
    expect(decodeCursor(bad)).toBeNull();
  });
});

describe('dedupe keys', () => {
  it('joins clean parts and truncates', () => {
    expect(buildDedupeKey('overtime-pending', 'abc', 3)).toBe('overtime-pending:abc:3');
    expect(buildDedupeKey('x', null, '', undefined)).toBe('x');
    expect(buildDedupeKey(null)).toBeNull();
    expect(buildDedupeKey('a'.repeat(300))!.length).toBe(200);
  });
});

describe('formatting', () => {
  it('formats notification dates in UTC', () => {
    expect(formatNotificationDate('2026-06-01')).toBe('1 Jun 2026');
    expect(formatNotificationDate('nope')).toBe('nope');
  });
});
