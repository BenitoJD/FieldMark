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

// ~22 m grid cell (0.0002 deg ≈ 22.2 m at the equator). Finer than the old
// 55 m cell so two nearby stops (a temple and the shop across the road) no
// longer collapse onto one cached name.
const CELL_SCALE = 5000;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 4000;
const OFFICE_CACHE_TTL_MS = 60 * 1000;
const PROVIDER_TIMEOUT_MS = 4500;
const JOB_MIN_GAP_MS = 250;
const NOMINATIM_MIN_INTERVAL_MS = 1100;
// geocoded again instead of inheriting the previous point's name.
const DB_NEIGHBOR_DEG = 0.00025;

interface PlaceCandidate {
  provider: string;
  label: string;
  score: number;
}

const addressCache = new Map<string, { address: string; expiresAt: number }>();
const inflightCells = new Map<string, Promise<string | null>>();
const officeCache = new Map<string, { offices: OfficeGeofence[]; expiresAt: number }>();
// Cells already re-geocoded from a coarse label, so a GET cannot trigger the
// same expensive upgrade twice in one process lifetime.
const upgradedCells = new Set<string>();
const MAX_UPGRADED_CELLS = 5000;

let jobChain: Promise<void> = Promise.resolve();
let lastJobAt = 0;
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

/** Normalise a provider label: dedupe repeated parts, tidy India, cap length. */
export function normalisePlaceLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => (/^(ind|india)$/i.test(p) ? "India" : p));
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(part);
  }
  if (unique.length === 0) return null;
  return unique.join(", ").slice(0, 300);
}

/**
 * Score how useful a label is for a duty trail. Higher is better:
 *  - a named POI or a street means the pin is at a real place
 *  - locality/city/postcode/admin parts add trust
 *  - very short or generic labels lose
 */
export function scorePlaceLabel(
  label: string | null,
  hints: { hasPoi?: boolean; hasRoad?: boolean; hasPostcode?: boolean } = {},
): number {
  if (!label) return 0;
  const parts = label.split(",").map((p) => p.trim()).filter(Boolean);
  let score = Math.min(parts.length, 8);
  if (hints.hasPoi) score += 4;
  if (hints.hasRoad) score += 3;
  if (hints.hasPostcode) score += 1;
  return score;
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
): Promise<{ address: string; distanceM: number } | null> {
  try {
    const { rows } = await query<{ address: string; latitude: number; longitude: number }>(
      `select address, latitude, longitude from location_pings
        where organization_id = $1
          and address is not null and address <> ''
          and latitude between $2 - $4 and $2 + $4
          and longitude between $3 - $4 and $3 + $4
        order by captured_at desc limit 5`,
      [orgId, lat, lng, DB_NEIGHBOR_DEG],
    );
    let best: { address: string; distanceM: number } | null = null;
    for (const row of rows) {
      const addr = row.address?.trim();
      if (!addr) continue;
      const dist = haversineMeters(lat, lng, Number(row.latitude), Number(row.longitude));
      if (!best || dist < best.distanceM) best = { address: addr, distanceM: dist };
    }
    return best;
  } catch {
    return null;
  }
}

