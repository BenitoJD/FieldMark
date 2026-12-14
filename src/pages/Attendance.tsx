import React, { useState, useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';

// Hooks
import { useDualCamera } from '../hooks/attendance/useDualCamera';
import { useGeoLocation } from '../hooks/attendance/useGeoLocation';
import { useAttendance, type PunchCapture } from '../hooks/attendance/useAttendance';
import { useSubscription } from '../context/SubscriptionContext';
import { useToast } from '../context/ToastContext';
import { NO_LOCATION_ADDRESS, addNoLocationRemark, buildNoLocationRemarks, stripNoLocationRemark } from '../utils/attendanceUtils';
import { preflightNativePermissions } from '../utils/nativePermissions';
import { buildCaptureMetadata } from '../services/dualCamera/engine';
import type { DualCaptureResult } from '../services/dualCamera/types';
import { navigateToRoute } from '../utils/deeplink';
import {
  requestBackgroundLocationPermission,
  startDutyTracking,
  stopDutyTracking,
} from '../services/locationPings/tracking';

// UI Components
import { AttendanceHeader } from '../components/attendance/AttendanceHeader';
import { DualCameraFeed } from '../components/attendance/DualCameraFeed';
import { DualCaptureReview } from '../components/attendance/DualCaptureReview';
import { LocationDisplay } from '../components/attendance/LocationDisplay';
import { AttendanceActions } from '../components/attendance/AttendanceActions';

interface AttendanceProps {
  user: any;
  autoStart?: 'OFFICE' | 'FACTORY' | 'FINISH';
  onFinish?: () => void;
}

interface PendingPunch {
  dutyType: 'OFFICE' | 'FACTORY';
  remarks: string;
  location: { lat: number; lng: number; address: string } | null;
}

interface ReviewState {
  result: DualCaptureResult;
  capture: PunchCapture;
  punch: PendingPunch;
}

const Attendance: React.FC<AttendanceProps> = ({ user, autoStart, onFinish }) => {
  const { showToast } = useToast();

  // 1. Logic Hooks
  const {
    currentTime, activeRecord, appConfig, isLoading, status, submitPunch, pendingSyncCount,
    deadLetterCount,
  } = useAttendance(user, onFinish);

  const {
    stage, mode, source, frontStream, rearStream, error: cameraError, isTorchOn,
    engineId, start, stop, capture, retake, toggleTorch, progress, hint, warnings,
    manualFront, manualRear, manualBusy, takeManualPhoto, clearManualPhoto,
    canCapture, capabilities,
  } = useDualCamera();

  const {
    location, isLocating, error: locationError, failure: locationFailure, diagnostics: locationDiagnostics, detectLocation
  } = useGeoLocation();

  // Subscription check for write access
  const { canPerformAction } = useSubscription();
  const canPunch = canPerformAction('write');

  // 2. Local UI State
  const [remarks, setRemarks] = useState('');
  const [dutyType, setDutyType] = useState<'OFFICE' | 'FACTORY'>('OFFICE');
  const [isMobile, setIsMobile] = useState(false);
  const [skipLocationChosen, setSkipLocationChosen] = useState(false);
  const [review, setReview] = useState<ReviewState | null>(null);
  // Keyed by engine instance: React StrictMode creates, disposes and recreates
  // the engine in development, so a plain boolean would leave the second engine
  // idle. Starting is skipped until the engine exists (id 0).
  const cameraInitializedFor = useRef(0);

  // Check-out does not save a location, so it never waits for one.
  const isCheckOut = !!activeRecord && !activeRecord.checkOut;
  const canSkipLocation = !isCheckOut && !location && !isLocating && !!locationError
    && appConfig?.allowCheckInWithoutLocation !== false;
  const withoutLocation = canSkipLocation && skipLocationChosen;
  const locationReady = isCheckOut || !!location || withoutLocation;
  // The auto-written remark does not count as the mandatory factory details.
  const factoryInputMissing = dutyType === 'FACTORY'
    && !(withoutLocation ? stripNoLocationRemark(remarks) : remarks.trim());

  const handleToggleWithoutLocation = () => {
    setRemarks(current => skipLocationChosen
      ? stripNoLocationRemark(current)
      : addNoLocationRemark(current, dutyType === 'FACTORY'));
    setSkipLocationChosen(!skipLocationChosen);
  };

  // A retry can succeed after the option was chosen. Do not save the remark with a real location.
  useEffect(() => {
    if (location && skipLocationChosen) {
      setSkipLocationChosen(false);
      setRemarks(stripNoLocationRemark);
    }
  }, [location, skipLocationChosen]);

  // 3. Initialize hardware once when data is ready
  useEffect(() => {
    setIsMobile(/iPhone|iPad|iPod|Android/i.test(navigator.userAgent));
  }, []);

  useEffect(() => {
    if (isLoading || engineId === 0 || cameraInitializedFor.current === engineId) return;
    cameraInitializedFor.current = engineId;

    // Pre-flight the Android runtime permissions (location + camera) first:
    // requesting both web APIs at once fires two overlapping WebView
    // PermissionRequests and crashes Capacitor's chrome client.
    preflightNativePermissions(['location', 'camera']).finally(() => {
      if (!isCheckOut) detectLocation(true);
      void start();
    });
  }, [isLoading, engineId, isCheckOut, detectLocation, start]);

  // Update duty type when autoStart or activeRecord changes (no camera restart)
  useEffect(() => {
    if (autoStart === 'FACTORY') setDutyType('FACTORY');
    else if (activeRecord?.dutyType) setDutyType(activeRecord.dutyType);
  }, [autoStart, activeRecord?.dutyType]);

  // Close the review only when the punch actually succeeded. A failed submit
  // keeps the photos on screen so the employee can confirm again without
  // re-taking them.
  useEffect(() => {
    if (status === 'success') setReview(null);
  }, [status]);

  // If this screen is opened with an open session (for example after the app
  // was force-stopped and reopened directly on Attendance), make sure the
  // durable worker is running. MainLayout is not mounted on this route.
  useEffect(() => {
    if (!activeRecord?.id || activeRecord.checkOut) return;
    void startDutyTracking({ attendanceId: activeRecord.id });
  }, [activeRecord?.id, activeRecord?.checkOut]);

  // 4. Handlers
  const handleOpenReview = async () => {
    if (!canPunch) return;

    if (factoryInputMissing) {
      showToast('Mandatory: Please mention the Factory Name and details in remarks.', 'warning');
      return;
    }

    if (withoutLocation && !remarks.trim()) {
      showToast('Mandatory: Please enter why your location is not available.', 'warning');
      return;
    }

    if (status !== 'idle' || !locationReady) return;

    if (!canCapture) {
      showToast('The camera is not ready yet. Please wait a moment and try again.', 'warning');
      return;
    }

    // Freeze the punch context at capture time so the photo, location and
    // remarks all describe the same moment even if the UI keeps updating.
    const punch: PendingPunch = {
      dutyType,
      remarks: withoutLocation
        ? buildNoLocationRemarks(locationFailure || 'unknown', remarks, locationDiagnostics)
        : remarks,
      location: withoutLocation
        ? { lat: 0, lng: 0, address: NO_LOCATION_ADDRESS }
        : isCheckOut
          ? null
          : location,
    };

    try {
      const result = await capture({ sequentialSettleMs: 900 });
      const captureData: PunchCapture = {
        selfie: result.front,
        contextPhoto: result.rear,
        captureMode: result.mode,
        captureSkewMs: Math.round(result.skewMs),
        captureMeta: buildCaptureMetadata(result, capabilities),
      };
      setReview({ result, capture: captureData, punch });
    } catch (err: any) {
      if (err?.code === 'CANCELLED') return;
      showToast(err?.message || 'Could not capture both cameras. Please try again.', 'error');
    }
  };

  const handleConfirmReview = async () => {
    if (!review) return;
    const outcome = await submitPunch(
      review.punch.dutyType,
      review.punch.remarks,
      review.punch.location,
      review.capture,
    );
    if (outcome === 'success' || outcome === 'queued') {
      if (isCheckOut) {
        // Stop the periodic worker; the plugin schedules a final flush for
        // pings captured before check-out.
        void stopDutyTracking();
      } else {
        // Start tracking first, then prompt for Android background location so
        // the two Capacitor permission/plugin calls never race each other.
        void startDutyTracking().finally(() => {
          void requestBackgroundLocationPermission();
        });
      }
    }

    // A hard failure (4xx rejection, storage full, unknown error) keeps the
    // old photos from being re-submitted minutes later. Start a fresh capture
    // so the next attempt describes the same moment it is saved.
    if (outcome === 'failed') {
      setReview(null);
      void retake();
    }
  };

  const handleRetake = () => {
    setReview(null);
    void retake();
  };

  const handleBack = () => {
    stop();
    if (onFinish) onFinish();
  };

  const handleOpenLab = () => {
    stop();
    navigateToRoute('camera-lab', null);
  };

  // Native capture does not need the WebView preview: Camera2 opens the
  // cameras itself after the preview is released. This also keeps check-in
  // usable when the in-app preview cannot start but the plugin can capture.
  const hasPhoto =
    !!frontStream ||
    !!manualFront ||
    (source === 'native' && (stage === 'preview' || stage === 'capturing'));
  const confirming = status === 'loading';

  if (isLoading) return <div className="flex h-[100dvh] items-center justify-center bg-white"><Loader2 className="animate-spin text-blue-600" size={48} /></div>;

  return (
    <div className="fixed inset-0 z-[9999] flex flex-col bg-[#fcfdfe] animate-in slide-in-from-bottom-6 duration-500">

      {/* Screen-reader page title: the visual header is a live clock, so the
          route otherwise had no h1 at all. */}
      <h1 className="sr-only">Attendance Check-In</h1>

      <AttendanceHeader
        currentTime={currentTime}
        onBack={handleBack}
      />

      {/* Offline queue indicator: punches saved while the API was unreachable
          stay here until they are replayed (no duplicate records). */}
      {pendingSyncCount > 0 && (
        <div role="status" className="mx-auto mt-3 px-3 py-1.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700 text-[10px] font-semibold uppercase tracking-wider flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" aria-hidden="true" />
          {pendingSyncCount} saved {pendingSyncCount === 1 ? 'punch' : 'punches'} waiting to sync
        </div>
      )}

      {/* A punch the sync loop gave up on (e.g. queued offline before midnight and
          rejected the next day) must never disappear silently. */}
      {deadLetterCount > 0 && (
        <div role="alert" className="mx-auto mt-3 px-3 py-1.5 rounded-full bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-semibold uppercase tracking-wider flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-rose-500" aria-hidden="true" />
          {deadLetterCount} saved {deadLetterCount === 1 ? 'punch' : 'punches'} could not sync — please tell HR
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-1 sm:px-6">
        <div className="m-auto w-full">
          <DualCameraFeed
            stage={stage}
            mode={mode}
            source={source}
            frontStream={frontStream}
            rearStream={rearStream}
            error={cameraError}
            facing="front"
            isTorchOn={isTorchOn}
            toggleTorch={() => void toggleTorch()}
            showSuccess={status === 'success'}
            progress={progress}
            hint={hint}
            warnings={warnings}
            isMobile={isMobile}
            manualFront={manualFront}
            manualRear={manualRear}
            manualBusy={manualBusy}
            takeManualPhoto={takeManualPhoto}
            clearManualPhoto={clearManualPhoto}
            onRetry={() => void retake()}
            onOpenLab={handleOpenLab}
          >
            {!isCheckOut && status !== 'success' && (
              <LocationDisplay
                location={location}
                isLocating={isLocating}
                error={locationError}
                onRetry={() => detectLocation(true)}
              />
            )}
          </DualCameraFeed>
        </div>
      </div>

      <AttendanceActions
        dutyType={dutyType}
        dutyLabel={dutyType === 'FACTORY' ? (appConfig?.dutyLabel2 || 'Factory') : (appConfig?.dutyLabel1 || 'Office')}
        remarks={remarks}
        setRemarks={setRemarks}
        onSubmit={handleOpenReview}
        status={status}
        activeRecord={activeRecord}
        canSkipLocation={canSkipLocation}
        withoutLocation={withoutLocation}
        onToggleWithoutLocation={handleToggleWithoutLocation}
        isDisabled={!canPunch || !locationReady || (!isCheckOut && isLocating) || status !== 'idle' || !hasPhoto || !canCapture || factoryInputMissing || (withoutLocation && !remarks.trim())}
      />

      {review && (
        <DualCaptureReview
          result={review.result}
          isCheckOut={isCheckOut}
          confirming={confirming}
          onRetake={handleRetake}
          onConfirm={handleConfirmReview}
          onClose={handleRetake}
        />
      )}
    </div>
  );
};

export default Attendance;
