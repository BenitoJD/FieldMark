/**
 * Provider adapters. Each one returns structured parts plus the geometry of the
 * feature it matched, so the scorer can reject a "nearby" landmark that is
 * actually across town.
 */

import { withProviderBudget } from './limits';
import type { ProviderMatch } from './types';

type FetchJson = (url: string, headers?: Record<string, string>) => Promise<any | null>;

let fetchJsonImpl: FetchJson = async (url, headers) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', ...(headers ?? {}) },
      signal: controller.signal,
    });
    if (!response.ok) {
      // 429/5xx must reach the circuit breaker, not look like "no data".
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
};

/** Test seam: swap the HTTP layer without touching provider parsing. */
export function setGeocodeFetch(impl: FetchJson | null): void {
  fetchJsonImpl = impl ?? (async (url, headers) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json', ...(headers ?? {}) },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  });
}

const str = (value: unknown): string | null => {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
};

const num = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * ArcGIS World Geocoding — free, keyless, and the most detailed source for
 * Indian POIs and streets. It returns the matched feature's own coordinates,
 * which lets us reject a landmark that is not really at the pin.
 */
export async function fetchArcgis(lat: number, lng: number): Promise<ProviderMatch | null> {
  const data = await withProviderBudget('arcgis', () =>
    fetchJsonImpl(
      'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode' +
        `?f=json&langCode=en&location=${encodeURIComponent(`${lng},${lat}`)}`,
    ),
  );
  const address = data?.address;
  if (!address) return null;
  const addressType = str(address.Addr_type);
  const isPoi = addressType === 'POI' || addressType === 'PointAddress';
  const parts = {
    landmark: isPoi ? str(address.PlaceName) ?? str(address.Match_addr) : null,
    building: str(address.AddNum) ? `${str(address.AddNum)} ${str(address.Address) ?? ''}`.trim() : null,
    road: str(address.Address) ?? (addressType === 'StreetName' ? str(address.Match_addr) : null),
    locality: str(address.Neighborhood),
    suburb: str(address.District),
    city: str(address.City),
    district: str(address.Subregion),
    state: str(address.Region),
    postcode: str(address.Postal) ?? str(address.PostalExt),
    country: str(address.CntryName) ?? (/^[A-Z]{3}$/.test(str(address.CountryCode) ?? '') ? null : null),
  };
  return {
    provider: 'arcgis',
    parts,
    matchLat: num(address.Y),
    matchLng: num(address.X),
    rawLabel: str(address.LongLabel) ?? str(address.Match_addr),
    isPoi,
    hasRoad: Boolean(parts.road),
  };
}

/** Photon (Komoot/OSM) — POI and street aware, independent of ArcGIS. */
export async function fetchPhoton(lat: number, lng: number): Promise<ProviderMatch | null> {
  const data = await withProviderBudget('photon', () =>
    fetchJsonImpl(
      'https://photon.komoot.io/reverse?lang=en&limit=1' +
        `&lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lng))}`,
    ),
  );
  const feature = data?.features?.[0];
  const properties = feature?.properties;
  if (!properties) return null;
  const coordinates: number[] | undefined = feature?.geometry?.coordinates;
  const isPoi = Boolean(str(properties.name)) && properties.osm_key !== 'place';
  const parts = {
    landmark: isPoi ? str(properties.name) : null,
    building: str(properties.housenumber),
    road: str(properties.street),
    locality: str(properties.locality),
    suburb: str(properties.district),
    city: str(properties.city),
    district: str(properties.county),
    state: str(properties.state),
    postcode: str(properties.postcode),
    country: str(properties.country),
  };
  // When the only OSM object is a place node, use its name as the locality.
  if (!isPoi && str(properties.name) && !parts.locality) parts.locality = str(properties.name);
  return {
    provider: 'photon',
    parts,
    matchLat: Array.isArray(coordinates) ? num(coordinates[1]) : null,
    matchLng: Array.isArray(coordinates) ? num(coordinates[0]) : null,
    rawLabel: str(properties.name),
    isPoi,
    hasRoad: Boolean(parts.road),
  };
}

/** Nominatim (OSM) — reliable administrative fallback. */
export async function fetchNominatim(lat: number, lng: number): Promise<ProviderMatch | null> {
  const data = await withProviderBudget('nominatim', () =>
    fetchJsonImpl(
      'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1' +
        `&lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lng))}`,
      { 'Accept-Language': 'en', 'User-Agent': 'GraceWood-HR/1.3 (attendance verification)' },
    ),
  );
  if (!data) return null;
  const address = data.address ?? {};
  const landmark =
    str(address.amenity) ??
    str(address.tourism) ??
    str(address.shop) ??
    str(address.leisure) ??
    str(address.building);
  const parts = {
    landmark,
    building: str(address.house_number),
    road: str(address.road) ?? str(address.pedestrian) ?? str(address.footway),
    locality: str(address.neighbourhood) ?? str(address.quarter),
    suburb: str(address.suburb) ?? str(address.village) ?? str(address.hamlet),
    city: str(address.city) ?? str(address.town),
    district: str(address.county) ?? str(address.state_district) ?? str(address.city_district),
    state: str(address.state),
    postcode: str(address.postcode),
    country: str(address.country),
  };
  return {
    provider: 'nominatim',
    parts,
    matchLat: num(data.lat),
    matchLng: num(data.lon),
    rawLabel: str(data.display_name),
    isPoi: Boolean(landmark),
    hasRoad: Boolean(parts.road),
  };
}

/** BigDataCloud — free keyless locality/admin source; no streets or POIs. */
export async function fetchBigDataCloud(lat: number, lng: number): Promise<ProviderMatch | null> {
  const data = await withProviderBudget('bigdatacloud', () =>
    fetchJsonImpl(
      'https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=en' +
        `&latitude=${encodeURIComponent(String(lat))}&longitude=${encodeURIComponent(String(lng))}`,
    ),
  );
  if (!data) return null;
  const parts = {
    landmark: null,
    building: null,
    road: null,
    locality: str(data.locality) ?? str(data.city),
    suburb: null,
    city: str(data.city),
    district: str(data.principalSubdivision),
    state: str(data.principalSubdivision),
    postcode: str(data.postcode),
    country: str(data.countryName),
  };
  return {
    provider: 'bigdatacloud',
    parts,
    matchLat: null,
    matchLng: null,
    rawLabel: [data.locality, data.city, data.principalSubdivision].filter(Boolean).join(', '),
    isPoi: false,
    hasRoad: false,
  };
}