async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<any | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", ...headers },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * ArcGIS World Geocoding Service — free, keyless, and by far the most
 * detailed for Indian addresses: returns the actual POI / street / ward
 * (e.g. "Sri Sudalai Madaswamy Temple, Hindu College South Street, Melmidalam,
 * Ponnappa Nadar Nagar, Kanyakumari, Tamil Nadu, 629002, India") where OSM
 * only knows the neighbourhood.
 */
async function arcgisReverse(lat: number, lng: number): Promise<PlaceCandidate | null> {
  const data = await fetchJson(
    "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode?f=json&langCode=en&location=" +
      encodeURIComponent(`${lng},${lat}`),
  );
  const addr = data?.address;
  if (!addr) return null;
  const label = normalisePlaceLabel(String(addr.LongLabel || addr.Match_addr || addr.ShortLabel || ""));
  if (!label) return null;
  const addrType = String(addr.Addr_type || "");
  // Only true POI/street matches earn the specificity bonus; a bare "Locality"
  // answer (an admin region) must not outrank a village/POI name from Photon.
  const hasPoi = addrType === "POI" || addrType === "PointAddress";
  const hasRoad = Boolean(addr.Address) || addrType === "StreetName";
  const hasPostcode = /\b\d{6}\b/.test(label);
  return {
    provider: "arcgis",
    label,
    score: scorePlaceLabel(label, { hasPoi, hasRoad, hasPostcode }) + (hasPoi ? 2 : 0),
  };
}

/** Photon (Komoot/OSM) — also POI and street aware, good cross-check. */
async function photonReverse(lat: number, lng: number): Promise<PlaceCandidate | null> {
  const data = await fetchJson(
    "https://photon.komoot.io/reverse?lang=en&limit=1&lat=" + encodeURIComponent(String(lat)) + "&lon=" + encodeURIComponent(String(lng)),
  );
  const props = data?.features?.[0]?.properties;
  if (!props) return null;
  const parts = [
    props.name,
    props.street,
    props.locality,
    props.district,
    props.city,
    props.county,
    props.state,
    props.postcode,
    props.country,
  ].filter((p: unknown) => typeof p === "string" && p.trim().length > 0) as string[];
  const label = normalisePlaceLabel(parts.join(", "));
  if (!label) return null;
  return {
    provider: "photon",
    label,
    score: scorePlaceLabel(label, {
      hasPoi: typeof props.name === "string" && props.name.trim().length > 0 && props.osm_key !== "place",
      hasRoad: typeof props.street === "string" && props.street.trim().length > 0,
      hasPostcode: typeof props.postcode === "string" && props.postcode.trim().length > 0,
    }),
  };
}

/** Nominatim (OSM) — reliable fallback; neighbourhood level in most of India. */
async function nominatimReverse(lat: number, lng: number): Promise<PlaceCandidate | null> {
  const waitMs = NOMINATIM_MIN_INTERVAL_MS - (Date.now() - lastNominatimCallAt);
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  lastNominatimCallAt = Date.now();
  const data = await fetchJson(
    "https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=" +
      encodeURIComponent(String(lat)) +
      "&lon=" +
      encodeURIComponent(String(lng)),
    { "Accept-Language": "en", "User-Agent": "GraceWood-HR/1.2 (attendance verification)" },
  );
  const label = normalisePlaceLabel(data?.display_name);
  if (!label) return null;
  const a = data?.address || {};
  return {
    provider: "nominatim",
    label,
    score: scorePlaceLabel(label, {
      hasPoi: Boolean(a.amenity || a.tourism || a.shop || a.building),
      hasRoad: Boolean(a.road || a.pedestrian || a.footway),
      hasPostcode: Boolean(a.postcode),
    }),
  };
}

/** BigDataCloud — free keyless locality/admin fallback (no street detail). */
async function bigDataCloudReverse(lat: number, lng: number): Promise<PlaceCandidate | null> {
  const data = await fetchJson(
    "https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=en&latitude=" +
      encodeURIComponent(String(lat)) +
      "&longitude=" +
      encodeURIComponent(String(lng)),
  );
  if (!data) return null;
  const locality = data.locality || data.city || data.principalSubdivision;
  const parts = [locality, data.city, data.principalSubdivision, data.postcode, data.countryName].filter(
    (p: unknown, i: number, arr: unknown[]) =>
      typeof p === "string" && p.trim().length > 0 && arr.indexOf(p) === i,
  ) as string[];
  const label = normalisePlaceLabel(parts.join(", "));
  if (!label) return null;
  return {
    provider: "bigdatacloud",
    label,
    score: scorePlaceLabel(label, { hasPostcode: Boolean(data.postcode) }) - 3,
  };
}

function pickBest(candidates: Array<PlaceCandidate | null>): PlaceCandidate | null {
  let best: PlaceCandidate | null = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (!best || candidate.score > best.score) best = candidate;
  }
  return best;
}

/**
 * Resolve the most specific human label for one coordinate pair.
 *
 * Provider chain (all free/keyless): ArcGIS + Photon in parallel because both
 * return POI/street level detail; Nominatim and BigDataCloud are added only
 * when those two come back thin, so a normal ping costs two requests and a
 * hard coordinate still resolves to at least a locality.
 */
async function fetchBestPlace(lat: number, lng: number): Promise<string | null> {
  const primary = pickBest(await Promise.all([arcgisReverse(lat, lng), photonReverse(lat, lng)]));
  // 9 ≈ POI + road + city/state/postcode: detailed enough to stop here.
  if (primary && primary.score >= 9) return primary.label;
  const secondary = pickBest(
    await Promise.all([nominatimReverse(lat, lng), bigDataCloudReverse(lat, lng)]),
  );
  return pickBest([primary, secondary])?.label ?? null;
}

