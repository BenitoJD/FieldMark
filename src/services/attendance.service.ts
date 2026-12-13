
import { todayYMD, toYMD, orgWallClockToISO, getOrgTimeZone, hmInTimeZone } from '../utils/date';
import { api, uploadFile } from './api';
import { apiClient, dedupe } from './api.client';
import { Attendance, OvertimeStatus } from '../types';
import { workdaySessionManager } from './workday/workdaySessionManager';
import { ReconcileResult } from './workday/workdaySessionManager.types';
import { convertToWebP } from '../utils/imageConvert';
import { checkInSyncQueue, classifySyncError } from './attendance/syncQueue';
import { CheckInSyncEntry } from './attendance/syncQueue.types';
import type {
  CaptureMetadata,
  CaptureMode,
  CapturePhotoKind,
  CaptureStageKind,
} from './dualCamera/types';

const SELFIE_WEBP_QUALITY = 0.65;
const SELFIE_MAX_DIMENSION = 720;

// Cache keyed by query window: "sinceDate|untilDate|employeeId"
const attCache = new Map<string, { data: Attendance[]; ts: number }>();
const ATT_CACHE_TTL = 2 * 60 * 1000;

// ─── Offline check-in queue notifications ─────────────────────────────────────
// The queue itself lives in ./attendance/syncQueue (localStorage). This module
// owns the "did it reach the server?" classification and broadcasts changes so
// any mounted UI (attendance page, layout) can show offline/sync feedback and
// refresh its data. Never throws: UI feedback must not break a punch.

/** Window event emitted when a punch is queued offline or the queue drains. */
export const CHECKIN_SYNC_EVENT = 'gw-checkin-sync';

export interface CheckInSyncEventDetail {
  /** Queued punches successfully replayed to the server in this drain. */
  drained: number;
  /** Punches still waiting to sync (PENDING + IN_FLIGHT). */
  remaining: number;
  /** Punches the drain loop gave up on (DEAD_LETTER) — needs manual help. */
  deadLettered: number;
  /** True when a new punch was added to the queue (offline / 5xx). */
  enqueued: boolean;
  /** True when the drain loop was skipped because the device reports offline. */
  skippedOffline?: boolean;
}

/** Snapshot of the persisted queue. Safe when localStorage is unavailable. */
const queueSnapshot = (): { remaining: number; deadLettered: number } => {
  let remaining = 0;
  let deadLettered = 0;
  try {
    for (const entry of checkInSyncQueue.list()) {
      if (entry.status === 'DEAD_LETTER') deadLettered += 1;
      else remaining += 1;
    }
  } catch {
    /* storage unavailable (private mode / SSR) — treat as empty */
  }
  return { remaining, deadLettered };
};

const emitQueueEvent = (
  detail: Pick<CheckInSyncEventDetail, 'drained' | 'enqueued'> & { skippedOffline?: boolean },
): void => {
  try {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent<CheckInSyncEventDetail>(CHECKIN_SYNC_EVENT, {
        detail: { ...queueSnapshot(), ...detail },
      }),
    );
  } catch {
    /* no window (tests / SSR) */
  }
};

/** How many offline punches are still waiting to be replayed to the server. */
export const getPendingCheckInCount = (): number => queueSnapshot().remaining;

/** How many queued punches the drain loop gave up on. */
export const getDeadLetterCheckInCount = (): number => queueSnapshot().deadLettered;

/**
 * True when saveAttendance failed but the punch was persisted in the local
 * queue and will be replayed automatically. queuedOffline distinguishes a true
 * network outage (nothing reached the server) from a transient 5xx.
 */
export const isQueuedPunchError = (err: any): boolean =>
  Boolean(err && typeof err === 'object' && (err as any).queued === true);

export const isOfflinePunchError = (err: any): boolean =>
  Boolean(
    err && typeof err === 'object' && (err as any).queued === true && (err as any).queuedOffline === true,
  );

export interface DrainCheckInResult {
  drained: number;
  remaining: number;
  deadLettered: number;
  skippedOffline: boolean;
}

