/** Shared types for the reverse-geocoding pipeline. */

export type ProviderId = 'arcgis' | 'photon' | 'nominatim' | 'bigdatacloud';

/** Structured address parts, so every provider composes the same way. */
export interface PlaceParts {
  /** Point of interest / landmark name (temple, shop, hospital, school…). */
  landmark?: string | null;
  /** Building or house name/number, when the provider knows it. */
  building?: string | null;
  /** Street / road. */
  road?: string | null;
  /** Locality or neighbourhood within a city. */
  locality?: string | null;
  /** Suburb / ward / village. */
  suburb?: string | null;
  /** City or town. */
  city?: string | null;
  /** District / county / taluk. */
  district?: string | null;
  /** State. */
  state?: string | null;
  /** PIN code. */
  postcode?: string | null;
  /** Country. */
  country?: string | null;
}

/** One provider's answer, with the geometry needed to validate it. */
export interface ProviderMatch {
  provider: ProviderId;
  parts: PlaceParts;
  /** Latitude of the feature the provider actually matched (null when unknown). */
  matchLat: number | null;
  /** Longitude of the feature the provider actually matched (null when unknown). */
  matchLng: number | null;
  /** Raw provider label, kept only for diagnostics and tests. */
  rawLabel: string | null;
  /** True when the match is a named POI rather than an administrative area. */
  isPoi: boolean;
  /** True when the match carries a street/road. */
  hasRoad: boolean;
}

/** A scored, validated candidate ready to be composed into a label. */
export interface PlaceCandidate {
  provider: ProviderId;
  parts: PlaceParts;
  isPoi: boolean;
  hasRoad: boolean;
  /** Distance from the requested point to the provider's matched feature, metres. */
  matchDistanceM: number | null;
  score: number;
}

/** Final resolution result for one coordinate pair. */
export interface ResolvedPlace {
  /** Composed place label WITHOUT the office prefix, or null when unresolved. */
  placeLabel: string | null;
  /** Label including the office geofence prefix when the point is inside one. */
  label: string | null;
  /** Office geofence name when the point falls inside a configured fence. */
  officeName: string | null;
  provider: ProviderId | 'cache' | 'neighbour' | 'office' | 'none';
  score: number;
  matchDistanceM: number | null;
}

/** One ping that needs a human-readable address. */
export interface PingAddressInput {
  id: string;
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  address?: string | null;
  addressScore?: number | null;
}

export interface OfficeGeofence {
  name: string;
  lat: number;
  lng: number;
  radius: number;
}

/** Public attribution strings required by each provider's terms. */
export const PROVIDER_ATTRIBUTION: Record<ProviderId, string> = {
  arcgis: 'Esri, HERE, Garmin, OpenStreetMap contributors',
  photon: '© OpenStreetMap contributors (Photon)',
  nominatim: '© OpenStreetMap contributors',
  bigdatacloud: 'BigDataCloud',
};
