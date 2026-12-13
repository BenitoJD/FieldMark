/**
 * Reverse-geocoding orchestrator.
 *
 * Goals, in order:
 *   1. never label a point with a landmark that is not actually there
 *   2. never flap between two names for the same stationary place
 *   3. resolve as many points as possible without hammering free providers
 *   4. keep every stored address explainable (provider + score persisted)
 */

import { query } from '../db';
import { readDbCache, readDbCacheNear, readMemory, writeDbCache, type CachedPlace } from './cache';
import { composeLabel, labelSpecificity, withOfficePrefix } from './compose';
import {
  GOOD_ENOUGH_SCORE,
  UPGRADE_BELOW_SCORE,
  pickBest,
  toCandidate,
  distanceMeters,
} from './score';
import { fetchArcgis, fetchPhoton, fetchNominatim, fetchBigDataCloud } from './providers';
import type {
  OfficeGeofence,
  PingAddressInput,
  PlaceCandidate,
  ProviderMatch,
  ResolvedPlace,
} from './types';

// ── caching geometry ────────────────────────────────────────────────────────

// Smallest bucket at or above the reported accuracy. A ±8 m fix therefore gets
// a 20 m cell (it can separate two shops 23 m apart) while a ±100 m fix gets a
// 150 m cell and reuses one name instead of flapping.
const CELL_SIZES_M = [20, 40, 80, 150, 300, 400];

/**
 * Grid cell for a fix, sized by the device's reported GPS accuracy.
 *
 * A fixed 20–55 m grid made one stationary phone produce several different
 * names as the fix jittered. Sizing the cell to the accuracy means a ±100 m fix
 * reuses one cell (and one label) while a ±8 m fix still distinguishes two
 * shops across the road.
 */
export function geoCell(
  lat: number,
  lng: number,
  accuracyM?: number | null,
): { key: string; cellM: number; accuracyBucket: number } {
  const accuracy = Number.isFinite(accuracyM) && (accuracyM as number) > 0 ? (accuracyM as number) : 30;
  const cellM = CELL_SIZES_M.find((size) => accuracy <= size) ?? CELL_SIZES_M[CELL_SIZES_M.length - 1];
  const latStep = cellM / 111_320;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const lngStep = cellM / (111_320 * cosLat);
  const latCell = Math.round(lat / latStep);
  const lngCell = Math.round(lng / lngStep);
  return {
    key: `${cellM}:${latCell}:${lngCell}`,
    cellM,
    accuracyBucket: Math.round(accuracy),
  };
}

const CACHE_TTL_MS = {
  strong: 14 * 24 * 60 * 60 * 1000,
  ok: 3 * 24 * 60 * 60 * 1000,
  weak: 12 * 60 * 60 * 1000,
  negative: 30 * 60 * 1000,
};

function ttlForScore(score: number): number {
  if (score >= GOOD_ENOUGH_SCORE) return CACHE_TTL_MS.strong;
  if (score >= 6) return CACHE_TTL_MS.ok;
  return CACHE_TTL_MS.weak;
}

// ── office geofences ────────────────────────────────────────────────────────

const OFFICE_CACHE_TTL_MS = 60_000;
const officeCache = new Map<string, { offices: OfficeGeofence[]; expiresAt: number }>();

export async function loadOrgOffices(orgId: string): Promise<OfficeGeofence[]> {
  const cached = officeCache.get(orgId);
  if (cached && cached.expiresAt > Date.now()) return cached.offices;
  try {
    const { rows } = await query<{ value: string | null }>(
      "select value from settings where organization_id = $1 and key = 'app_config' limit 1",
      [orgId],
    );
    const parsed = rows[0]?.value ? JSON.parse(rows[0].value) : null;
    const list = Array.isArray(parsed?.officeLocations) ? parsed.officeLocations : [];
    const offices: OfficeGeofence[] = list
      .map((office: any) => ({
        name: typeof office?.name === 'string' ? office.name.trim() : '',
        lat: Number(office?.lat),
        lng: Number(office?.lng),
        radius: Number(office?.radius) || 200,
      }))
      .filter((office: OfficeGeofence) => office.name.length > 0 && Number.isFinite(office.lat) && Number.isFinite(office.lng));
    officeCache.set(orgId, { offices, expiresAt: Date.now() + OFFICE_CACHE_TTL_MS });
    return offices;
  } catch {
    return cached?.offices ?? [];
  }
}