async function runSerialisedJob<T>(job: () => Promise<T>): Promise<T> {
  const wait = JOB_MIN_GAP_MS - (Date.now() - lastJobAt);
  const start = wait > 0 ? new Promise((r) => setTimeout(r, wait)) : Promise.resolve();
  const task = jobChain.then(async () => {
    await start;
    lastJobAt = Date.now();
    return job();
  });
  jobChain = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

/**
 * Resolve a human-readable location name for one coordinate pair:
 *   1. in-memory ~22 m grid cache (instant)
 *   2. nearby already-geocoded ping in PostgreSQL (instant, <= ~27 m)
 *   3. serialised multi-provider lookup (ArcGIS/Photon, then OSM/BigDataCloud)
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
    // Strip any previously prepended office prefix before caching the raw place.
    const rawPlace =
      officeName && nearby.address.startsWith(`${officeName} · `)
        ? nearby.address.slice(officeName.length + 3)
        : nearby.address;
    setCachedPlace(key, rawPlace);
    return formatPingAddress(officeName, rawPlace);
  }

  if (!allowExternal) return officeName;

  let pending = inflightCells.get(key);
  if (!pending) {
    pending = runSerialisedJob(() => fetchBestPlace(lat, lng))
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

/**
 * True when a stored address is too coarse to describe the actual place
 * (e.g. the old Nominatim "Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu,
 * 629002, India" for a specific shop). Such rows are worth one upgrade pass
 * with the POI-aware providers.
 */
export function shouldUpgradeAddress(address: string | null | undefined): boolean {
  if (!address) return true;
  const parts = address
    .replace(/^[^·]*·\s*/, '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 4) return true;
  // A label with a house number / shop-style name and a road is already good.
  const hasNumber = parts.some((p) => /^\d+[A-Za-z]?$/.test(p));
  return !hasNumber && parts.length < 6;
}

/** Persist resolved addresses back to location_pings (never throws). */
async function persistAddress(ids: string[], address: string): Promise<void> {
  if (ids.length === 0 || !address) return;
  try {
    await query("update location_pings set address = $1 where id = any($2::uuid[]) and (address is null or address = '')", [
      address,
      ids,
    ]);
  } catch {
    /* coordinates remain as fallback */
  }
}

/** Overwrite a coarse stored address with a more specific one. */
async function replaceAddress(ids: string[], address: string): Promise<void> {
  if (ids.length === 0 || !address) return;
  try {
    await query('update location_pings set address = $1 where id = any($2::uuid[])', [address, ids]);
  } catch {
    /* coordinates remain as fallback */
  }
}

function markUpgraded(key: string): void {
  upgradedCells.add(key);
  if (upgradedCells.size > MAX_UPGRADED_CELLS) upgradedCells.clear();
}

/**
 * Resolve and persist missing addresses for a set of pings, grouped by ~22 m
 * grid cell so stationary points share one lookup.
 *
 * With maxInlineExternal > 0 (GET /api/pings) up to that many unique cells are
 * awaited so the response already carries worded addresses; the rest finish in
 * the background.
 */
export async function hydratePingAddresses(
  orgId: string,
  pings: PingAddressInput[],
  options: { maxInlineExternal?: number; inlineTimeoutMs?: number; upgradeCoarse?: boolean } = {},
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

  // Rows whose stored label is too coarse (old neighbourhood-level Nominatim
  // result) are re-resolved once and upgraded when the POI-aware providers know
  // something better. Two extra upgrades per request keep GET latency bounded.
  const upgradeGroups: Array<{ key: string; lat: number; lng: number; ids: string[] }> = [];
  if (options.upgradeCoarse) {
    for (const p of pings) {
      if (!p.address || !shouldUpgradeAddress(p.address)) continue;
      const key = cellKey(p.latitude, p.longitude);
      if (upgradedCells.has(key) || addressCache.has(key)) continue;
      const existing = upgradeGroups.find((g) => g.key === key);
      if (existing) existing.ids.push(p.id);
      else upgradeGroups.push({ key, lat: p.latitude, lng: p.longitude, ids: [p.id] });
    }
  }
  let upgradesLeft = options.upgradeCoarse ? 2 : 0;
  const upgradeDeadline = Date.now() + Math.min(options.inlineTimeoutMs ?? 6000, 5000);
  for (const group of upgradeGroups) {
    if (upgradesLeft <= 0 || Date.now() >= upgradeDeadline) break;
    upgradesLeft -= 1;
    markUpgraded(group.key);
    const better = await resolveCoordinateAddress(orgId, group.lat, group.lng, {
      allowExternal: true,
      offices,
    });
    if (!better) continue;
    const currentScore = scorePlaceLabel(
      pings.find((p) => group.ids.includes(p.id))?.address ?? null,
    );
    if (scorePlaceLabel(better) >= currentScore + 2) {
      for (const id of group.ids) resolved.set(id, better);
      void replaceAddress(group.ids, better);
    }
  }

  const maxInlineExternal = options.maxInlineExternal ?? 0;
  const inlineTimeoutMs = options.inlineTimeoutMs ?? 6000;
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
      const rawPlace =
        officeName && nearby.address.startsWith(`${officeName} · `)
          ? nearby.address.slice(officeName.length + 3)
          : nearby.address;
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
      const remainingMs = Math.max(1000, deadline - Date.now());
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
        // Show the office name immediately while the street address resolves.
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
    })().catch(() => {
      /* background geocode must never crash the server */
    });
  }

  return resolved;
}

/** Test helper: reset in-memory caches between unit tests. */
export function _resetGeocodeCachesForTest(): void {
  addressCache.clear();
  inflightCells.clear();
  officeCache.clear();
  jobChain = Promise.resolve();
  lastJobAt = 0;
  lastNominatimCallAt = 0;
}
