/**
 * Workday Session Manager — client-side attendance session lifecycle.
 *
 * Originally a FROZEN upstream module; consciously unfrozen for the
 * Supabase→REST migration. The public contract is preserved exactly:
 * reconcileOpenSessions(employeeId) → { active, closedPast }.
 *
 * Responsibilities (unchanged):
 *   - Given a profile id, fetch their open sessions.
 *   - For any session BEFORE today with no check_out, close it as a
 *     client-side fallback with a clear "Auto-closed by system" remark.
 *     Uses the employee's shift autoSessionCloseTime, falling back to the
 *     org app-config, then to "23:59".
 *   - Return the current day's active session only.
 *
 * Design invariants (do not break):
 *   - NEVER mutate today's session from here. Same-day max-time close is
 *     owned by the server cron, and client-side closure would race it.
 *   - Only close sessions older than the current local date (YYYY-MM-DD).
 *   - Always append a distinct remark so audit trails can distinguish a
 *     client fallback from a server cron close or a manual user close.
 */

import { todayYMD, orgWallClockToISO } from '../../utils/date';
import { Attendance } from '../../types';
import { api, getAttendancePhotoUrls, getTokens } from '../api';
import { apiClient } from '../api.client';
import { organizationService } from '../organization.service';
import { ReconcileResult } from './workdaySessionManager.types';

const CLIENT_CLOSE_REMARK = ' [System: Auto-closed — no check-out recorded]';
const FALLBACK_CLOSE_TIME = '23:59';

/** Internal mapper — kept local on purpose so this module owns its contract. */
function mapAttendance(r: any): Attendance {
  return {
    id: r.id.toString().trim(),
    profileId: r.profile_id || r.employee_id,
    employeeId: r.employee_id ? r.employee_id.toString().trim() : '',
    employeeName: r.employee_name,
    date: r.date,
    checkIn: r.check_in,
    checkOut: r.check_out || '',
    status: r.status as any,
    location: {
      lat: Number(r.latitude) || 0,
      lng: Number(r.longitude) || 0,
      address: r.location || 'Unknown',
    },
    // Photo columns store storage paths; tokenized URLs are resolved by the
    // caller (private files — same convention as attendance.service.ts).
    selfie: r.selfie || undefined,
    contextPhoto: r.context_photo || undefined,
    captureMode: r.capture_mode || undefined,
    captureSkewMs: r.capture_skew_ms ?? undefined,
    captureMeta: r.capture_meta || undefined,
    checkoutSelfie: r.checkout_selfie || undefined,
    checkoutContextPhoto: r.checkout_context_photo || undefined,
    checkoutCaptureMode: r.checkout_capture_mode || undefined,
    checkoutCaptureSkewMs: r.checkout_capture_skew_ms ?? undefined,
    checkoutCaptureMeta: r.checkout_capture_meta || undefined,
    remarks: r.remarks || '',
    dutyType: r.duty_type as any,
    organizationId: r.organization_id,
  };
}

// Calendar-date key (organization timezone) — see utils/date.


/**
 * Resolve the auto-close time this employee's session should be stamped with.
 * Priority: employee shift (resolved server-side on /api/auth/me) > org
 * app-config > hardcoded fallback.
 */
async function resolveCloseTime(_profileId: string, _date: string): Promise<string> {
  try {
    const me = await api.get<{ shift: any | null }>('/api/auth/me');
    const shift = me.shift;
    if (shift?.auto_session_close_time) {
      return String(shift.auto_session_close_time).slice(0, 5);
    }
  } catch { /* shift resolution failed; fall through to org config */ }

  try {
    const config = await organizationService.getConfig();
    if (config?.autoSessionCloseTime) return config.autoSessionCloseTime;
  } catch { /* no config; fall through */ }

  return FALLBACK_CLOSE_TIME;
}

let reconcileInFlight: Promise<ReconcileResult> | null = null;

export const workdaySessionManager = {
  /**
   * Return today's active session and close any past-date open sessions.
   * This is the public API the attendance service delegates to.
   */
  async reconcileOpenSessions(profileId: string): Promise<ReconcileResult> {
    // MainLayout and the Attendance page both reconcile on mount; share one
    // run so past sessions are not closed twice and /me is not fetched twice.
    if (reconcileInFlight) return reconcileInFlight;
    reconcileInFlight = reconcileOpenSessionsInternal(profileId).finally(() => {
      reconcileInFlight = null;
    });
    return reconcileInFlight;
  },
};