export function matchOfficeGeofence(
  lat: number,
  lng: number,
  offices: OfficeGeofence[],
): string | null {
  let bestName: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const office of offices) {
    if (!office?.name || !Number.isFinite(office.lat) || !Number.isFinite(office.lng)) continue;
    const radius = Number.isFinite(office.radius) && office.radius > 0 ? office.radius : 200;
    const distance = distanceMeters(lat, lng, office.lat, office.lng);
    if (distance <= radius && distance < bestDistance) {
      bestDistance = distance;
      bestName = office.name;
    }
  }
  return bestName;
}

// ── neighbour reuse ─────────────────────────────────────────────────────────

/**
 * Reuse an address already resolved within the same accuracy cell. This is what
 * makes a stationary 15-minute trail read the SAME place name every time instead
 * of alternating between a temple and a bakery.
 */
async function findNeighbourAddress(
  orgId: string,
  lat: number,
  lng: number,
  radiusM: number,
): Promise<{ label: string; score: number; provider: string } | null> {
  const latDelta = radiusM / 111_320;
  const lngDelta = radiusM / (111_320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  try {
    const { rows } = await query<{
      address: string;
      address_score: number | null;
      address_provider: string | null;
      latitude: number;
      longitude: number;
    }>(
      `select address, address_score, address_provider, latitude, longitude
         from location_pings
        where organization_id = $1
          and address is not null and address <> ''
          and latitude between $2 - $5 and $2 + $5
          and longitude between $3 - $6 and $3 + $6
        order by address_score desc nulls last, captured_at desc
        limit 8`,
      [orgId, lat, lng, 0, latDelta, lngDelta],
    );
    for (const row of rows) {
      const distance = distanceMeters(lat, lng, Number(row.latitude), Number(row.longitude));
      if (distance > radiusM) continue;
      return {
        label: row.address,
        score: row.address_score ?? labelSpecificity(row.address),
        provider: row.address_provider ?? 'neighbour',
      };
    }
    return null;
  } catch {
    return null;
  }
}

// ── provider fan-out ────────────────────────────────────────────────────────

async function settle(match: Promise<ProviderMatch | null>): Promise<ProviderMatch | null> {
  try {
    return await match;
  } catch {
    return null;
  }
}

/**
 * Ask the POI-aware providers first, and only spend requests on the OSM/admin
 * providers when the answer is still vague. A typical fix costs two requests.
 */
async function resolveFromProviders(
  lat: number,
  lng: number,
): Promise<PlaceCandidate | null> {
  const firstWave = await Promise.all([settle(fetchArcgis(lat, lng)), settle(fetchPhoton(lat, lng))]);
  const firstBest = pickBest(firstWave.map((match) => (match ? toCandidate(match, lat, lng) : null)));
  if (firstBest && firstBest.score >= GOOD_ENOUGH_SCORE) return firstBest;

  const secondWave = await Promise.all([
    settle(fetchNominatim(lat, lng)),
    settle(fetchBigDataCloud(lat, lng)),
  ]);
  const candidates = [...firstWave, ...secondWave].map((match) =>
    match ? toCandidate(match, lat, lng) : null,
  );
  return pickBest(candidates) ?? firstBest;
}

// ── public API ──────────────────────────────────────────────────────────────

export interface ResolveOptions {
  offices?: OfficeGeofence[];
  /** Skip the provider fan-out (office/neighbour/cache only). */
  allowExternal?: boolean;
}

/**
 * Resolve one coordinate pair to a label: office geofence prefix + the most
 * specific, geometrically validated place name available.
 */
export async function resolveCoordinatePlace(
  orgId: string,
  lat: number,
  lng: number,
  accuracyM: number | null | undefined,
  options: ResolveOptions = {},
): Promise<ResolvedPlace> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { placeLabel: null, label: null, officeName: null, provider: 'none', score: 0, matchDistanceM: null };
  }

  const offices = options.offices ?? (await loadOrgOffices(orgId));
  const officeName = matchOfficeGeofence(lat, lng, offices);
  const cell = geoCell(lat, lng, accuracyM);

  const fromCache =
    readMemory(cell.key) ??
    (await readDbCache(cell.key)) ??
    // A previous fix of the same place may have landed in the neighbouring grid
    // cell; the nearest cached label wins so the trail does not flap.
    (await readDbCacheNear(lat, lng, cell.cellM));
  if (fromCache) {
    return {
      placeLabel: fromCache.placeLabel,
      label: withOfficePrefix(officeName, fromCache.placeLabel),
      officeName,
      provider: 'cache',
      score: fromCache.score,
      matchDistanceM: fromCache.matchDistanceM,
    };
  }

  // Reuse a nearby resolved ping before spending provider requests.
  const neighbour = await findNeighbourAddress(orgId, lat, lng, Math.min(cell.cellM, 80));
  if (neighbour) {
    const stripped = officeName && neighbour.label.startsWith(`${officeName} · `)
      ? neighbour.label.slice(officeName.length + 3)
      : neighbour.label;
    const entry: CachedPlace = {
      placeLabel: stripped,
      provider: neighbour.provider,
      score: neighbour.score,
      matchDistanceM: null,
      expiresAt: Date.now() + ttlForScore(neighbour.score),
    };
    void writeDbCache(cell.key, lat, lng, cell.accuracyBucket, entry);
    return {
      placeLabel: stripped,
      label: withOfficePrefix(officeName, stripped),
      officeName,
      provider: 'neighbour',
      score: neighbour.score,
      matchDistanceM: null,
    };
  }

  if (options.allowExternal === false) {
    return {
      placeLabel: null,
      label: withOfficePrefix(officeName, null),
      officeName,
      provider: officeName ? 'office' : 'none',
      score: officeName ? 3 : 0,
      matchDistanceM: null,
    };
  }

  const best = await resolveFromProviders(lat, lng);
  if (!best) {
    // Negative cache: do not retry every 15 minutes for a genuinely rural fix.
    void writeDbCache(cell.key, lat, lng, cell.accuracyBucket, {
      placeLabel: null,
      provider: 'none',
      score: 0,
      matchDistanceM: null,
      expiresAt: Date.now() + CACHE_TTL_MS.negative,
    });
    return {
      placeLabel: null,
      label: withOfficePrefix(officeName, null),
      officeName,
      provider: officeName ? 'office' : 'none',
      score: officeName ? 3 : 0,
      matchDistanceM: null,
    };
  }

  const placeLabel = composeLabel(best.parts);
  void writeDbCache(cell.key, lat, lng, cell.accuracyBucket, {
    placeLabel,
    provider: best.provider,
    score: best.score,
    matchDistanceM: best.matchDistanceM,
    expiresAt: Date.now() + ttlForScore(best.score),
  });

  return {
    placeLabel,
    label: withOfficePrefix(officeName, placeLabel),
    officeName,
    provider: best.provider,
    score: best.score,
    matchDistanceM: best.matchDistanceM,
  };
}

