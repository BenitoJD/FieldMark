import {
  CustomCompetency,
  OrgReviewConfig,
} from '../../types';
import {
  DEFAULT_REVIEW_CONFIG,
} from '../../constants';

type RatingLabel = { value: number; label: string; color: string };
type OverallRating = { value: string; label: string; color: string };

const isRecord = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

const normalizeLabels = (raw: unknown): RatingLabel[] => {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l): l is Record<string, any> => isRecord(l) && typeof l.value === 'number' && typeof l.label === 'string')
    .map(l => ({
      value: Number(l.value),
      label: String(l.label),
      color: typeof l.color === 'string' && l.color ? l.color : 'bg-slate-500',
    }));
};

const normalizeCompetencies = (raw: unknown): CustomCompetency[] => {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is Record<string, any> => isRecord(c) && !!c.id && typeof c.name === 'string')
    .map(c => ({
      id: String(c.id),
      name: String(c.name),
      // Seeded/legacy competencies were stored without a description — keep the
      // field optional instead of letting render code crash on undefined.
      description: typeof c.description === 'string' ? c.description : '',
      behaviors: Array.isArray(c.behaviors)
        ? c.behaviors.filter((b: unknown): b is string => typeof b === 'string')
        : [],
    }));
};

const normalizeOverallRatings = (raw: unknown): OverallRating[] => {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is Record<string, any> => isRecord(r) && typeof r.value === 'string' && typeof r.label === 'string')
    .map(r => ({
      value: String(r.value),
      label: String(r.label),
      color: typeof r.color === 'string' && r.color ? r.color : 'bg-slate-500',
    }));
};

/**
 * The settings row stored in DB can hold an older/looser shape than
 * OrgReviewConfig (e.g. ratingScale saved as a bare array and no
 * overallRatings at all). Normalize before rendering so the review modules
 * never crash on missing/renamed fields.
 */
export const normalizeReviewConfig = (raw: unknown): OrgReviewConfig => {
  const source = isRecord(raw) ? raw : {};
  const fallback = DEFAULT_REVIEW_CONFIG;

  const competencies = normalizeCompetencies(source.competencies);
  const ratingLabels = Array.isArray(source.ratingScale)
    ? normalizeLabels(source.ratingScale)
    : normalizeLabels(isRecord(source.ratingScale) ? source.ratingScale.labels : null);
  const overallRatings = normalizeOverallRatings(source.overallRatings);

  const rawScale = isRecord(source.ratingScale) ? source.ratingScale : {};
  const min = typeof rawScale.min === 'number' ? rawScale.min : 1;
  const max = typeof rawScale.max === 'number'
    ? rawScale.max
    : Math.max(5, ...ratingLabels.map(l => l.value));

  return {
    competencies: competencies.length > 0 ? competencies : fallback.competencies,
    ratingScale: {
      min,
      max,
      labels: ratingLabels.length > 0 ? ratingLabels : fallback.ratingScale.labels,
    },
    overallRatings: overallRatings.length > 0 ? overallRatings : fallback.overallRatings,
  };
};

export default normalizeReviewConfig;
