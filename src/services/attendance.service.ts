
import { api, uploadFile } from './api';
import { apiClient, dedupe } from './api.client';
import { Attendance } from '../types';
import { workdaySessionManager } from './workday/workdaySessionManager';
import { ReconcileResult } from './workday/workdaySessionManager.types';
import { convertToWebP } from '../utils/imageConvert';
import { checkInSyncQueue, classifySyncError } from './attendance/syncQueue';
import { CheckInSyncEntry } from './attendance/syncQueue.types';

const SELFIE_WEBP_QUALITY = 0.65;
const SELFIE_MAX_DIMENSION = 720;

// Cache keyed by query window: "sinceDate|untilDate|employeeId"
const attCache = new Map<string, { data: Attendance[]; ts: number }>();
const ATT_CACHE_TTL = 2 * 60 * 1000;

const DEFAULT_DAYS = 30;
const daysAgoISO = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().split('T')[0];
};

export interface GetAttendanceOptions {
  since?: string;
  until?: string;
  employeeId?: string;
  maxRows?: number;
  skipSelfieUrls?: boolean;
}

// ─── Async selfie upload ──────────────────────────────────────────────────────

interface PendingSelfie {
  recordId: string;
  selfieDataUrl: string;
  queuedAt: number;
}

const SELFIE_QUEUE_KEY = 'gw_pending_selfies';
const MAX_SELFIE_RETRIES = 3;

const readSelfieQueue = (): PendingSelfie[] => {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(SELFIE_QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
};

const writeSelfieQueue = (queue: PendingSelfie[]) => {
  try {
    if (typeof localStorage === 'undefined') return;
    if (queue.length === 0) localStorage.removeItem(SELFIE_QUEUE_KEY);
    else localStorage.setItem(SELFIE_QUEUE_KEY, JSON.stringify(queue));
  } catch (e) {
    console.warn('[AttendanceService] Could not persist selfie queue:', e);
  }
};

const uploadSelfieOnce = async (recordId: string, selfieDataUrl: string): Promise<void> => {
  const webpBlob = await convertToWebP(selfieDataUrl, SELFIE_WEBP_QUALITY, SELFIE_MAX_DIMENSION);
  // The server stores the file under selfies/<recordId>/ and patches the row.
  await uploadFile(`/api/uploads/selfie/${recordId}`, webpBlob, 'selfie.webp');
};

const uploadSelfieWithRetry = async (recordId: string, selfieDataUrl: string): Promise<void> => {
  let lastErr: any;
  for (let attempt = 1; attempt <= MAX_SELFIE_RETRIES; attempt++) {
    try {
      await uploadSelfieOnce(recordId, selfieDataUrl);
      attendanceService.clearCache();
      apiClient.notify();
      return;
    } catch (e) {
      lastErr = e;
      const delay = Math.pow(3, attempt - 1) * 1000;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  const queue = readSelfieQueue();
  queue.push({ recordId, selfieDataUrl, queuedAt: Date.now() });
  writeSelfieQueue(queue);
  throw lastErr;
};

// Combine YYYY-MM-DD date + HH:mm[:ss] time into ISO timestamp for timestamptz columns.
// If value already looks like an ISO timestamp, pass through.
function hhmmToISO(hhmm: string | undefined, dateYMD?: string): string | null {
  if (!hhmm || hhmm === '-' || String(hhmm).trim() === '') return null;
  if (/T\d{2}:\d{2}/.test(hhmm)) return hhmm; // already ISO
  const date = dateYMD || new Date().toISOString().split('T')[0];
  const parts = String(hhmm).split(':');
  if (parts.length < 2) return null;
  const h = parts[0].padStart(2, '0');
  const m = parts[1].padStart(2, '0');
  const s = (parts[2] || '00').padStart(2, '0');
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
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
}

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
  // selfie: tokenized URL when requested (server mints them in one pass)
  selfie: r.selfie_url || r.selfie || undefined,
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
    const cacheKey = `${since}|${until}|${employeeId}`;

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
        return [];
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
      try {
        checkInSyncQueue.enqueue({
          kind: 'CHECK_IN',
          payload: data,
          occurredAt: Date.now(),
        });
        console.warn('[AttendanceService] Check-in enqueued for later sync:', syncErr.code);
      } catch (enqueueErr) {
        console.error('[AttendanceService] Could not enqueue check-in:', enqueueErr);
      }
      throw err;
    }
    attendanceService.clearCache();
    apiClient.notify();

    if (data.selfie) {
      uploadSelfieWithRetry(createdId, data.selfie).catch((err) => {
        console.warn('[AttendanceService] Selfie upload failed after retries, queued:', err?.message || err);
      });
    }
    // Late-manager alerting now happens server-side on POST /api/attendance.
  },

  async drainCheckInQueue(): Promise<void> {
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

        if (entry.payload.selfie) {
          uploadSelfieWithRetry(created.id, entry.payload.selfie).catch((e) => {
            console.warn('[AttendanceService] Queued selfie upload failed:', e?.message || e);
          });
        }
      } catch (err: any) {
        const syncErr = classifySyncError(err);
        checkInSyncQueue.markFailure(entry.id, syncErr);
        break;
      }
    }

    if (drained > 0) {
      attendanceService.clearCache();
      apiClient.notify();
    }
  },

  async retryPendingSelfies(): Promise<void> {
    const queue = readSelfieQueue();
    if (queue.length === 0) return;
    console.log(`[AttendanceService] Retrying ${queue.length} pending selfie upload(s)`);
    const remaining: PendingSelfie[] = [];
    for (const entry of queue) {
      try {
        await uploadSelfieOnce(entry.recordId, entry.selfieDataUrl);
      } catch {
        if (Date.now() - entry.queuedAt < 7 * 24 * 60 * 60 * 1000) {
          remaining.push(entry);
        }
      }
    }
    writeSelfieQueue(remaining);
    if (remaining.length === 0) attendanceService.clearCache();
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