// Single-flight guard: the layout, the attendance page and the browser online
// event can all ask for a drain at the same moment. Concurrent replays would
// race on the same localStorage entry, so share one promise.
let drainInFlight: Promise<DrainCheckInResult> | null = null;

const emptyDrainResult = (): DrainCheckInResult => ({ drained: 0, ...queueSnapshot(), skippedOffline: false });

const DEFAULT_DAYS = 30;
const daysAgoISO = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return toYMD(d);
};

export interface GetAttendanceOptions {
  since?: string;
  until?: string;
  employeeId?: string;
  maxRows?: number;
  skipSelfieUrls?: boolean;
}

// ─── Async attendance photo uploads ───────────────────────────────────────────
// Every punch carries up to two photos: the front (identity) selfie and the
// rear (environment) context photo. Check-out captures the same pair again.
// Each upload is retried independently and persisted to localStorage until it
// succeeds (7 days), so an offline punch still receives its proof later.

export interface AttendancePhotoInput {
  selfie?: string | null;
  contextPhoto?: string | null;
  captureMode?: CaptureMode;
  captureSkewMs?: number;
  captureMeta?: CaptureMetadata;
}

interface PendingPhoto {
  recordId: string;
  stage: CaptureStageKind;
  kind: CapturePhotoKind;
  photoDataUrl: string;
  captureMode?: CaptureMode;
  skewMs?: number;
  captureMeta?: CaptureMetadata;
  queuedAt: number;
}

// Kept under the historical key so photos queued by an older build are still
// drained after the upgrade. Missing stage/kind default to checkin/selfie.
const PENDING_PHOTO_QUEUE_KEY = 'gw_pending_selfies';
const MAX_PHOTO_RETRIES = 3;
const PHOTO_RETRY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const readPhotoQueue = (): PendingPhoto[] => {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(PENDING_PHOTO_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry: any): PendingPhoto => ({
        recordId: String(entry?.recordId ?? ''),
        stage: entry?.stage === 'checkout' ? 'checkout' : 'checkin',
        kind: entry?.kind === 'context' ? 'context' : 'selfie',
        photoDataUrl:
          typeof entry?.photoDataUrl === 'string'
            ? entry.photoDataUrl
            : typeof entry?.selfieDataUrl === 'string'
              ? entry.selfieDataUrl
              : '',
        captureMode: entry?.captureMode,
        skewMs: typeof entry?.skewMs === 'number' ? entry.skewMs : undefined,
        captureMeta: entry?.captureMeta,
        queuedAt: Number(entry?.queuedAt) || Date.now(),
      }))
      .filter((entry) => entry.recordId !== '' && entry.photoDataUrl !== '');
  } catch {
    return [];
  }
};

const writePhotoQueue = (queue: PendingPhoto[]) => {
  try {
    if (typeof localStorage === 'undefined') return;
    if (queue.length === 0) localStorage.removeItem(PENDING_PHOTO_QUEUE_KEY);
    else localStorage.setItem(PENDING_PHOTO_QUEUE_KEY, JSON.stringify(queue));
  } catch (e) {
    console.warn('[AttendanceService] Could not persist photo queue:', e);
  }
};

/** A successful upload supersedes any older queued copy for the same slot. */
const removeQueuedPhoto = (recordId: string, stage: CaptureStageKind, kind: CapturePhotoKind): void => {
  const queue = readPhotoQueue();
  const next = queue.filter(
    (entry) => !(entry.recordId === recordId && entry.stage === stage && entry.kind === kind),
  );
  if (next.length !== queue.length) writePhotoQueue(next);
};

