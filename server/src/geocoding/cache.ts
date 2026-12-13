/** Two-tier geocode cache: bounded in-memory LRU over a durable DB table. */

import { query } from '../db';

export interface CachedPlace {
  placeLabel: string | null;
  provider: string;
  score: number;
  matchDistanceM: number | null;
  expiresAt: number;
}

const MEMORY_MAX = 5000;
const memory = new Map<string, CachedPlace>();

function evictIfNeeded(): void {
  if (memory.size <= MEMORY_MAX) return;
  const now = Date.now();
  for (const [key, entry] of memory) {
    if (entry.expiresAt <= now) memory.delete(key);
  }
  while (memory.size > MEMORY_MAX) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
}

export function readMemory(key: string): CachedPlace | null {
  const entry = memory.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memory.delete(key);
    return null;
  }
  // Refresh recency (Map preserves insertion order).
  memory.delete(key);
  memory.set(key, entry);
  return entry;
}

export function writeMemory(key: string, entry: CachedPlace): void {
  memory.set(key, entry);
  evictIfNeeded();
}

/**
 * Nearest cached label within `radiusM` of the point, regardless of which grid
 * cell it was written to. Grids always have boundaries; a fix that drifts across
 * one must still read the same place name instead of re-resolving (and possibly
 * flapping to a different landmark).
 */
export async function readDbCacheNear(
  lat: number,
  lng: number,
  radiusM: number,
): Promise<CachedPlace | null> {
  const latDelta = radiusM / 111_320;
  const lngDelta = radiusM / (111_320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  try {
    const { rows } = await query<{
      cell_key: string;
      label: string | null;
      provider: string;
      score: number | null;
      match_distance_m: number | null;
      expires_at: Date;
      latitude: number;
      longitude: number;
    }>(
      `select cell_key, label, provider, score, match_distance_m, expires_at, latitude, longitude
         from geocode_cache
        where expires_at > now()
          and latitude between $1 - $3 and $1 + $3
          and longitude between $2 - $4 and $2 + $4
        order by (latitude - $1) * (latitude - $1) + (longitude - $2) * (longitude - $2)
        limit 8`,
      [lat, lng, latDelta, lngDelta],
    );
    for (const row of rows) {
      const expiresAt = new Date(row.expires_at).getTime();
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) continue;
      const entry: CachedPlace = {
        placeLabel: row.label,
        provider: row.provider,
        score: row.score ?? 0,
        matchDistanceM: row.match_distance_m,
        expiresAt,
      };
      // Remember it under its own key so the exact-cell fast path hits next time.
      writeMemory(row.cell_key, entry);
      return entry;
    }
    return null;
  } catch {
    return null;
  }
}

export async function readDbCache(key: string): Promise<CachedPlace | null> {
  try {
    const { rows } = await query<{
      label: string | null;
      provider: string;
      score: number | null;
      match_distance_m: number | null;
      expires_at: Date;
    }>(
      `select label, provider, score, match_distance_m, expires_at
         from geocode_cache where cell_key = $1 limit 1`,
      [key],
    );
    const row = rows[0];
    if (!row) return null;
    const expiresAt = new Date(row.expires_at).getTime();
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
    const entry: CachedPlace = {
      placeLabel: row.label,
      provider: row.provider,
      score: row.score ?? 0,
      matchDistanceM: row.match_distance_m,
      expiresAt,
    };
    writeMemory(key, entry);
    return entry;
  } catch {
    // A cache read must never fail a geocode.
    return null;
  }
}

export async function writeDbCache(
  key: string,
  latitude: number,
  longitude: number,
  accuracyBucket: number,
  entry: CachedPlace,
): Promise<void> {
  writeMemory(key, entry);
  try {
    await query(
      `insert into geocode_cache
         (cell_key, latitude, longitude, accuracy_bucket, label, provider, score,
          match_distance_m, resolved_at, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, now(), to_timestamp($9 / 1000.0))
       on conflict (cell_key) do update set
         label = excluded.label,
         provider = excluded.provider,
         score = excluded.score,
         match_distance_m = excluded.match_distance_m,
         resolved_at = now(),
         expires_at = excluded.expires_at`,
      [
        key,
        latitude,
        longitude,
        accuracyBucket,
        entry.placeLabel,
        entry.provider,
        entry.score,
        entry.matchDistanceM,
        entry.expiresAt,
      ],
    );
  } catch {
    /* the memory cache still holds it */
  }
}

export async function pruneDbCache(): Promise<number> {
  try {
    const { rowCount } = await query(
      `delete from geocode_cache where expires_at < now() - interval '7 days'`,
    );
    return rowCount ?? 0;
  } catch {
    return 0;
  }
}

export interface CacheStats {
  memoryEntries: number;
  dbEntries: number;
  expiringSoon: number;
}

export async function cacheStats(): Promise<CacheStats> {
  let dbEntries = 0;
  let expiringSoon = 0;
  try {
    const { rows } = await query<{ total: string; soon: string }>(
      `select count(*)::text as total,
              count(*) filter (where expires_at < now() + interval '1 hour')::text as soon
         from geocode_cache where expires_at > now()`,
    );
    dbEntries = Number(rows[0]?.total ?? 0);
    expiringSoon = Number(rows[0]?.soon ?? 0);
  } catch {
    /* table may not exist on a very old schema */
  }
  return { memoryEntries: memory.size, dbEntries, expiringSoon };
}

/** Test helper. */
export function resetMemoryCache(): void {
  memory.clear();
}
