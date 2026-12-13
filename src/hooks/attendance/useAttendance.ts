
import { todayYMD, currentTimeHM } from '../../utils/date';
import { useState, useEffect, useCallback, useRef } from 'react';
import { hrService } from '../../services/hrService';
import {
  attendanceService,
  CHECKIN_SYNC_EVENT,
  CheckInSyncEventDetail,
  getPendingCheckInCount,
  getDeadLetterCheckInCount,
  isQueuedPunchError,
} from '../../services/attendance.service';
import { Attendance, AppConfig, Shift } from '../../types';
import { useToast } from '../../context/ToastContext';
import { calculatePunctuality, mergeCheckOutRemarks } from '../../utils/attendanceUtils';
import type { CaptureMetadata, CaptureMode } from '../../services/dualCamera/types';

/** The photo pair + integrity metadata for one punch. */
export interface PunchCapture {
  selfie: string;
  contextPhoto: string | null;
  captureMode: CaptureMode;
  captureSkewMs: number;
  captureMeta: CaptureMetadata;
}

export const useAttendance = (user: any, onFinish?: () => void) => {
  const { showToast } = useToast();
  const [currentTime, setCurrentTime] = useState(new Date());
  const [activeRecord, setActiveRecord] = useState<Attendance | undefined>(undefined);
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [employeeShift, setEmployeeShift] = useState<Shift | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [status, setStatus] = useState<'idle' | 'loading' | 'success'>('idle');
  // Offline queue visibility: punches waiting to be replayed and punches the
  // drain loop gave up on (surfaced so the employee can ask HR for help).
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(() => getPendingCheckInCount());
  const [deadLetterCount, setDeadLetterCount] = useState<number>(() => getDeadLetterCheckInCount());

  const refreshQueueState = useCallback(() => {
    setPendingSyncCount(getPendingCheckInCount());
    setDeadLetterCount(getDeadLetterCheckInCount());
  }, []);

  // The post-punch "go to dashboard" timer used to survive unmount, so leaving
  // the Attendance screen within 1.5 s of a successful punch yanked the user off
  // whatever page they had navigated to.
  const finishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (finishTimerRef.current) clearTimeout(finishTimerRef.current);
    },
    [],
  );
  const scheduleFinish = useCallback(() => {
    if (finishTimerRef.current) clearTimeout(finishTimerRef.current);
    finishTimerRef.current = setTimeout(() => {
      finishTimerRef.current = null;
      if (onFinish) onFinish();
    }, 1500);
  }, [onFinish]);

  // Clock Timer
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const refreshData = useCallback(async () => {
    try {
      // Drain any selfie uploads that were queued after a previous failure
      // (see RC#4 in Others/SCALING_IMPLEMENTATION_LOG.md). Fire-and-forget —
      // this runs in the background and doesn't block the UI.
      hrService.retryPendingSelfies?.().catch(() => { /* handled inside */ });

      const today = todayYMD();
      const [reconciled, config, shift] = await Promise.all([
        hrService.getActiveAttendanceWithReconciliation(user.id),
        hrService.getConfig(),
        hrService.resolveShiftForEmployee(user.id, user.shiftId),
      ]);

      const { active, closedPast } = reconciled;

      if (active && active.date !== today) {
        setActiveRecord(undefined);
      } else {
        setActiveRecord(active);
      }
      setAppConfig(config);
      setEmployeeShift(shift);

      // If the workday session manager just closed any past-date sessions
      // as a client-side fallback, surface a one-time, human-readable toast.
      if (closedPast.length > 0) {
        const dates = closedPast.map(s => s.date).join(', ');
        showToast(
          `We auto-closed your forgotten check-out from ${dates}. Please remember to check out at end of day.`,
          'info'
        );
      }
    } catch (e) {
      // Being offline is an expected condition here, not an app error: the
      // queued punches below replay when connectivity returns.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        console.warn('Attendance data sync deferred — device is offline');
      } else {
        console.error('Data sync failed', e);
      }
    }
  }, [user.id, user.shiftId, showToast]);

  // ── Offline check-in queue lifecycle ───────────────────────────────────
  // Drain on mount and whenever connectivity returns, and surface feedback:
  //   • success toast + data refresh when queued punches are replayed,
  //   • one-off info toast if punches are already waiting while offline,
  //   • warning if the drain loop dead-lettered a punch (needs manual help).
  // MainLayout also drains app-wide; drainCheckInQueue() is single-flight so
  // a concurrent drain is shared, never replayed twice (no duplicate rows).
  useEffect(() => {
    let cancelled = false;

    const handleSyncEvent = (event: Event) => {
      if (cancelled) return;
      const detail = (event as CustomEvent<CheckInSyncEventDetail>).detail;
      refreshQueueState();
      if (detail?.drained > 0) {
        showToast(
          `${detail.drained} saved attendance ${detail.drained === 1 ? 'punch' : 'punches'} synced.`,
          'success',
        );
        void refreshData();
      }
    };

    const handleOnline = () => {
      refreshQueueState();
      void attendanceService.drainCheckInQueue().catch(() => { /* handled inside */ });
      // Connectivity returned: re-read today's attendance/config as well.
      void refreshData();
    };

    window.addEventListener(CHECKIN_SYNC_EVENT, handleSyncEvent as EventListener);
    window.addEventListener('online', handleOnline);

    const waiting = getPendingCheckInCount();
    if (waiting > 0) {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      showToast(
        offline
          ? `${waiting} attendance ${waiting === 1 ? 'punch is' : 'punches are'} saved offline — will sync when you are back online.`
          : `${waiting} attendance ${waiting === 1 ? 'punch is' : 'punches are'} waiting to sync…`,
        'info',
      );
    }
    if (getDeadLetterCheckInCount() > 0) {
      showToast(
        'A saved attendance punch could not be synced. Please contact HR so they can verify your attendance.',
        'error',
      );
    }

    void attendanceService.drainCheckInQueue().catch(() => { /* handled inside */ });
    refreshQueueState();

    return () => {
      cancelled = true;
      window.removeEventListener(CHECKIN_SYNC_EVENT, handleSyncEvent as EventListener);
      window.removeEventListener('online', handleOnline);
    };
  }, [refreshData, refreshQueueState, showToast]);

  useEffect(() => {
    const init = async () => {
      setIsLoading(true);
      await refreshData();
      refreshQueueState();
      setIsLoading(false);
    };
    init();
  }, [refreshData, refreshQueueState]);

  const submitPunch = async (
    dutyType: 'OFFICE' | 'FACTORY',
    remarks: string,
    location: { lat: number; lng: number; address: string } | null,
    capture: PunchCapture,
  ): Promise<'success' | 'queued' | 'failed'> => {
    setStatus('loading');
    try {
      const punchTime = currentTimeHM();
      const today = todayYMD();
      const isCheckOut = !!activeRecord && !activeRecord.checkOut;

      if (isCheckOut) {
        // Clock Out
        await hrService.updateAttendance(activeRecord.id, {
          checkOut: punchTime,
          remarks: mergeCheckOutRemarks(activeRecord.remarks, remarks),
        });
        // The check-out pair is attached to the existing row in the background;
        // failures are retried and persisted in the local photo queue.
        void hrService.uploadCheckoutProof(activeRecord.id, {
          selfie: capture.selfie,
          contextPhoto: capture.contextPhoto,
          captureMode: capture.captureMode,
          captureSkewMs: capture.captureSkewMs,
          captureMeta: capture.captureMeta,
        });
      } else {
        // Clock In
        // Same shift/grace rule for Office, Client Site and Workshop punches.
        // This is an optimistic value only; the server re-derives it from the
        // employee's stored shift and the organisation timezone.
        let punchStatus: Attendance['status'] = 'PRESENT';

        // Priority: employee shift > global appConfig
        const shiftStart = employeeShift?.startTime || appConfig?.officeStartTime;
        const shiftGrace = employeeShift?.lateGracePeriod ?? appConfig?.lateGracePeriod ?? 0;

        if (shiftStart) {
          punchStatus = calculatePunctuality(punchTime, shiftStart, shiftGrace);
        }
        
        await hrService.saveAttendance({
          id: '', 
          employeeId: user.id, 
          employeeName: user.name, 
          date: today,
          checkIn: punchTime, 
          status: punchStatus, 
          location: location ?? undefined,
          selfie: capture.selfie,
          contextPhoto: capture.contextPhoto ?? undefined,
          captureMode: capture.captureMode,
          captureSkewMs: capture.captureSkewMs,
          captureMeta: capture.captureMeta,
          remarks: dutyType === 'FACTORY' ? `[FACTORY] ${remarks}` : remarks,
          dutyType: dutyType
        });
      }
      
      setStatus('success');
      // Explicit confirmation for a successful online punch. The "Verified"
      // overlay carries the camera/location verification, but users also need
      // the same status feedback every other write flow gives.
      showToast(isCheckOut ? 'Checked out successfully.' : 'Checked in successfully.', 'success');
      await refreshData();
      
      // Auto-close after success
      scheduleFinish();
      return 'success';
    } catch (err: any) {
      // A punch that failed on the network may still be safely persisted in
      // the offline queue — that is a success from the employee's point of
      // view, not the red "failed to submit" error.
      if (isQueuedPunchError(err)) {
        refreshQueueState();
        setStatus('success');
        showToast(
          (err as any).contextDropped
            ? 'Saved offline — front photo kept. The rear photo could not be stored on this device.'
            : (err as any).queuedOffline
              ? 'Saved offline — will sync when back online.'
              : 'Server unavailable — your punch was saved and will sync automatically.',
          'success',
        );
        scheduleFinish();
        return 'queued';
      }

      setStatus('idle');
      if ((err as any).offlineStoreFailed) {
        // The punch could not be persisted at all. Never pretend it was saved.
        showToast(
          'Could not save this punch on the device (offline storage is full). Reconnect and try again, or free some space.',
          'error',
        );
        return 'failed';
      }
      const httpStatus = typeof err?.status === 'number' ? err.status : undefined;
      if (httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500) {
        // A 4xx is a deterministic rejection (duplicate punch, validation,
        // permission). Show the server's own message instead of the generic
        // "try again" text — retrying will never succeed.
        console.warn('[Attendance] Punch rejected by server:', httpStatus, err?.message);
        showToast(err?.message || 'Attendance punch was rejected. Please check your details and try again.', 'error');
        return 'failed';
      }
      console.error(err);
      showToast("Failed to submit attendance. Please try again.", "error");
      return 'failed';
    }
  };

  return {
    currentTime,
    activeRecord,
    appConfig,
    isLoading,
    status,
    submitPunch,
    /** Punches waiting in the offline queue (PENDING + IN_FLIGHT). */
    pendingSyncCount,
    /** Queued punches the drain loop gave up on (DEAD_LETTER). */
    deadLetterCount,
  };
};
