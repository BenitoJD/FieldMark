/**
 * Reverse geocoding — public entry point.
 *
 * The implementation lives in ./geocoding/*:
 *   providers.ts  ArcGIS + Photon + Nominatim + BigDataCloud adapters
 *   compose.ts    deterministic label composition
 *   score.ts      candidate scoring with geometric validation
 *   cache.ts      memory LRU + durable geocode_cache table
 *   limits.ts     per-provider rate limits and circuit breakers
 *   service.ts    the orchestrator and ping backfill
 */
export {
  resolveCoordinatePlace,
  resolveCoordinateAddress,
  hydratePingAddresses,
  backfillPingAddresses,
  shouldUpgradeAddress,
  matchOfficeGeofence,
  loadOrgOffices,
  geoCell,
} from './geocoding/service';
export type { ResolveOptions, HydrateOptions } from './geocoding/service';
export { composeLabel, labelSpecificity, withOfficePrefix } from './geocoding/compose';
export { distanceMeters, POI_MAX_DISTANCE_M } from './geocoding/score';
export { providerHealth } from './geocoding/limits';
export { cacheStats, resetMemoryCache } from './geocoding/cache';
export { setGeocodeFetch } from './geocoding/providers';
export { PROVIDER_ATTRIBUTION } from './geocoding/types';
export type {
  OfficeGeofence,
  PingAddressInput,
  ProviderId,
  ResolvedPlace,
} from './geocoding/types';

/** Diagnostics snapshot for the admin System Health page. */
export async function geocodeHealth() {
  const { providerHealth } = await import('./geocoding/limits');
  const { cacheStats } = await import('./geocoding/cache');
  const { query } = await import('./db');
  const [providers, cache] = await Promise.all([Promise.resolve(providerHealth()), cacheStats()]);
  let unresolved = 0;
  let coarse = 0;
  try {
    const { rows } = await query<{ unresolved: string; coarse: string }>(
      `select
          count(*) filter (where address is null or address = '')::text as unresolved,
          count(*) filter (where address_score is not null and address_score < 8)::text as coarse
         from location_pings
        where captured_at > now() - interval '30 days'`,
    );
    unresolved = Number(rows[0]?.unresolved ?? 0);
    coarse = Number(rows[0]?.coarse ?? 0);
  } catch {
    /* schema without the new columns */
  }
  return { providers, cache, unresolved, coarse, generatedAt: new Date().toISOString() };
}
