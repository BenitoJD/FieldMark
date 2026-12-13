import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { queryMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
}));

vi.mock('./db', () => ({
  query: (...args: any[]) => queryMock(...args),
}));

import {
  _resetGeocodeCachesForTest,
  cellKey,
  formatPingAddress,
  hydratePingAddresses,
  matchOfficeGeofence,
} from './geocode';

describe('reverse geocoding and address hydration', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    _resetGeocodeCachesForTest();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('matches a configured office geofence within radius and ignores distant points', () => {
    const offices = [
      { name: 'JACOB DESIGN STUDIO', lat: 8.173875, lng: 77.430498, radius: 500 },
    ];
    expect(matchOfficeGeofence(8.17369, 77.43049, offices)).toBe('JACOB DESIGN STUDIO');
    expect(matchOfficeGeofence(8.24584, 77.43243, offices)).toBeNull();
  });

  it('combines office name and street address cleanly without duplicating prefix', () => {
    expect(formatPingAddress('JACOB DESIGN STUDIO', 'Chidambara Nagar, Nagercoil')).toBe(
      'JACOB DESIGN STUDIO · Chidambara Nagar, Nagercoil',
    );
    expect(formatPingAddress('JACOB DESIGN STUDIO', 'JACOB DESIGN STUDIO · Chidambara Nagar')).toBe(
      'JACOB DESIGN STUDIO · Chidambara Nagar',
    );
    expect(formatPingAddress(null, 'Navalkadu, Thovalai, Kanniyakumari')).toBe(
      'Navalkadu, Thovalai, Kanniyakumari',
    );
    expect(formatPingAddress('JACOB DESIGN STUDIO', null)).toBe('JACOB DESIGN STUDIO');
  });

  it('collapses nearby stationary pings onto a single Nominatim call and persists all ids', async () => {
    // 1. loadOrgOffices -> no office at Navalkadu
    // 2. findNearbyStoredAddress -> empty
    // 3. persistAddress -> ok
    queryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("key = 'app_config'")) {
        return {
          rows: [{
            value: JSON.stringify({
              officeLocations: [{ name: 'JACOB DESIGN STUDIO', lat: 8.173875, lng: 77.430498, radius: 500 }],
            }),
          }],
        };
      }
      return { rows: [] };
    });

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        display_name: 'Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu, 629002, India',
      }),
    }));
    globalThis.fetch = fetchMock as any;

    // Same ~55 m cell as the production screenshot (21:26, 21:41, 22:37)
    expect(cellKey(8.24584, 77.43243)).toBe(cellKey(8.24576, 77.43244));
    const hydrated = await hydratePingAddresses(
      'org-1',
      [
        { id: 'p1', latitude: 8.24584, longitude: 77.43243, address: null },
        { id: 'p2', latitude: 8.24576, longitude: 77.43244, address: null },
      ],
      { maxInlineExternal: 3, inlineTimeoutMs: 3000 },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(hydrated.get('p1')).toBe('Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu, 629002, India');
    expect(hydrated.get('p2')).toBe('Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu, 629002, India');
    const updateCall = queryMock.mock.calls.find(([sql]: any[]) =>
      String(sql).includes('update location_pings set address'),
    );
    expect(updateCall).toBeTruthy();
    expect(updateCall?.[1]?.[1]).toEqual(['p1', 'p2']);
  });

  it('reuses a nearby stored DB address with zero external Nominatim requests', async () => {
    queryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("key = 'app_config'")) {
        return {
          rows: [{
            value: JSON.stringify({
              officeLocations: [{ name: 'JACOB DESIGN STUDIO', lat: 8.173875, lng: 77.430498, radius: 500 }],
            }),
          }],
        };
      }
      if (sql.includes('from location_pings')) {
        return {
          rows: [{ address: "Chidambara Nagar, Chettikulam, Nagercoil, Tamil Nadu, 629001, India" }],
        };
      }
      return { rows: [] };
    });

    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;

    const hydrated = await hydratePingAddresses(
      'org-1',
      [{ id: 'p3', latitude: 8.17369, longitude: 77.43049, address: null }],
      { maxInlineExternal: 3, inlineTimeoutMs: 3000 },
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(hydrated.get('p3')).toBe(
      'JACOB DESIGN STUDIO · Chidambara Nagar, Chettikulam, Nagercoil, Tamil Nadu, 629001, India',
    );
  });
});
