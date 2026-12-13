import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock('./db', () => ({
  query: (...args: any[]) => queryMock(...args),
}));

import {
  geoCell,
  hydratePingAddresses,
  matchOfficeGeofence,
  resolveCoordinatePlace,
  shouldUpgradeAddress,
  setGeocodeFetch,
  composeLabel,
  labelSpecificity,
  distanceMeters,
  POI_MAX_DISTANCE_M,
} from './geocode';
import { toCandidate } from './geocoding/score';
import { resetProviderState, providerHealth, PROVIDER_BUDGETS } from './geocoding/limits';
import { resetMemoryCache } from './geocoding/cache';

const OFFICE_LAT = 8.173875;
const OFFICE_LNG = 77.430498;

const appConfig = JSON.stringify({
  officeLocations: [{ name: 'JACOB DESIGN STUDIO', lat: OFFICE_LAT, lng: OFFICE_LNG, radius: 500 }],
});

type Route = 'arcgis' | 'photon' | 'nominatim' | 'bigdatacloud';

const arcgisResponse = (over: Record<string, any> = {}) => ({
  address: {
    LongLabel: 'Sri Temple, Hindu College South Street, Melmidalam, Kanyakumari, Tamil Nadu, 629002, IND',
    PlaceName: 'Sri Temple',
    Address: 'Hindu College South Street',
    Neighborhood: 'Melmidalam',
    City: 'Kanyakumari',
    Subregion: 'Kanyakumari',
    Region: 'Tamil Nadu',
    Postal: '629002',
    CntryName: 'India',
    Addr_type: 'POI',
    X: 77.43049,
    Y: 8.17369,
    ...over,
  },
});

const nominatimResponse = (over: Record<string, any> = {}) => ({
  lat: '8.17368',
  lon: '77.43048',
  display_name: 'Chidambara Nagar, Nagercoil, Tamil Nadu, 629001, India',
  address: {
    neighbourhood: 'Chidambara Nagar',
    city: 'Nagercoil',
    state: 'Tamil Nadu',
    postcode: '629001',
    country: 'India',
    ...over,
  },
});

const photonResponse = (over: Record<string, any> = {}) => ({
  features: [
    {
      geometry: { coordinates: [77.43049, 8.17369] },
      properties: {
        name: 'Rajas Mall',
        osm_key: 'shop',
        street: 'Aralvaimozhi Road',
        locality: 'Chidambara Nagar',
        city: 'Nagercoil',
        county: 'Agastheeswaram',
        state: 'Tamil Nadu',
        postcode: '629001',
        country: 'India',
        ...over,
      },
    },
  ],
});

const stubProviders = (handlers: Partial<Record<Route, (url: string) => any>>) => {
  const calls: string[] = [];
  setGeocodeFetch(async (url: string) => {
    calls.push(url);
    const route: Route | null = url.includes('arcgis.com')
      ? 'arcgis'
      : url.includes('photon.komoot.io')
        ? 'photon'
        : url.includes('nominatim')
          ? 'nominatim'
          : url.includes('bigdatacloud')
            ? 'bigdatacloud'
            : null;
    if (!route) return null;
    const handler = handlers[route];
    if (!handler) return null; // provider has no answer
    const value = handler(url);
    if (value instanceof Error) throw value;
    return value;
  });
  return { calls };
};

