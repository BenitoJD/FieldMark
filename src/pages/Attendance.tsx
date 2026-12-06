
import React, { useState, useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';

// Hooks
import { useCamera } from '../hooks/attendance/useCamera';
import { useGeoLocation } from '../hooks/attendance/useGeoLocation';
import { useAttendance } from '../hooks/attendance/useAttendance';
import { useSubscription } from '../context/SubscriptionContext';
import { useToast } from '../context/ToastContext';
import { NO_LOCATION_ADDRESS, addNoLocationRemark, buildNoLocationRemarks, stripNoLocationRemark } from '../utils/attendanceUtils';
import { preflightNativePermissions } from '../utils/nativePermissions';

// UI Components
import { AttendanceHeader } from '../components/attendance/AttendanceHeader';
import { CameraFeed } from '../components/attendance/CameraFeed';
import { LocationDisplay } from '../components/attendance/LocationDisplay';
import { AttendanceActions } from '../components/attendance/AttendanceActions';

interface AttendanceProps {
  user: any;
  autoStart?: 'OFFICE' | 'FACTORY' | 'FINISH';
  onFinish?: () => void;
}

const Attendance: React.FC<AttendanceProps> = ({ user, autoStart, onFinish }) => {
  const { showToast } = useToast();

  // 1. Logic Hooks
  const {
    currentTime, activeRecord, appConfig, isLoading, status, submitPunch, pendingSyncCount
  } = useAttendance(user, onFinish);

  const {
    videoRef, stream, error: cameraError, facingMode, isTorchOn,
    startCamera, stopCamera, toggleCamera, toggleTorch, takeSelfie,
    takePhoto, loading: cameraLoading
  } = useCamera();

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
  const [fallbackPhoto, setFallbackPhoto] = useState<string | null>(null);
  const [skipLocationChosen, setSkipLocationChosen] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cameraInitialized = useRef(false);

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
    if (isLoading || cameraInitialized.current) return;
    cameraInitialized.current = true;

    // Pre-flight the Android runtime permissions (location + camera) first:
    // requesting both web APIs at once fires two overlapping WebView
    // PermissionRequests and crashes Capacitor's chrome client.
    preflightNativePermissions(['location', 'camera']).finally(() => {
      if (!isCheckOut) detectLocation(true);
      startCamera('user');
    });
  }, [isLoading]);

  // Update duty type when autoStart or activeRecord changes (no camera restart)
  useEffect(() => {
    if (autoStart === 'FACTORY') setDutyType('FACTORY');
    else if (activeRecord?.dutyType) setDutyType(activeRecord.dutyType);
  }, [autoStart, activeRecord?.dutyType]);

  // 4. Handlers
  const handleTakePhoto = async () => {
    const photo = await takePhoto();
    if (photo) setFallbackPhoto(photo);
  };

  const handlePunchSubmit = async () => {
    if (!canPunch) return;

    if (factoryInputMissing) {
      showToast("Mandatory: Please mention the Factory Name and details in remarks.", 'warning');
      return;
    }

    if (withoutLocation && !remarks.trim()) {
      showToast('Mandatory: Please enter why your location is not available.', 'warning');
      return;
    }

    if (status !== 'idle' || !locationReady) return;

    let selfieData: string | null = null;

    // Try live stream first, then fallback photo
    if (stream && canvasRef.current) {
      selfieData = takeSelfie(canvasRef.current);
    } else if (fallbackPhoto) {
      selfieData = fallbackPhoto;
    } else {
      // No photo at all — try taking one now
      selfieData = await takePhoto();
      if (selfieData) setFallbackPhoto(selfieData);
    }

    if (!selfieData) return;

    if (withoutLocation) {
      await submitPunch(
        dutyType,
        buildNoLocationRemarks(locationFailure || 'unknown', remarks, locationDiagnostics),
        { lat: 0, lng: 0, address: NO_LOCATION_ADDRESS },
        selfieData
      );
    } else {
      await submitPunch(dutyType, remarks, isCheckOut ? null : location, selfieData);
    }
  };

  const handleBack = () => {
    stopCamera();
    if (onFinish) onFinish();
  };

  const hasPhoto = !!stream || !!fallbackPhoto;

  if (isLoading) return <div className="h-screen flex items-center justify-center bg-white"><Loader2 className="animate-spin text-blue-600" size={48} /></div>;

  return (
    <div className="fixed inset-0 bg-[#fcfdfe] z-[9999] flex flex-col animate-in slide-in-from-bottom-6 duration-500 overflow-hidden">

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

      <div className="flex-1 flex flex-col items-center justify-center px-6 min-h-0">
        <CameraFeed
          videoRef={videoRef}
          stream={stream}
          error={cameraError}
          facingMode={facingMode}
          isMobile={isMobile}
          isTorchOn={isTorchOn}
          toggleTorch={toggleTorch}
          toggleCamera={toggleCamera}
          showSuccess={status === 'success'}
          fallbackPhoto={fallbackPhoto}
          onTakePhoto={handleTakePhoto}
          photoLoading={cameraLoading}
        >
          {!isCheckOut && status !== 'success' && (
            <LocationDisplay
              location={location}
              isLocating={isLocating}
              error={locationError}
              onRetry={() => detectLocation(true)}
            />
          )}
        </CameraFeed>
      </div>

      <AttendanceActions
        dutyType={dutyType}
        dutyLabel={dutyType === 'FACTORY' ? (appConfig?.dutyLabel2 || 'Factory') : (appConfig?.dutyLabel1 || 'Office')}
        remarks={remarks}
        setRemarks={setRemarks}
        onSubmit={handlePunchSubmit}
        status={status}
        activeRecord={activeRecord}
        canSkipLocation={canSkipLocation}
        withoutLocation={withoutLocation}
        onToggleWithoutLocation={handleToggleWithoutLocation}
        isDisabled={!canPunch || !locationReady || (!isCheckOut && isLocating) || status !== 'idle' || !hasPhoto || factoryInputMissing || (withoutLocation && !remarks.trim())}
      />

      <canvas ref={canvasRef} className="hidden" />
    </div>
  );
};

export default Attendance;