/** Backwards-compatible wrapper that returns just the label. */
export async function resolveCoordinateAddress(
  orgId: string,
  lat: number,
  lng: number,
  options: ResolveOptions = {},
): Promise<string | null> {
  const resolved = await resolveCoordinatePlace(orgId, lat, lng, null, options);
  return resolved.label;
}

/**
 * True when a stored address is worth another resolution pass: unresolved, or
 * too vague to identify the actual place (the old OSM-only labels).
 */
export function shouldUpgradeAddress(address: string | null | undefined, score?: number | null): boolean {
  if (!address) return true;
  if (typeof score === 'number' && Number.isFinite(score)) return score < UPGRADE_BELOW_SCORE;
  // Legacy rows (stored before provenance existed) get exactly one upgrade
  // pass; the resolver then writes address_score so the row is not retried.
  return true;
}

// ── persistence back onto location_pings ────────────────────────────────────

async function persistPingAddress(
  ids: string[],
  resolved: ResolvedPlace,
): Promise<void> {
  if (ids.length === 0 || !resolved.label) return;
  try {
    await query(
      `update location_pings
          set address = $1,
              address_provider = $2,
              address_score = $3,
              address_resolved_at = now()
        where id = any($4::uuid[])
          and (address is null or address = '' or address_score is null or address_score < $3)`,
      [resolved.label, resolved.provider, Math.round(resolved.score), ids],
    );
  } catch {
    /* coordinates remain the fallback */
  }
}