async function reconcileOpenSessionsInternal(profileId: string): Promise<ReconcileResult> {
  {
    const empty: ReconcileResult = { active: undefined, closedPast: [] };

    // Sign-out clears the tokens but components can still have a reconcile in
    // flight (MainLayout's subscriber fires from logout's cache notification).
    // Without this guard it issued an unauthenticated /api/attendance/open and
    // logged "Missing bearer token" after the user had already left.
    if (!getTokens()) return { ...empty, lookupFailed: true };

    const today = todayYMD();

    let openRecords: any[];
    try {
      const { data } = await api.get<{ data: any[] }>(
        `/api/attendance/open?profileId=${encodeURIComponent(profileId.trim())}`
      );
      openRecords = data ?? [];
    } catch (e: any) {
      console.error('[WorkdaySessionManager] Failed to fetch open sessions:', e?.message || e);
      return { ...empty, lookupFailed: true };
    }

    let active: Attendance | undefined;
    const closedPast: Attendance[] = [];
    let closeTimeCache: string | null = null;

    for (const rec of openRecords) {
      const date = rec.date as string;
      if (date === today) {
        // Today's open session → return as active, never close here.
        // A manual/auto ABSENT (or LEAVE) row also has check_out NULL and no
        // check-in; treating it as an open session showed a phantom "Check Out"
        // that wrote a check-out timestamp onto HR's absence record.
        const mapped = mapAttendance(rec);
        if (mapped.checkIn && (mapped.status === 'PRESENT' || mapped.status === 'LATE' || mapped.status === 'EARLY_OUT')) {
          active = mapped;
        }
        continue;
      }
      if (date > today) {
        // Future-dated open record (unexpected). Leave it alone and log.
        console.warn('[WorkdaySessionManager] Future-dated open session ignored:', rec.id);
        continue;
      }

      // Past-date open session → close it as a client-side fallback.
      try {
        // Resolve once for the whole reconcile: this reads /api/auth/me and used
        // to run inside the per-record loop.
        const closeTime = closeTimeCache ?? (closeTimeCache = await resolveCloseTime(profileId, date));
        // attendance.check_out is timestamptz — combine the row's date with
        // HH:mm[:ss] to a full ISO timestamp or Postgres rejects the update.
        const parts = String(closeTime).split(':');
        const h = (parts[0] || '0').padStart(2, '0');
        const m = (parts[1] || '0').padStart(2, '0');
        const s = (parts[2] || '00').padStart(2, '0');
        // Resolve the auto-close wall clock in the ORGANIZATION timezone, not
        // the device zone (a phone on UTC must not shift the close).
        const closeIso = orgWallClockToISO(date, `${h}:${m}:${s}`);
        if (!closeIso) {
          throw new Error(`Invalid close time computed: date=${date} closeTime=${closeTime}`);
        }
        const existingRemarks = (rec.remarks as string) || '';
        const { data: updated } = await api.patch<{ data: any }>(
          `/api/attendance/${rec.id}`,
          { check_out: closeIso, remarks: existingRemarks + CLIENT_CLOSE_REMARK },
        );
        closedPast.push(mapAttendance(updated));
        console.log(
          `[WorkdaySessionManager] Client-closed past session ${rec.id} (date: ${date}, close: ${closeTime})`
        );
      } catch (e: any) {
        // Do not abort on one failure — continue reconciling the rest.
        console.error(
          `[WorkdaySessionManager] Failed to close past session ${rec.id}:`,
          e?.message || e
        );
      }
    }

    if (closedPast.length > 0) {
      // Invalidate any consumer caches and notify subscribers so the UI
      // refreshes lists/dashboards.
      apiClient.notify();
    }

    // Resolve tokenized URLs for every photo on the records we are returning
    // (private files — bare paths can't render in <img>).
    const applyPhotoUrls = async (record: Attendance) => {
      const urls = await getAttendancePhotoUrls(record.id);
      if (urls.url) record.selfie = urls.url;
      if (urls.contextUrl) record.contextPhoto = urls.contextUrl;
      if (urls.checkoutUrl) record.checkoutSelfie = urls.checkoutUrl;
      if (urls.checkoutContextUrl) record.checkoutContextPhoto = urls.checkoutContextUrl;
    };
    if (active) await applyPhotoUrls(active);
    for (const r of closedPast) await applyPhotoUrls(r);

    return { active, closedPast };
  }
}
