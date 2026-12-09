import { describe, expect, it } from 'vitest';
import { calculatePunctuality } from '../utils/attendanceUtils';

describe('calculatePunctuality', () => {
  it('keeps a punch before the shift and inside grace present', () => {
    expect(calculatePunctuality('08:45', '09:15', 15)).toBe('PRESENT');
    expect(calculatePunctuality('09:30', '09:15', 15)).toBe('PRESENT');
  });

  it('marks a punch after shift start + grace as late', () => {
    expect(calculatePunctuality('09:31', '09:15', 15)).toBe('LATE');
    expect(calculatePunctuality('16:00', '09:15', 15)).toBe('LATE');
  });

  it('supports a zero grace window', () => {
    expect(calculatePunctuality('09:15', '09:15', 0)).toBe('PRESENT');
    expect(calculatePunctuality('09:16', '09:15', 0)).toBe('LATE');
  });

  it('falls back to present when either time is missing', () => {
    expect(calculatePunctuality('', '09:15', 15)).toBe('PRESENT');
    expect(calculatePunctuality('09:45', '', 15)).toBe('PRESENT');
  });

  it('uses minute precision across an hour boundary', () => {
    expect(calculatePunctuality('10:00', '09:45', 15)).toBe('PRESENT');
    expect(calculatePunctuality('10:00', '09:44', 15)).toBe('LATE');
  });
});
