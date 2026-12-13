import { query } from './db';

export interface OfficeGeofence {
  name: string;
  lat: number;
  lng: number;
  radius: number;
}

export interface PingAddressInput {
  id: string;
  latitude: number;
  longitude: number;
  address?: string | null;
}

// ~55 m grid cell at the equator (0.0005 deg ≈ 55.6 m). Stationary pings at
// the same work site collapse onto one cache entry and one Nominatim call.
const CELL_SCALE = 2000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 2000;
const OFFICE_CACHE_TTL_MS = 60 * 1000;
const NOMINATIM_MIN_INTERVAL_MS = 1100;
const NOMINATIM_TIMEOUT_MS = 6000;
const DB_NEIGHBOR_DEG = 0.0005;

const addressCache = new Map<string, { address: string; expiresAt: number }>();
const inflightCells = new Map<string, Promise<string | null>>();
const officeCache = new Map<string, { offices: OfficeGeofence[]; expiresAt: number }>();

let nominatimChain: Promise<void> = Promise.resolve();
let lastNominatimCallAt = 0;

export function cellKey(lat: number, lng: number): string {
  const rLat = Math.round(lat * CELL_SCALE) / CELL_SCALE;
  const rLng = Math.round(lng * CELL_SCALE) / CELL_SCALE;
  return `${rLat.toFixed(4)},${rLng.toFixed(4)}`;
}

/** Haversine distance in meters between two WGS-84 coordinates. */
export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function matchOfficeGeofence(
  lat: number,
  lng: number,
  offices: OfficeGeofence[],
): string | null {
  let bestName: string | null = null;
  let bestDistance = Infinity;
  for (const office of offices) {
    if (!office?.name || !Number.isFinite(office.lat) || !Number.isFinite(office.lng)) continue;
    const radius = Number.isFinite(office.radius) && office.radius > 0 ? office.radius : 200;
    const dist = haversineMeters(lat, lng, office.lat, office.lng);
    if (dist <= radius && dist < bestDistance) {
      bestDistance = dist;
      bestName = office.name.trim();
    }
  }
  return bestName;
}

/** Combine an optional office geofence name with a reverse-geocoded place string. */
export function formatPingAddress(officeName: string | null, placeName: string | null): string | null {
  const office = officeName?.trim() || null;
  const place = placeName?.trim() || null;
  if (office && place) {
    if (place.toLowerCase().startsWith(office.toLowerCase())) return place.slice(0, 300);
    return `${office} · ${place}`.slice(0, 300);
  }
  if (office) return office.slice(0, 300);
  if (place) return place.slice(0, 300);
  return null;
}

function getCachedPlace(key: string): string | null {
  const entry = addressCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    addressCache.delete(key);
    return null;
  }
  return entry.address;
}

function setCachedPlace(key: string, address: string): void {
  addressCache.set(key, { address, expiresAt: Date.now() + CACHE_TTL_MS });
  if (addressCache.size <= CACHE_MAX_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of addressCache) {
    if (v.expiresAt <= now) addressCache.delete(k);
  }
  if (addressCache.size > CACHE_MAX_ENTRIES) {
    const oldest = addressCache.keys().next().value;
    if (oldest) addressCache.delete(oldest);
  }
}

async function loadOrgOffices(orgId: string): Promise<OfficeGeofence[]> {
  const cached = officeCache.get(orgId);
  if (cached && cached.expiresAt > Date.now()) return cached.offices;
  try {
    const { rows } = await query<{ value: string | null }>(
      "select value from settings where organization_id = $1 and key = 'app_config' limit 1",
      [orgId],
    );
    const raw = rows[0]?.value;
    const parsed = raw ? JSON.parse(raw) : null;
    const list = Array.isArray(parsed?.officeLocations) ? parsed.officeLocations : [];
    const offices: OfficeGeofence[] = list
      .map((o: any) => ({
        name: typeof o?.name === 'string' ? o.name.trim() : '',
        lat: Number(o?.lat),
        lng: Number(o?.lng),
        radius: Number(o?.radius) || 200,
      }))
      .filter((o: OfficeGeofence) => o.name.length > 0 && Number.isFinite(o.lat) && Number.isFinite(o.lng));
    officeCache.set(orgId, { offices, expiresAt: Date.now() + OFFICE_CACHE_TTL_MS });
    return offices;
  } catch {
    return cached?.offices ?? [];
  }
}