const uploadPhotoOnce = async (pending: PendingPhoto): Promise<void> => {
  const isContext = pending.kind === 'context';
  const blob = await convertToWebP(
    pending.photoDataUrl,
    isContext ? 0.6 : SELFIE_WEBP_QUALITY,
    isContext ? 1000 : SELFIE_MAX_DIMENSION,
  );
  const fields: Record<string, string> = {};
  if (pending.captureMode) fields.captureMode = pending.captureMode;
  if (typeof pending.skewMs === 'number' && Number.isFinite(pending.skewMs)) {
    fields.skewMs = String(Math.max(0, Math.round(pending.skewMs)));
  }
  if (pending.captureMeta) {
    try {
      fields.captureMeta = JSON.stringify(pending.captureMeta);
    } catch {
      /* metadata is optional — never block the photo */
    }
  }
  // Name the file for its real bytes. canvas.toBlob('image/webp') can return
  // PNG/JPEG on browsers without WebP encoding (notably older Safari); the
  // server stores whatever it receives and serves it by extension, so a
  // mislabelled extension would produce the wrong Content-Type.
  const extension = blob.type === 'image/png' ? 'png' : blob.type === 'image/jpeg' ? 'jpg' : 'webp';
  // The server stores the file under selfies/<recordId>/ and patches the row.
  await uploadFile(
    `/api/uploads/photo/${pending.recordId}/${pending.stage}/${pending.kind}`,
    blob,
    `${pending.stage}-${pending.kind}.${extension}`,
    fields,
  );
};

