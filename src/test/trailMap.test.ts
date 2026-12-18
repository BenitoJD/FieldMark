import { describe, expect, it } from 'vitest';
import { TRAIL_TILE_OPTIONS, TRAIL_TILE_URL } from '../components/attendance/TrailMap';

describe('TrailMap tile layer', () => {
  it('uses the canonical OpenStreetMap standard tile URL', () => {
    expect(TRAIL_TILE_URL).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  });

  it('sends an origin referrer so OSM does not reject the tile requests', () => {
    expect(TRAIL_TILE_OPTIONS.referrerPolicy).toBe('strict-origin-when-cross-origin');
  });
});