async function findNearbyStoredAddress(
  orgId: string,
  lat: number,
  lng: number,
): Promise<string | null> {
  try {
    const { rows } = await query<{ address: string }>(
      `select address from location_pings
        where organization_id = $1
          and address is not null and address <> ''
          and latitude between $2 - $4 and $2 + $4
          and longitude between $3 - $4 and $3 + $4
        order by captured_at desc limit 1`,
      [orgId, lat, lng, DB_NEIGHBOR_DEG],
    );
    return rows[0]?.address?.trim() || null;
  } catch {
    return null;
  }
}

/** Single polite Nominatim reverse-geocode request (serialized at <= 1 req/s). */
async function fetchNominatimAddress(lat: number, lng: number): Promise<string | null> {
  const run = async (): Promise<string | null> => {
    const waitMs = NOMINATIM_MIN_INTERVAL_MS - (Date.now() - lastNominatimCallAt);
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    lastNominatimCallAt = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), NOMINATIM_TIMEOUT_MS);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&zoom=18&addressdetails=1`,
        {
          headers: {
            'Accept-Language': 'en',
            'User-Agent': 'GraceWood-HR/1.2 (attendance verification)',
          },
          signal: ctrl.signal,
        },
      );
      if (!res.ok) return null;
      const data: any = await res.json();
      if (data?.display_name) return String(data.display_name).trim().slice(0, 300);
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const task = nominatimChain.then(run, run);
  nominatimChain = task.then(() => undefined, () => undefined);
  return task;
}

/**
 * Resolve a human-readable location name for one coordinate pair:
 *   1. in-memory ~55 m grid cache (instant)
 *   2. nearby already-geocoded ping in PostgreSQL (instant)
 *   3. rate-limited OpenStreetMap Nominatim lookup (deduplicated per cell)
 * Combined with any matching configured office geofence name.
 */
export async function resolveCoordinateAddress(
  orgId: string,
  lat: number,
  lng: number,
  options: { allowExternal?: boolean; offices?: OfficeGeofence[] } = {},
): Promise<string | null> {
  const { allowExternal = true } = options;
  const offices = options.offices ?? (await loadOrgOffices(orgId));
  const officeName = matchOfficeGeofence(lat, lng, offices);
  const key = cellKey(lat, lng);

  const cached = getCachedPlace(key);
  if (cached) return formatPingAddress(officeName, cached);

  const nearby = await findNearbyStoredAddress(orgId, lat, lng);
  if (nearby) {
    // Strip any previously prepended office prefix before caching the raw cell.
    const rawPlace = officeName && nearby.startsWith(`${officeName} · `)
      ? nearby.slice(officeName.length + 3)
      : nearby;
    setCachedPlace(key, rawPlace);
    return formatPingAddress(officeName, rawPlace);
  }

  if (!allowExternal) {
    return officeName;
  }

  let pending = inflightCells.get(key);
  if (!pending) {
    pending = fetchNominatimAddress(lat, lng)
      .then((place) => {
        if (place) setCachedPlace(key, place);
        return place;
      })
      .finally(() => {
        inflightCells.delete(key);
      });
    inflightCells.set(key, pending);
  }
  const place = await pending;
  return formatPingAddress(officeName, place);
}

/** Persist resolved addresses back to location_pings (never throws). */
async function persistAddress(ids: string[], address: string): Promise<void> {
  if (ids.length === 0 || !address) return;
  try {
    await query('update location_pings set address = $1 where id = any($2::uuid[]) and (address is null or address = \'\')', [
      address,
      ids,
    ]);
  } catch {
    /* coordinates remain as fallback */
  }
}

/**
 * Resolve and persist missing addresses for a set of pings, grouped by ~55 m
 * grid cell so stationary points share one lookup.
 *
 * When maxInlineExternal > 0 (used by GET /api/pings), awaits up to that many
 * unique external Nominatim lookups so the response returns worded addresses
 * immediately; any remaining uncached cells finish in the background.
 */
export async function hydratePingAddresses(
  orgId: string,
  pings: PingAddressInput[],
  options: { maxInlineExternal?: number; inlineTimeoutMs?: number } = {},
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const missing = pings.filter(
    (p) => !p.address && Number.isFinite(p.latitude) && Number.isFinite(p.longitude),
  );
  if (missing.length === 0) return resolved;

  const offices = await loadOrgOffices(orgId);
  const groups = new Map<string, { lat: number; lng: number; ids: string[] }>();
  for (const p of missing) {
    const key = cellKey(p.latitude, p.longitude);
    const existing = groups.get(key);
    if (existing) existing.ids.push(p.id);
    else groups.set(key, { lat: p.latitude, lng: p.longitude, ids: [p.id] });
  }

  const maxInlineExternal = options.maxInlineExternal ?? 0;
  const inlineTimeoutMs = options.inlineTimeoutMs ?? 4500;
  const deadline = Date.now() + inlineTimeoutMs;
  let externalCount = 0;
  const backgroundGroups: Array<{ lat: number; lng: number; ids: string[] }> = [];

  for (const [key, group] of groups) {
    const officeName = matchOfficeGeofence(group.lat, group.lng, offices);
    const cached = getCachedPlace(key);
    if (cached) {
      const addr = formatPingAddress(officeName, cached);
      if (addr) {
        for (const id of group.ids) resolved.set(id, addr);
        void persistAddress(group.ids, addr);
        continue;
      }
    }
    const nearby = await findNearbyStoredAddress(orgId, group.lat, group.lng);
    if (nearby) {
      const rawPlace = officeName && nearby.startsWith(`${officeName} · `)
        ? nearby.slice(officeName.length + 3)
        : nearby;
      setCachedPlace(key, rawPlace);
      const addr = formatPingAddress(officeName, rawPlace);
      if (addr) {
        for (const id of group.ids) resolved.set(id, addr);
        void persistAddress(group.ids, addr);
        continue;
      }
    }

    if (externalCount < maxInlineExternal && Date.now() < deadline) {
      externalCount += 1;
      const remainingMs = Math.max(500, deadline - Date.now());
      const addr = await Promise.race([
        resolveCoordinateAddress(orgId, group.lat, group.lng, { allowExternal: true, offices }),
        new Promise<null>((r) => setTimeout(() => r(null), remainingMs)),
      ]);
      if (addr) {
        for (const id of group.ids) resolved.set(id, addr);
        void persistAddress(group.ids, addr);
      } else if (officeName) {
        for (const id of group.ids) resolved.set(id, officeName);
        backgroundGroups.push(group);
      } else {
        backgroundGroups.push(group);
      }
    } else {
      if (officeName) {
        // Return office name immediately while full street address resolves.
        for (const id of group.ids) resolved.set(id, officeName);
      }
      backgroundGroups.push(group);
    }
  }

  if (backgroundGroups.length > 0) {
    void (async () => {
      for (const group of backgroundGroups) {
        const addr = await resolveCoordinateAddress(orgId, group.lat, group.lng, {
          allowExternal: true,
          offices,
        });
        if (addr) await persistAddress(group.ids, addr);
      }
    })().catch(() => { /* background geocode must never crash the server */ });
  }

  return resolved;
}

/** Test helper: reset in-memory caches between unit tests. */
export function _resetGeocodeCachesForTest(): void {
  addressCache.clear();
  inflightCells.clear();
  officeCache.clear();
  lastNominatimCallAt = 0;
}
