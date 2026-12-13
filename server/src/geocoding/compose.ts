/** Deterministic label composition from structured address parts. */

import type { PlaceParts } from './types';

const clean = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  // Providers sometimes echo the PIN as a number-ish string with spaces.
  return trimmed;
};

/** Normalise a country name/abbreviation so the tail of a label is stable. */
const normaliseCountry = (value: string): string =>
  /^(ind|india)$/i.test(value) ? 'India' : value;

/**
 * Compose the ordered address components:
 *   landmark, building, road, locality, suburb, city, district, state, PIN, country
 *
 * - parts a provider does not know are skipped (never "null")
 * - duplicates are removed case-insensitively but keep their first casing
 * - commas inside a part are flattened so the separator stays unambiguous
 * - the result is capped so it fits one card row
 */
export function composeLabel(parts: PlaceParts, maxLength = 220): string | null {
  const ordered = [
    clean(parts.landmark),
    clean(parts.building),
    clean(parts.road),
    clean(parts.locality),
    clean(parts.suburb),
    clean(parts.city),
    clean(parts.district),
    clean(parts.state),
    clean(parts.postcode),
    clean(parts.country) ? normaliseCountry(clean(parts.country)!) : null,
  ];

  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of ordered) {
    if (!raw) continue;
    const part = raw.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    if (!part) continue;
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    // "Nagercoil, Nagercoil" also arrives as city + district with different
    // case around the same name: skip a part that is already a substring of
    // the previous component (e.g. district "Kanyakumari" after city
    // "Kanyakumari" is legal, but "Nagercoil" repeated is not).
    if (kept.some((existing) => existing.toLowerCase() === key)) continue;
    seen.add(key);
    kept.push(part);
  }

  if (kept.length === 0) return null;
  let label = kept.join(', ');
  if (label.length > maxLength) {
    // Drop least-specific components until it fits.
    while (kept.length > 1 && kept.join(', ').length > maxLength) kept.pop();
    label = kept.join(', ');
  }
  return label.slice(0, maxLength);
}

/**
 * How detailed a composed label is, 0..10. Used to decide whether a stored
 * address is worth upgrading and whether a fresh provider answer is worth
 * more requests.
 */
export function labelSpecificity(label: string | null | undefined): number {
  if (!label) return 0;
  const parts = label
    .replace(/^[^·]*·\s*/, '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return 0;
  let score = Math.min(parts.length, 8);
  if (parts.some((part) => /\d{6}/.test(part))) score += 1;
  // A house number / shop-style name as the first component means the label
  // identifies a building, not just an area.
  if (parts[0] && parts[0].length > 2 && !/^\d+$/.test(parts[0])) score += 1;
  return Math.min(score, 10);
}

/** Prefix an office geofence name onto a place label without duplicating it. */
export function withOfficePrefix(officeName: string | null, placeLabel: string | null): string | null {
  const office = officeName?.trim() || null;
  const place = placeLabel?.trim() || null;
  if (office && place) {
    if (place.toLowerCase().startsWith(office.toLowerCase())) return place.slice(0, 300);
    return `${office} · ${place}`.slice(0, 300);
  }
  return office ?? place;
}