const uploadPhotoWithRetry = async (pending: PendingPhoto): Promise<void> => {
  let lastErr: any;
  for (let attempt = 1; attempt <= MAX_PHOTO_RETRIES; attempt++) {
    try {
      await uploadPhotoOnce(pending);
      // A successful (re)upload supersedes any older queued copy for this slot.
      removeQueuedPhoto(pending.recordId, pending.stage, pending.kind);
      attendanceService.clearCache();
      apiClient.notify();
      return;
    } catch (e) {
      lastErr = e;
      const syncErr = classifySyncError(e);
      const status = syncErr.status;
      const nonRetryable =
        status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
      if (nonRetryable) {
        // The record is gone, the caller is not allowed, or the payload was
        // rejected. Repeating it for a week cannot help and only burns time.
        console.warn('[AttendanceService] Photo upload rejected (not retried):', status, syncErr.message);
        throw e;
      }
      if (attempt < MAX_PHOTO_RETRIES) {
        const delay = Math.pow(3, attempt - 1) * 1000;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  const queue = readPhotoQueue().filter(
    (entry) =>
      !(entry.recordId === pending.recordId && entry.stage === pending.stage && entry.kind === pending.kind),
  );
  queue.push(pending);
  writePhotoQueue(queue);
  throw lastErr;
};

/**
 * Upload the photo pair for one stage. Never throws: a failed photo is queued
 * for a later retry, exactly like the legacy selfie pipeline. Resolves when
 * both upload attempts have settled so tests can await it.
 */
const uploadCaptureSet = async (
  recordId: string,
  stage: CaptureStageKind,
  data: AttendancePhotoInput,
): Promise<void> => {
  const queueEntry = {
    recordId,
    stage,
    captureMode: data.captureMode,
    skewMs: data.captureSkewMs,
    captureMeta: data.captureMeta,
    queuedAt: Date.now(),
  };
  const jobs: Promise<void>[] = [];
  if (data.selfie) {
    jobs.push(uploadPhotoWithRetry({ ...queueEntry, kind: 'selfie', photoDataUrl: data.selfie }));
  }
  if (data.contextPhoto) {
    jobs.push(uploadPhotoWithRetry({ ...queueEntry, kind: 'context', photoDataUrl: data.contextPhoto }));
  }
  if (jobs.length === 0) return;
  const results = await Promise.allSettled(jobs);
  for (const result of results) {
    if (result.status === 'rejected') {
      const status = typeof result.reason?.status === 'number' ? result.reason.status : null;
      const dropped =
        status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
      console.warn(
        dropped
          ? '[AttendanceService] Photo rejected by the server and dropped:'
          : '[AttendanceService] Photo upload failed after retries, queued:',
        result.reason?.message || result.reason,
      );
    }
  }
};

// Combine YYYY-MM-DD date + HH:mm[:ss] time into ISO timestamp for timestamptz columns.
// If value already looks like an ISO timestamp, pass through.
function hhmmToISO(hhmm: string | undefined, dateYMD?: string): string | null {
  if (!hhmm || hhmm === '-' || String(hhmm).trim() === '') return null;
  if (/T\d{2}:\d{2}/.test(hhmm)) return hhmm; // already ISO
  const date = dateYMD || todayYMD();
  const parts = String(hhmm).split(':');
  if (parts.length < 2) return null;
  const h = parts[0].padStart(2, '0');
  const m = parts[1].padStart(2, '0');
  const s = (parts[2] || '00').padStart(2, '0');
  // Resolve the wall clock in the ORGANIZATION timezone, not the device zone:
  // a phone left on UTC must not shift a 09:15 IST punch.
  const inOrgZone = orgWallClockToISO(date, `${h}:${m}:${s}`);
  if (inOrgZone) return inOrgZone;
  const iso = new Date(`${date}T${h}:${m}:${s}`);
  return isNaN(iso.getTime()) ? null : iso.toISOString();
}

const buildAttendancePayload = (data: Attendance): any => ({
  employee_id: data.employeeId.trim(),
  employee_name: data.employeeName,
  date: data.date,
  check_in: hhmmToISO(data.checkIn, data.date),
  check_out: hhmmToISO(data.checkOut, data.date),
  status: data.status,
  remarks: data.remarks || '',
  location: data.location?.address || '',
  latitude: parseFloat(String(data.location?.lat || 0)),
  longitude: parseFloat(String(data.location?.lng || 0)),
  duty_type: data.dutyType,
});

// The server stores check_in/check_out as timestamptz (full ISO string).
// The rest of the app expects HH:mm. Convert only when the value looks like
// an ISO timestamp; leave bare HH:mm strings (legacy data) unchanged.
function isoToHHMM(val: string | null | undefined): string {
  if (!val) return '';
  if (/^\d{2}:\d{2}/.test(val)) return val.slice(0, 5); // already HH:mm
  const d = new Date(val);
  if (isNaN(d.getTime())) return val;
  // Render the punch in the ORGANIZATION timezone so the stored instant and the
  // displayed HH:mm always agree with the daily record.
  const tz = getOrgTimeZone();
  if (tz) {
    const hm = hmInTimeZone(d, tz);
    if (hm) return hm;
  }
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
}

const asCaptureMeta = (value: unknown): CaptureMetadata | undefined => {
  if (!value) return undefined;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as CaptureMetadata;
    } catch {
      return undefined;
    }
  }
  return typeof value === 'object' ? (value as CaptureMetadata) : undefined;
};

const mapAttendance = (r: any): Attendance => ({
  id: r.id,
  profileId: r.profile_id || r.employee_id,
  employeeId: r.employee_id ? r.employee_id.toString().trim() : '',
  employeeName: r.employee_name,
  date: r.date,
  checkIn: isoToHHMM(r.check_in),
  checkOut: isoToHHMM(r.check_out),
  status: r.status as any,
  location: {
    lat: Number(r.latitude) || 0,
    lng: Number(r.longitude) || 0,
    address: r.location || 'Unknown',
  },
  // Photos: tokenized URLs when requested (the server mints them in one pass),
  // otherwise the stored path (resolved lazily by callers that need it).
  selfie: r.selfie_url || r.selfie || undefined,
  contextPhoto: r.context_photo_url || r.context_photo || undefined,
  captureMode: r.capture_mode || undefined,
  captureSkewMs: r.capture_skew_ms != null ? Number(r.capture_skew_ms) : undefined,
  captureMeta: asCaptureMeta(r.capture_meta),
  checkoutSelfie: r.checkout_selfie_url || r.checkout_selfie || undefined,
  checkoutContextPhoto: r.checkout_context_photo_url || r.checkout_context_photo || undefined,
  checkoutCaptureMode: r.checkout_capture_mode || undefined,
  checkoutCaptureSkewMs:
    r.checkout_capture_skew_ms != null ? Number(r.checkout_capture_skew_ms) : undefined,
  checkoutCaptureMeta: asCaptureMeta(r.checkout_capture_meta),
  overtimeMinutes: r.overtime_minutes != null ? Number(r.overtime_minutes) : 0,
  overtimeStatus: (r.overtime_status || 'PENDING') as OvertimeStatus,
  overtimeApprovedMinutes: r.overtime_approved_minutes != null ? Number(r.overtime_approved_minutes) : undefined,
  overtimeDecidedByName: r.overtime_decided_by_name || undefined,
  overtimeDecidedAt: r.overtime_decided_at || undefined,
  overtimeNote: r.overtime_note || undefined,
  remarks: r.remarks || '',
  dutyType: r.duty_type as any,
  organizationId: r.organization_id,
});

export const attendanceService = {
  clearCache() {
    attCache.clear();
  },

  async getAttendance(options: GetAttendanceOptions = {}): Promise<Attendance[]> {
    const since = options.since !== undefined ? options.since : daysAgoISO(DEFAULT_DAYS);
    const until = options.until || '';
    const employeeId = options.employeeId || '';
    const maxRows = options.maxRows || 2000;
    const skipSelfieUrls = options.skipSelfieUrls ?? false;
    // The fetch shape is part of the identity: a report that asks for 10 000
    // rows without tokenized URLs must never be served to a screen that needs
    // 500 rows WITH thumbnail URLs (broken selfies, truncated lists).
    const cacheKey = `${since}|${until}|${employeeId}|${maxRows}|${skipSelfieUrls ? 'nourl' : 'url'}`;

    const cached = attCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < ATT_CACHE_TTL) return cached.data;

    return dedupe(`attendance:${cacheKey}`, async () => {
      try {
        const params = new URLSearchParams();
        if (since) params.set('since', since);
        if (until) params.set('until', until);
        if (employeeId) params.set('employeeId', employeeId);
        params.set('maxRows', String(maxRows));
        if (!skipSelfieUrls) params.set('selfieUrls', '1');

        const { data } = await api.get<{ data: any[] }>(`/api/attendance?${params.toString()}`);
        const result = (data ?? []).map(mapAttendance);
        attCache.set(cacheKey, { data: result, ts: Date.now() });
        return result;
      } catch (e: any) {
        console.error('[AttendanceService] Failed to fetch attendance:', e?.message || e);
        // A deliberate 403 (role scope) is a legitimate empty result; a network
        // failure or 5xx is NOT "no records" — rethrow so the screen shows an
        // error instead of an empty state that hides an outage.
        const status = typeof e?.status === 'number' ? e.status : null;
        if (status === 403) return [];
        throw e;
      }
    });
  },

  // Delegates to workdaySessionManager (same contract as before).
  async getActiveAttendance(employeeId: string): Promise<Attendance | undefined> {
    const { active } = await workdaySessionManager.reconcileOpenSessions(employeeId);
    return active;
  },

  async getActiveAttendanceWithReconciliation(employeeId: string): Promise<ReconcileResult> {
    return workdaySessionManager.reconcileOpenSessions(employeeId);
  },

  async saveAttendance(data: Attendance) {
    const payload = buildAttendancePayload(data);
    let createdId: string;
    try {
      const { data: created } = await api.post<{ data: any }>('/api/attendance', payload);
      createdId = created.id;
    } catch (err: any) {
      const syncErr = classifySyncError(err);
      // Only retry genuinely transient failures: no HTTP response at all
      // (offline / DNS / CORS) or a 5xx server outage. A 4xx is the server
      // telling us the punch is invalid — e.g. 409 "Duplicate punch — already
      // recorded" — and retrying it would only dead-letter a phantom punch and
      // misreport the rejection as "saved offline". Surface it as an error.
      const isNetworkFailure = syncErr.status === null;
      const isServerOutage = syncErr.status !== null && syncErr.status >= 500;
      const shouldQueue = isNetworkFailure || isServerOutage;

      if (!shouldQueue) {
        console.warn('[AttendanceService] Check-in rejected by server (not queued):',
          syncErr.status, syncErr.message);
        throw err;
      }

      let queued = false;
      let contextDropped = false;
      try {
        checkInSyncQueue.enqueue({
          kind: 'CHECK_IN',
          payload: data,
          occurredAt: Date.now(),
        });
        queued = true;
        console.warn('[AttendanceService] Check-in enqueued for later sync:', syncErr.code);
      } catch (enqueueErr) {
        console.error('[AttendanceService] Could not enqueue check-in:', enqueueErr);
        // Storage can be tight (two data URLs per punch). Keep the punch and
        // the identity selfie by retrying without the rear photo rather than
        // claiming a save that never happened.
        if (data.contextPhoto) {
          try {
            checkInSyncQueue.enqueue({
              kind: 'CHECK_IN',
              payload: { ...data, contextPhoto: undefined },
              occurredAt: Date.now(),
            });
            queued = true;
            contextDropped = true;
            console.warn('[AttendanceService] Check-in queued without the rear photo (storage pressure).');
          } catch (retryErr) {
            console.error('[AttendanceService] Could not enqueue check-in without rear photo:', retryErr);
          }
        }
      }

      if (queued) {
        // Tag the thrown error so the calling UI can tell "saved locally and
        // will sync automatically" apart from a hard failure. A network-level
        // failure (no HTTP status) means nothing reached the server, i.e. the
        // device is effectively offline.
        (err as any).queued = true;
        (err as any).queuedOffline =
          syncErr.status === null || (typeof navigator !== 'undefined' && navigator.onLine === false);
        (err as any).queuedRetryable = syncErr.retryable;
        (err as any).contextDropped = contextDropped;
        (err as any).syncError = syncErr;
        emitQueueEvent({ drained: 0, enqueued: true });
      } else {
        // Never let the UI show "Saved offline" for a punch that only exists in
        // memory. The employee can free space / reconnect and retry.
        (err as any).queued = false;
        (err as any).offlineStoreFailed = true;
      }
      throw err;
    }
    attendanceService.clearCache();
    apiClient.notify();

    if (data.selfie || data.contextPhoto) {
      void uploadCaptureSet(createdId, 'checkin', {
        selfie: data.selfie,
        contextPhoto: data.contextPhoto,
        captureMode: data.captureMode,
        captureSkewMs: data.captureSkewMs,
        captureMeta: data.captureMeta,
      });
    }
    // Late-manager alerting now happens server-side on POST /api/attendance.
  },

  /**
   * Upload the check-out photo pair. Check-out is a PATCH on the existing row,
   * so the images are attached afterwards through the same retry/queue pipeline
   * as check-in.
   */
  async uploadCheckoutProof(recordId: string, data: AttendancePhotoInput): Promise<void> {
    await uploadCaptureSet(recordId, 'checkout', data);
  },

  /**
   * Replay queued offline check-ins against the server.
   *
   * - Single-flight: concurrent callers (layout mount + browser online event +
   *   the attendance page) share one run, so an entry is never POSTed twice.
   * - Skipped when the device reports itself offline, so retry attempts are
   *   not burned while there is no chance of success.
   * - Emits CHECKIN_SYNC_EVENT when punches were synced so mounted UI can
   *   toast/refresh (see useAttendance and MainLayout).
   */
  async drainCheckInQueue(): Promise<DrainCheckInResult> {
    if (drainInFlight) return drainInFlight;

    drainInFlight = (async (): Promise<DrainCheckInResult> => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { ...emptyDrainResult(), skippedOffline: true };
      }

      const MAX_DRAIN_PER_TICK = 10;
      let drained = 0;

      while (drained < MAX_DRAIN_PER_TICK) {
        const entry: CheckInSyncEntry | null = checkInSyncQueue.pickNext();
        if (!entry) break;

        try {
          const payload = buildAttendancePayload(entry.payload as Attendance);
          const { data: created } = await api.post<{ data: any }>('/api/attendance', payload);
          checkInSyncQueue.markSuccess(entry.id);
          drained += 1;

          if (entry.payload.selfie || entry.payload.contextPhoto) {
            void uploadCaptureSet(created.id, 'checkin', {
              selfie: entry.payload.selfie,
              contextPhoto: entry.payload.contextPhoto,
              captureMode: entry.payload.captureMode,
              captureSkewMs: entry.payload.captureSkewMs,
              captureMeta: entry.payload.captureMeta,
            });
          }
        } catch (err: any) {
          const syncErr = classifySyncError(err);
          checkInSyncQueue.markFailure(entry.id, syncErr);
          // A non-retryable rejection (e.g. 400 "Employees can only record
          // attendance for today" for a punch queued before midnight) is
          // dead-lettered immediately. Tell the mounted UI so the employee is
          // not silently missing a day.
          const deadLettered = queueSnapshot().deadLettered;
          if (deadLettered > 0) emitQueueEvent({ drained: 0, enqueued: false });
          break;
        }
      }

      if (drained > 0) {
        attendanceService.clearCache();
        apiClient.notify();
      }

      const result: DrainCheckInResult = { drained, ...queueSnapshot(), skippedOffline: false };
      if (result.drained > 0) {
        emitQueueEvent({ drained: result.drained, enqueued: false });
      }
      return result;
    })().finally(() => {
      drainInFlight = null;
    });

    return drainInFlight;
  },

  /** Retry every photo that failed after a punch (7-day local queue). */
  async retryPendingPhotos(): Promise<void> {
    const queue = readPhotoQueue();
    if (queue.length === 0) return;
    console.log(`[AttendanceService] Retrying ${queue.length} pending photo upload(s)`);
    const remaining: PendingPhoto[] = [];
    for (const entry of queue) {
      try {
        await uploadPhotoOnce(entry);
      } catch {
        if (Date.now() - entry.queuedAt < PHOTO_RETRY_TTL_MS) {
          remaining.push(entry);
        }
      }
    }
    writePhotoQueue(remaining);
    if (remaining.length === 0) attendanceService.clearCache();
  },

  /** Legacy alias used by older callers. */
  async retryPendingSelfies(): Promise<void> {
    return attendanceService.retryPendingPhotos();
  },

  async updateAttendance(id: string, data: Partial<Attendance>) {
    // Admin correction payloads always carry the record's date; times are
    // converted to ISO timestamps against it. Without a date, bare HH:mm
    // strings pass through untouched (legacy data convention).
    const targetDate = data.date;
    const updates: any = {};
    if (data.date)     updates.date = data.date;
    if (data.checkIn)  updates.check_in = hhmmToISO(data.checkIn, targetDate);
    if (data.checkOut) updates.check_out = hhmmToISO(data.checkOut, targetDate);
    if (data.remarks !== undefined) updates.remarks = data.remarks;
    if (data.status)   updates.status = data.status;
    await api.patch(`/api/attendance/${id.trim()}`, updates);
    attendanceService.clearCache();
    apiClient.notify();
  },

  async updateOvertimeApproval(
    id: string,
    decision: { status: OvertimeStatus; approvedMinutes?: number; note?: string },
  ) {
    await api.patch(`/api/attendance/${id.trim()}/overtime`, {
      status: decision.status,
      ...(decision.approvedMinutes !== undefined ? { approvedMinutes: decision.approvedMinutes } : {}),
      ...(decision.note ? { note: decision.note } : {}),
    });
    attendanceService.clearCache();
    apiClient.notify();
  },

  async deleteAttendance(id: string) {
    await api.del(`/api/attendance/${id.trim()}`);
    attendanceService.clearCache();
    apiClient.notify();
  },
};

// Selfie URL resolution helper for pages that hold a bare record id.
import { getSelfieUrl } from './api';
export async function resolveSelfieUrl(recordId: string): Promise<string | null> {
  return getSelfieUrl(recordId);
}
