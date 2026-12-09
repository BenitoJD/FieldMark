/**
 * Server-side vocabulary for the dual-camera attendance proof.
 *
 * The client sends stage/kind in the upload path and the capture metadata as
 * multipart text fields. Everything is validated here before it reaches SQL:
 * column names are selected from these maps (never from user input) and the
 * JSON metadata is size-limited.
 */

export const CAPTURE_MODES = ['CONCURRENT', 'SEQUENTIAL', 'SINGLE', 'MANUAL'] as const;
export type CaptureMode = (typeof CAPTURE_MODES)[number];

export const CAPTURE_STAGES = ['checkin', 'checkout'] as const;
export type CaptureStageKind = (typeof CAPTURE_STAGES)[number];

export const CAPTURE_PHOTO_KINDS = ['selfie', 'context'] as const;
export type CapturePhotoKind = (typeof CAPTURE_PHOTO_KINDS)[number];

export const isCaptureMode = (value: unknown): value is CaptureMode =>
  typeof value === 'string' && (CAPTURE_MODES as readonly string[]).includes(value);

export const isCaptureStage = (value: unknown): value is CaptureStageKind =>
  typeof value === 'string' && (CAPTURE_STAGES as readonly string[]).includes(value);

export const isCapturePhotoKind = (value: unknown): value is CapturePhotoKind =>
  typeof value === 'string' && (CAPTURE_PHOTO_KINDS as readonly string[]).includes(value);

/** attendance column that stores each photo path. Fixed map — no interpolation. */
export const PHOTO_COLUMNS: Record<CaptureStageKind, Record<CapturePhotoKind, string>> = {
  checkin: { selfie: 'selfie', context: 'context_photo' },
  checkout: { selfie: 'checkout_selfie', context: 'checkout_context_photo' },
};

/** attendance columns that describe how the pair was captured. */
export const CAPTURE_META_COLUMNS: Record<
  CaptureStageKind,
  { mode: string; skew: string; meta: string }
> = {
  checkin: { mode: 'capture_mode', skew: 'capture_skew_ms', meta: 'capture_meta' },
  checkout: {
    mode: 'checkout_capture_mode',
    skew: 'checkout_capture_skew_ms',
    meta: 'checkout_capture_meta',
  },
};

export const MAX_CAPTURE_META_BYTES = 4096;
export const MAX_CAPTURE_SKEW_MS = 10 * 60 * 1000;

/** "1200" -> 1200; invalid / negative / absurd -> null. */
export function parseCaptureSkew(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > MAX_CAPTURE_SKEW_MS) return null;
  return Math.round(value);
}

/**
 * Parse the capture_meta JSON field. Returns null when absent; throws on an
 * invalid payload so the route can answer 400 instead of silently storing junk.
 */
export function parseCaptureMeta(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new Error('captureMeta must be a JSON string');
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_CAPTURE_META_BYTES) {
    throw new Error('captureMeta is too large');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('captureMeta is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('captureMeta must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}
