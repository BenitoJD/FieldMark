/** Candidate scoring: how much a provider answer deserves to be the label. */

import { composeLabel, labelSpecificity } from './compose';
import type { PlaceCandidate, ProviderId, ProviderMatch } from './types';

/**
 * Trust is only a TIEBREAKER. Specificity (how much of the address chain a
 * provider actually knows) must dominate: an ArcGIS administrative area is not
 * better than the village name OSM knows just because of where it came from.
 */
const PROVIDER_TRUST: Record<ProviderId, number> = {
  arcgis: 2,
  photon: 2,
  nominatim: 1,
  bigdatacloud: 0,
};

/**
 * A provider answer must be this close to the requested point before its POI
 * name is trusted. Providers happily match "the temple in the next village"
 * for a rural coordinate; a wrong landmark is worse than a plain village name.
 */
export const POI_MAX_DISTANCE_M = 250;
const POI_NEAR_DISTANCE_M = 80;

export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Turn one provider match into a scored candidate, or null when the match is
 * unusable (no parts, or a POI that is nowhere near the requested point).
 */
export function toCandidate(match: ProviderMatch, lat: number, lng: number): PlaceCandidate | null {
  const distance =
    match.matchLat !== null && match.matchLng !== null
      ? distanceMeters(lat, lng, match.matchLat, match.matchLng)
      : null;

  // Reject a POI match that is far away: that is a different place.
  if (match.isPoi && distance !== null && distance > POI_MAX_DISTANCE_M) return null;

  // Score the label we would actually store, not a partial one: a provider that
  // knows the village + PIN + district must outrank one that only knows a
  // neighbouring "locality" name.
  const label = composeLabel(match.parts);
  let score = labelSpecificity(label);
  score += PROVIDER_TRUST[match.provider];
  if (match.isPoi && distance !== null && distance <= POI_NEAR_DISTANCE_M) score += 5;
  else if (match.isPoi && distance !== null && distance <= POI_MAX_DISTANCE_M) score += 2;
  if (match.hasRoad) score += 2;
  // A non-POI match legitimately has its centroid far away (a taluk is large),
  // so only a very distant match loses a little confidence.
  if (distance !== null && distance > 2000) score -= 2;

  return {
    provider: match.provider,
    parts: match.parts,
    isPoi: match.isPoi,
    hasRoad: match.hasRoad,
    matchDistanceM: distance,
    score,
  };
}

const componentCount = (candidate: PlaceCandidate): number => {
  const label = composeLabel(candidate.parts);
  return label ? label.split(',').length : 0;
};

/**
 * Highest-scoring candidate. On a near-tie (within one point) prefer the more
 * complete address chain: "Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu,
 * 629002, India" is a better trail label than "Navalkadu, Thovalai, Tamil Nadu,
 * 629002, India" even when their scores are one apart.
 */
export function pickBest(candidates: Array<PlaceCandidate | null>): PlaceCandidate | null {
  let best: PlaceCandidate | null = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (!best) {
      best = candidate;
      continue;
    }
    if (candidate.score > best.score) {
      best = candidate;
      continue;
    }
    if (
      candidate.score >= best.score - 1 &&
      componentCount(candidate) > componentCount(best)
    ) {
      best = candidate;
    }
  }
  return best;
}

/** At or above this, the answer already carries a POI or a street: stop asking. */
export const GOOD_ENOUGH_SCORE = 9;

/**
 * At or above this, a stored label is accepted as-is. It is deliberately one
 * point below GOOD_ENOUGH_SCORE: a village/area label (no landmark, but a full
 * address chain) should stop being re-resolved after the first pass, otherwise
 * every trail read would keep asking the providers for a landmark that does not
 * exist in OSM at that coordinate.
 */
export const UPGRADE_BELOW_SCORE = 8;