export interface HydrateOptions {
  /** How many unique cells may resolve inline (the rest continue in background). */
  maxInlineExternal?: number;
  inlineTimeoutMs?: number;
  /** Re-resolve coarse addresses, not just missing ones. */
  upgradeCoarse?: boolean;
}

/**
 * Resolve and persist addresses for a batch of pings, grouped by accuracy cell
 * so stationary points share one lookup. Returns the labels resolved inline.
 */
export async function hydratePingAddresses(
  orgId: string,
  pings: PingAddressInput[],
  options: HydrateOptions = {},
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const targets = pings.filter((ping) => {
    if (!Number.isFinite(ping.latitude) || !Number.isFinite(ping.longitude)) return false;
    if (!ping.address) return true;
    return options.upgradeCoarse === true && shouldUpgradeAddress(ping.address, ping.addressScore);
  });
  if (targets.length === 0) return resolved;

  const offices = await loadOrgOffices(orgId);
  const groups = new Map<string, { lat: number; lng: number; accuracy: number; ids: string[] }>();
  for (const ping of targets) {
    const cell = geoCell(ping.latitude, ping.longitude, ping.accuracy ?? null);
    const existing = groups.get(cell.key);
    if (existing) existing.ids.push(ping.id);
    else
      groups.set(cell.key, {
        lat: ping.latitude,
        lng: ping.longitude,
        accuracy: cell.accuracyBucket,
        ids: [ping.id],
      });
  }

  const maxInline = options.maxInlineExternal ?? 0;
  const deadline = Date.now() + (options.inlineTimeoutMs ?? 6000);
  const background: Array<{ lat: number; lng: number; accuracy: number; ids: string[] }> = [];
  let inlineCount = 0;

  for (const group of groups.values()) {
    if (inlineCount >= maxInline || Date.now() >= deadline) {
      background.push(group);
      continue;
    }
    inlineCount += 1;
    const remainingMs = Math.max(1000, deadline - Date.now());
    const place = await Promise.race([
      resolveCoordinatePlace(orgId, group.lat, group.lng, group.accuracy, { offices }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), remainingMs)),
    ]);
    if (place?.label) {
      for (const id of group.ids) resolved.set(id, place.label);
      await persistPingAddress(group.ids, place);
    } else {
      background.push(group);
    }
  }

  if (background.length > 0) {
    void (async () => {
      for (const group of background) {
        const place = await resolveCoordinatePlace(orgId, group.lat, group.lng, group.accuracy, {
          offices,
        });
        if (place.label) await persistPingAddress(group.ids, place);
      }
    })().catch(() => {
      /* background work must never crash the server */
    });
  }

  return resolved;
}

/**
 * Resolve pings that are still missing a usable address. Used by the periodic
 * backfill job so historical rows (and provider outages) heal themselves.
 */
export async function backfillPingAddresses(orgId: string, limit = 25): Promise<number> {
  try {
    const { rows } = await query<{
      id: string;
      latitude: number;
      longitude: number;
      accuracy: number | null;
      address: string | null;
      address_score: number | null;
    }>(
      `select id, latitude, longitude, accuracy, address, address_score
         from location_pings
        where organization_id = $1
          and (address is null or address = '' or address_score is null or address_score < $2)
          and captured_at > now() - interval '120 days'
        order by captured_at desc
        limit $3`,
      [orgId, UPGRADE_BELOW_SCORE, limit],
    );
    if (rows.length === 0) return 0;
    const resolved = await hydratePingAddresses(orgId, rows, {
      maxInlineExternal: rows.length,
      inlineTimeoutMs: 45_000,
      upgradeCoarse: true,
    });
    return resolved.size;
  } catch {
    return 0;
  }
}
