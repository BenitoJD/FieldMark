import { describe, it, expect } from 'vitest';
import { csvCell } from '@/utils/csv';

describe('csvCell', () => {
  it('quotes values and escapes embedded quotes', () => {
    expect(csvCell('he said "hi", twice')).toBe('"he said ""hi"", twice"');
  });

  it('neutralizes spreadsheet formula injection', () => {
    for (const probe of [
      '=cmd|\'/C calc\'!A1',
      '=HYPERLINK("http://evil","click")',
      '+SUM(A1:A9)',
      '-2+3+cmd|\'/C calc\'!A0',
      '@SUM(1)',
      '\t=cmd',
    ]) {
      expect(csvCell(probe).startsWith('"\''), `probe: ${probe}`).toBe(true);
    }
  });

  it('passes plain values through untouched', () => {
    expect(csvCell('GW-1001')).toBe('"GW-1001"');
    expect(csvCell('Grace Wood Admin')).toBe('"Grace Wood Admin"');
    expect(csvCell(42)).toBe('"42"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(undefined)).toBe('""');
  });
});