describe('reverse geocoding pipeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetProviderState();
    resetMemoryCache();
    setGeocodeFetch(null);
    queryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("key = 'app_config'")) return { rows: [{ value: appConfig }] };
      return { rows: [] };
    });
  });

  afterEach(() => {
    setGeocodeFetch(null);
  });

  it('composes labels in address order without duplicates or country nonsense', () => {
    expect(
      composeLabel({
        landmark: 'Sri Temple',
        road: 'Hindu College South Street',
        locality: 'Melmidalam',
        city: 'Kanyakumari',
        district: 'Kanyakumari',
        state: 'Tamil Nadu',
        postcode: '629002',
        country: 'IND',
      }),
    ).toBe('Sri Temple, Hindu College South Street, Melmidalam, Kanyakumari, Tamil Nadu, 629002, India');
    expect(composeLabel({ city: 'Nagercoil' })).toBe('Nagercoil');
    expect(composeLabel({})).toBeNull();
    expect(labelSpecificity('Sri Temple, Street, Area, City, State, 629002, India')).toBeGreaterThan(
      labelSpecificity('Nagercoil, Tamil Nadu, India'),
    );
  });

  it('sizes the cache cell by GPS accuracy so precise fixes still separate nearby stops', () => {
    // A ±8 m fix is precise enough to tell two stops ~23 m apart apart.
    expect(geoCell(8.24584, 77.43243, 8).key).not.toBe(geoCell(8.24605, 77.43251, 8).key);
    // The same fix is always the same cell.
    expect(geoCell(8.24584, 77.43243, 20).key).toBe(geoCell(8.24584, 77.43243, 20).key);
    // Cell sizing is the smallest bucket at or above the reported accuracy.
    expect(geoCell(8.24584, 77.43243, 12).cellM).toBe(20);
    expect(geoCell(8.24584, 77.43243, 55).cellM).toBe(80);
    expect(geoCell(8.24584, 77.43243, 100).cellM).toBe(150);
    expect(geoCell(8.24584, 77.43243, 300).cellM).toBe(300);
  });

  it('reuses a nearby cached label when a jittery fix crosses a grid boundary', async () => {
    const cachedRow = {
      cell_key: 'other-cell',
      label: 'Navalkadu, Thovalai, Kanyakumari, Tamil Nadu, 629002, India',
      provider: 'nominatim',
      score: 8,
      match_distance_m: 12,
      expires_at: new Date(Date.now() + 60_000),
      latitude: 8.24584,
      longitude: 77.43243,
    };
    queryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("key = 'app_config'")) return { rows: [{ value: appConfig }] };
      if (sql.includes('from geocode_cache')) return { rows: [cachedRow] };
      return { rows: [] };
    });
    const { calls } = stubProviders({});
    const resolved = await resolveCoordinatePlace('org-1', 8.24605, 77.43251, 100);
    expect(resolved.provider).toBe('cache');
    expect(resolved.label).toBe('Navalkadu, Thovalai, Kanyakumari, Tamil Nadu, 629002, India');
    expect(calls.length).toBe(0);
  });

  it('matches an office fence by its configured radius', () => {
    const offices = [{ name: 'JACOB DESIGN STUDIO', lat: OFFICE_LAT, lng: OFFICE_LNG, radius: 500 }];
    expect(matchOfficeGeofence(OFFICE_LAT, OFFICE_LNG, offices)).toBe('JACOB DESIGN STUDIO');
    expect(matchOfficeGeofence(8.24584, 77.43243, offices)).toBeNull();
    // ~1.1 km away is outside a 500 m fence.
    expect(matchOfficeGeofence(OFFICE_LAT + 0.01, OFFICE_LNG, offices)).toBeNull();
  });

  it('rejects a landmark that is not actually at the pin', () => {
    const far = toCandidate(
      {
        provider: 'arcgis',
        parts: { landmark: 'Sri Temple', road: 'Street', city: 'Kanyakumari' },
        matchLat: 8.5,
        matchLng: 77.7,
        rawLabel: 'Sri Temple',
        isPoi: true,
        hasRoad: true,
      },
      8.17369,
      77.43049,
    );
    expect(far).toBeNull();
    expect(distanceMeters(8.17369, 77.43049, 8.5, 77.7)).toBeGreaterThan(POI_MAX_DISTANCE_M);

    const near = toCandidate(
      {
        provider: 'arcgis',
        parts: { landmark: 'Sri Temple', road: 'Street', city: 'Kanyakumari' },
        matchLat: 8.17369,
        matchLng: 77.43049,
        rawLabel: 'Sri Temple',
        isPoi: true,
        hasRoad: true,
      },
      8.17369,
      77.43049,
    );
    expect(near).not.toBeNull();
    expect(near!.score).toBeGreaterThan(8);
  });

  it('uses the validated POI-level label and the office prefix', async () => {
    // Photon knows only the area here; the validated ArcGIS POI must win even
    // though both answers are legitimate.
    stubProviders({
      arcgis: () => arcgisResponse(),
      photon: () => photonResponse({ name: '', osm_key: 'place', street: '', locality: 'Melmidalam' }),
    });
    const resolved = await resolveCoordinatePlace('org-1', OFFICE_LAT, OFFICE_LNG, 20);
    expect(resolved.provider).toBe('arcgis');
    expect(resolved.label).toBe(
      'JACOB DESIGN STUDIO · Sri Temple, Hindu College South Street, Melmidalam, Kanyakumari, Tamil Nadu, 629002, India',
    );
    expect(resolved.score).toBeGreaterThanOrEqual(9);
  });

  it('falls back to the area label when the detailed providers return nothing', async () => {
    const { calls } = stubProviders({ nominatim: () => nominatimResponse() });
    const resolved = await resolveCoordinatePlace('org-1', 8.24584, 77.43243, 60);
    expect(resolved.provider).toBe('nominatim');
    expect(resolved.label).toBe('Chidambara Nagar, Nagercoil, Tamil Nadu, 629001, India');
    // POI wave ran first, then the OSM fallback.
    expect(calls.some((url) => url.includes('arcgis'))).toBe(true);
    expect(calls.some((url) => url.includes('nominatim'))).toBe(true);
  });

  it('serves repeat fixes from the cache without another provider call', async () => {
    const { calls } = stubProviders({ arcgis: () => arcgisResponse() });
    const first = await resolveCoordinatePlace('org-1', OFFICE_LAT, OFFICE_LNG, 20);
    const afterFirst = calls.length;
    const second = await resolveCoordinatePlace('org-1', OFFICE_LAT, OFFICE_LNG, 20);
    expect(second.label).toBe(first.label);
    expect(calls.length).toBe(afterFirst);
  });

  it('opens a provider circuit after repeated failures and stops calling it', async () => {
    let attempts = 0;
    stubProviders({
      arcgis: () => {
        attempts += 1;
        return new Error('HTTP 429');
      },
      nominatim: () => nominatimResponse(),
    });
    for (let i = 0; i < PROVIDER_BUDGETS.arcgis.failureThreshold; i += 1) {
      await resolveCoordinatePlace('org-1', 8.2 + i * 0.01, 77.4, 15);
    }
    const health = providerHealth().find((entry) => entry.provider === 'arcgis');
    expect(health?.open).toBe(true);
    const before = attempts;
    await resolveCoordinatePlace('org-1', 8.3, 77.4, 15);
    expect(attempts).toBe(before);
  });

  it('persists provider and score when hydrating pings, one lookup per cell', async () => {
    const { calls } = stubProviders({ arcgis: () => arcgisResponse() });
    const updates: any[] = [];
    queryMock.mockImplementation(async (sql: string, params?: any[]) => {
      if (sql.includes("key = 'app_config'")) return { rows: [{ value: appConfig }] };
      if (sql.startsWith('update location_pings')) {
        updates.push(params);
        return { rowCount: 2 };
      }
      return { rows: [] };
    });

    const resolved = await hydratePingAddresses(
      'org-1',
      [
        { id: '11111111-1111-4111-8111-111111111111', latitude: OFFICE_LAT, longitude: OFFICE_LNG, accuracy: 20, address: null },
        { id: '22222222-2222-4222-8222-222222222222', latitude: OFFICE_LAT + 0.00005, longitude: OFFICE_LNG, accuracy: 20, address: null },
      ],
      { maxInlineExternal: 2, inlineTimeoutMs: 5000 },
    );

    expect(resolved.size).toBe(2);
    expect(updates.length).toBe(1);
    expect(updates[0][1]).toBe('arcgis');
    expect(updates[0][2]).toBeGreaterThanOrEqual(9);
    // Two pings in one accuracy cell cost a single POI-wave (2 providers).
    expect(calls.length).toBe(2);
  });

  it('flags vague stored labels for upgrade but keeps specific ones', () => {
    expect(shouldUpgradeAddress(null)).toBe(true);
    // Legacy rows (no stored score) get exactly one upgrade pass.
    expect(shouldUpgradeAddress('Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu, 629002, India')).toBe(true);
    // Weak stored scores keep being upgraded; acceptable ones stop.
    expect(shouldUpgradeAddress('Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu, India', 6)).toBe(true);
    expect(shouldUpgradeAddress('Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu, 629002, India', 8)).toBe(false);
    expect(
      shouldUpgradeAddress(
        'JACOB DESIGN STUDIO · Sri Temple, Hindu College South Street, Melmidalam, Kanyakumari, Tamil Nadu, 629002, India',
        14,
      ),
    ).toBe(false);
  });
});
