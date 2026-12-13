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
  normalisePlaceLabel,
  scorePlaceLabel,
} from './geocode';

describe('reverse geocoding and address hydration', () => {
  const origFetch = globalThis.fetch;

  /** Route fetch mocks by provider host. */
  const mockProviders = (map: {
    arcgis?: any;
    photon?: any;
    nominatim?: any;
    bigdatacloud?: any;
  }) => {
    const fn = vi.fn(async (url: any) => {
      const u = String(url);
      let body: any = null;
      if (u.includes("arcgis.com")) body = map.arcgis ?? null;
      else if (u.includes("photon.komoot.io")) body = map.photon ?? null;
      else if (u.includes("nominatim")) body = map.nominatim ?? null;
      else if (u.includes("bigdatacloud")) body = map.bigdatacloud ?? null;
      if (!body) return { ok: false, json: async () => null };
      return { ok: true, json: async () => body };
    });
    globalThis.fetch = fn as any;
    return fn;
  };

  const officeConfig = JSON.stringify({
    officeLocations: [{ name: 'JACOB DESIGN STUDIO', lat: 8.173875, lng: 77.430498, radius: 500 }],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    _resetGeocodeCachesForTest();
    queryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("key = 'app_config'")) return { rows: [{ value: officeConfig }] };
      return { rows: [] };
    });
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

  it('normalises provider labels (dedupe parts, IND -> India) and scores POI labels higher', () => {
    expect(
      normalisePlaceLabel(
        'Sri Temple, Hindu College South Street, Melmidalam, Kanyakumari, Tamil Nadu, 629002, IND',
      ),
    ).toBe('Sri Temple, Hindu College South Street, Melmidalam, Kanyakumari, Tamil Nadu, 629002, India');
    expect(normalisePlaceLabel('Nagercoil, Nagercoil, Tamil Nadu')).toBe('Nagercoil, Tamil Nadu');
    expect(normalisePlaceLabel(null)).toBeNull();

    const poi = scorePlaceLabel(
      'Sri Temple, Hindu College South Street, Melmidalam, Kanyakumari, Tamil Nadu, 629002, India',
      { hasPoi: true, hasRoad: true, hasPostcode: true },
    );
    const admin = scorePlaceLabel('Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu, India', {});
    expect(poi).toBeGreaterThan(admin);
  });

  it('uses a ~22 m grid cell so a nearby stop is not merged with the previous one', () => {
    // 8.24584 vs 8.24605 is ~23 m apart: must be a different cell.
    expect(cellKey(8.24584, 77.43243)).not.toBe(cellKey(8.24605, 77.43251));
    // Same fix repeated stays identical (cache hit).
    expect(cellKey(8.24584, 77.43243)).toBe(cellKey(8.24584, 77.43243));
  });

  it('prefers the POI-level ArcGIS label over the coarse OSM neighbourhood label', async () => {
    const fetchMock = mockProviders({
      arcgis: {
        address: {
          Match_addr: "Sri Sudalai Madaswamy Temple",
          LongLabel: "Sri Sudalai Madaswamy Temple, Hindu College South Street, Melmidalam, Kanyakumari, Tamil Nadu, 629002, IND",
          Addr_type: "POI",
          PlaceName: "Sri Sudalai Madaswamy Temple",
          Address: "Hindu College South Street",
        },
      },
      photon: {
        features: [
          {
            properties: {
              name: "Rajas Mall",
              street: "Aralvaimozhi - Nagercoil Road",
              locality: "Chidambara Nagar",
              city: "Nagercoil",
              state: "Tamil Nadu",
              postcode: "629001",
              country: "India",
            },
          },
        ],
      },
      nominatim: {
        display_name: "Chidambara Nagar, Chettikulam, Nagercoil, Agastheeswaram, Kanniyakumari, Tamil Nadu, 629001, India",
        address: { neighbourhood: "Chidambara Nagar", city: "Nagercoil", postcode: "629001" },
      },
    });

    const hydrated = await hydratePingAddresses(
      'org-1',
      [{ id: 'p1', latitude: 8.17369, longitude: 77.43049, address: null }],
      { maxInlineExternal: 2, inlineTimeoutMs: 5000 },
    );

    expect(hydrated.get("p1")).toBe(
      "JACOB DESIGN STUDIO · Sri Sudalai Madaswamy Temple, Hindu College South Street, Melmidalam, Kanyakumari, Tamil Nadu, 629002, India",
    );
    // Detailed enough on the first pass: OSM/Nominatim never queried.
    expect(fetchMock.mock.calls.some(([u]: any[]) => String(u).includes("nominatim"))).toBe(false);
  });

  it('collapses stationary pings onto ONE provider lookup and persists every id', async () => {
    const fetchMock = mockProviders({
      arcgis: {
        address: {
          LongLabel: "Esanthimangalam, Thovalai, Kanyakumari, Tamil Nadu, IND",
          Addr_type: "Locality",
        },
      },
      photon: {
        features: [
          {
            properties: {
              name: "Navalkadu",
              county: "Thovalai",
              state: "Tamil Nadu",
              postcode: "629002",
              country: "India",
            },
          },
        ],
      },
    });

    const hydrated = await hydratePingAddresses(
      'org-1',
      [
        { id: 'p1', latitude: 8.24584, longitude: 77.43243, address: null },
        { id: 'p2', latitude: 8.24576, longitude: 77.43244, address: null },
      ],
      { maxInlineExternal: 2, inlineTimeoutMs: 5000 },
    );

    const providerCalls = fetchMock.mock.calls.length;
    expect(providerCalls).toBeLessThanOrEqual(2);
    expect(hydrated.get("p1")).toBeTruthy();
    expect(hydrated.get("p1")).toBe(hydrated.get("p2"));
    const updateCall = queryMock.mock.calls.find(([sql]: any[]) =>
      String(sql).includes("update location_pings set address"),
    );
    expect(updateCall).toBeTruthy();
    expect(updateCall?.[1]?.[1]).toEqual(["p1", "p2"]);
  });

  it('falls back to OSM/BigDataCloud when the detailed providers return nothing', async () => {
    mockProviders({
      nominatim: {
        display_name: "Rajakkamangalam, Putheri, Agastheeswaram, Kanniyakumari, Tamil Nadu, 629901, India",
        address: { city_district: "Rajakkamangalam", village: "Putheri", postcode: "629901" },
      },
      bigdatacloud: {
        locality: "Nagercoil",
        city: "Agastiswaram",
        principalSubdivision: "Tamil Nadu",
        postcode: "629001",
        countryName: "India",
      },
    });

    const hydrated = await hydratePingAddresses(
      'org-1',
      [{ id: 'p3', latitude: 8.21297, longitude: 77.43148, address: null }],
      { maxInlineExternal: 2, inlineTimeoutMs: 5000 },
    );

    expect(hydrated.get("p3")).toBe(
      "Rajakkamangalam, Putheri, Agastheeswaram, Kanniyakumari, Tamil Nadu, 629901, India",
    );
  });

  it('reuses a nearby stored DB address with zero external provider requests', async () => {
    queryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("key = 'app_config'")) return { rows: [{ value: officeConfig }] };
      if (sql.includes("from location_pings")) {
        return {
          rows: [
            {
              address: "Chidambara Nagar, Chettikulam, Nagercoil, Tamil Nadu, 629001, India",
              latitude: 8.1737,
              longitude: 77.43048,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;

    const hydrated = await hydratePingAddresses(
      'org-1',
      [{ id: 'p4', latitude: 8.17369, longitude: 77.43049, address: null }],
      { maxInlineExternal: 2, inlineTimeoutMs: 3000 },
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(hydrated.get("p4")).toBe(
      "JACOB DESIGN STUDIO · Chidambara Nagar, Chettikulam, Nagercoil, Tamil Nadu, 629001, India",
    );
  });
});
