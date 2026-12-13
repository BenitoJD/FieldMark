package com.gracewood.industry.pings;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Capacitor bridge for durable duty-location logging.
 *
 * JS surface:
 *   startTracking({ apiBaseUrl, token, attendanceId, intervalMinutes })
 *   stopTracking()
 *   updateToken({ token, attendanceId? })
 *   getStatus()
 *   runNow()                       (diagnostics / tests)
 *   requestBackgroundPermission()
 *   checkPermissions()
 *   openAppSettings()
 */
@CapacitorPlugin(
        name = "DutyPings",
        permissions = {
                @Permission(
                        alias = "location",
                        strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
                @Permission(
                        alias = "backgroundLocation",
                        strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION })
        }
)
public class DutyPingsPlugin extends Plugin {

    private boolean hasAnyLocationPermission() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void startTracking(PluginCall call) {
        if (!hasAnyLocationPermission()) {
            requestPermissionForAlias("location", call, "locationPermissionCallback");
            return;
        }
        startTrackingNow(call);
    }

    @PermissionCallback
    private void locationPermissionCallback(PluginCall call) {
        if (hasAnyLocationPermission()) {
            startTrackingNow(call);
        } else {
            call.reject("Location permission is required for duty tracking.", "PERMISSION_DENIED");
        }
    }

    private void startTrackingNow(PluginCall call) {
        String apiBaseUrl = call.getString("apiBaseUrl");
        if (apiBaseUrl == null || apiBaseUrl.trim().isEmpty()) {
            call.reject("apiBaseUrl is required", "INVALID_CONFIG");
            return;
        }
        String normalized = apiBaseUrl.trim();
        while (normalized.endsWith("/")) normalized = normalized.substring(0, normalized.length() - 1);

        String token = call.getString("token", null);
        String attendanceId = call.getString("attendanceId", null);
        if (attendanceId == null || attendanceId.isEmpty()) {
            call.reject("attendanceId is required — start tracking from an open attendance session", "NO_ATTENDANCE");
            return;
        }
        Integer requested = call.getInt("intervalMinutes", Integer.valueOf(15));
        int minutes = requested == null ? 15 : Math.max(1, Math.min(60, requested.intValue()));

        try {
            boolean newSession = DutyPingStore.configure(getContext(), normalized, token, attendanceId, minutes);
            DutyPingScheduler.start(getContext(), newSession);
        } catch (Exception e) {
            call.reject("Could not schedule duty tracking: " + e.getMessage(), "SCHEDULE_FAILED", e);
            return;
        }
        resolveStatus(call, true);
    }

    @PluginMethod
    public void stopTracking(PluginCall call) {
        try {
            DutyPingStore.markInactive(getContext());
            DutyPingScheduler.stop(getContext());
        } catch (Exception e) {
            call.reject("Could not stop duty tracking: " + e.getMessage(), "STOP_FAILED", e);
            return;
        }
        resolveStatus(call, false);
    }

    @PluginMethod
    public void updateToken(PluginCall call) {
        String token = call.getString("token");
        if (token == null || token.isEmpty()) {
            call.reject("token is required", "INVALID_CONFIG");
            return;
        }
        if (!DutyPingStore.isActive(getContext())) {
            call.reject("Duty tracking is not running", "NOT_RUNNING");
            return;
        }
        String expectedAttendance = call.getString("attendanceId", null);
        String currentAttendance = DutyPingStore.attendanceId(getContext());
        if (expectedAttendance != null && !expectedAttendance.isEmpty()
                && !expectedAttendance.equals(currentAttendance)) {
            call.reject("Duty tracking is bound to a different session", "SESSION_MISMATCH");
            return;
        }
        try {
            DutyPingStore.updateToken(getContext(), token);
            DutyPingScheduler.now(getContext(), false);
        } catch (Exception e) {
            call.reject("Could not update the tracking token: " + e.getMessage(), "UPDATE_FAILED", e);
            return;
        }
        resolveStatus(call, false);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        resolveStatus(call, false);
    }

    @PluginMethod
    public void runNow(PluginCall call) {
        try {
            Boolean forceValue = call.getBoolean("force", Boolean.FALSE);
            Integer delay = call.getInt("delaySeconds", Integer.valueOf(0));
            int delaySeconds = delay == null ? 0 : Math.max(0, Math.min(600, delay.intValue()));
            DutyPingScheduler.now(
                    getContext(),
                    forceValue != null && forceValue.booleanValue(),
                    delaySeconds);
        } catch (Exception e) {
            call.reject("Could not enqueue a location worker: " + e.getMessage(), "ENQUEUE_FAILED", e);
            return;
        }
        JSObject ret = new JSObject();
        ret.put("enqueued", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestBackgroundPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                || getPermissionState("backgroundLocation") == PermissionState.GRANTED) {
            resolvePermissions(call);
            return;
        }
        if (!hasAnyLocationPermission()) {
            JSObject ret = new JSObject();
            ret.put("location", permissionName("location"));
            ret.put("backgroundLocation", permissionName("backgroundLocation"));
            ret.put("needsSettings", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("backgroundLocation", call, "backgroundPermissionCallback");
    }

    @PermissionCallback
    private void backgroundPermissionCallback(PluginCall call) {
        resolvePermissions(call);
    }

    @PluginMethod
    public void checkPermissions(PluginCall call) {
        resolvePermissions(call);
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open app settings", "SETTINGS_FAILED", e);
        }
    }

    private void resolveStatus(PluginCall call, boolean started) {
        JSObject ret = new JSObject();
        ret.put("running", DutyPingStore.isActive(getContext()));
        ret.put("started", started);
        ret.put("attendanceId", DutyPingStore.attendanceId(getContext()));
        ret.put("pending", DutyPingStore.pendingCount(getContext()));
        ret.put("lastPingAt", DutyPingStore.lastPingAt(getContext()));
        ret.put("lastPingText", DutyPingStore.lastPingText(getContext()));
        ret.put("lastError", DutyPingStore.lastError(getContext()));
        ret.put("intervalMinutes", DutyPingStore.intervalMinutes(getContext()));
        ret.put("location", permissionName("location"));
        ret.put("backgroundLocation", permissionName("backgroundLocation"));
        call.resolve(ret);
    }

    private void resolvePermissions(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("location", permissionName("location"));
        ret.put("backgroundLocation", permissionName("backgroundLocation"));
        ret.put("needsSettings", !"granted".equals(permissionName("backgroundLocation"))
                && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        call.resolve(ret);
    }

    private String permissionName(String alias) {
        if ("backgroundLocation".equals(alias) && Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return "granted";
        }
        if ("location".equals(alias) && hasAnyLocationPermission()) {
            return "granted";
        }
        PermissionState state = getPermissionState(alias);
        if (state == null) return "prompt";
        return state.toString().toLowerCase();
    }
}
