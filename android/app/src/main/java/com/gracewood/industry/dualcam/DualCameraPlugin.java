package com.gracewood.industry.dualcam;

import android.Manifest;
import android.app.Activity;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Capacitor bridge for simultaneous/sequential front+rear attendance capture.
 *
 * JS surface (see src/services/dualCamera/native.ts):
 *   getCapabilities() -> NativeDualCameraReport
 *   capturePair({ maxDimension, quality, mirrorFront, strategy }) -> base64 JPEGs
 *
 * The plugin is registered manually in MainActivity, so no npm package or
 * capacitor.settings.gradle entry is required.
 */
@CapacitorPlugin(
        name = "DualCamera",
        permissions = {
                @Permission(strings = { Manifest.permission.CAMERA }, alias = "camera")
        }
)
public class DualCameraPlugin extends Plugin {

    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
    }

    @PluginMethod
    public void getCapabilities(final PluginCall call) {
        executor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject report = DualCameraCapture.getCapabilities(getContext());
                    resolveOnUi(call, JSObject.fromJSONObject(report));
                } catch (Exception e) {
                    rejectOnUi(call, messageOf(e), "CAPABILITIES_FAILED", e);
                }
            }
        });
    }

    @PluginMethod
    public void capturePair(final PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call, "cameraPermissionCallback");
            return;
        }
        startCapture(call);
    }

    @PermissionCallback
    private void cameraPermissionCallback(final PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED) {
            startCapture(call);
        } else {
            call.reject("Camera permission was denied.", "PERMISSION_DENIED");
        }
    }

    private void startCapture(final PluginCall call) {
        final int maxDimension = intOption(call, "maxDimension", 1280);
        final int quality = intOption(call, "quality", 82);
        final Boolean mirrorValue = call.getBoolean("mirrorFront", Boolean.TRUE);
        final boolean mirrorFront = mirrorValue == null || mirrorValue.booleanValue();
        String strategy = call.getString("strategy", "auto");
        if (strategy == null || !Arrays.asList("auto", "concurrent", "sequential", "single").contains(strategy)) {
            strategy = "auto";
        }
        final String captureStrategy = strategy;

        executor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    Activity activity = getActivity();
                    DualCameraCapture.PairResult result = DualCameraCapture.capturePair(
                            getContext(),
                            activity,
                            maxDimension,
                            quality,
                            mirrorFront,
                            captureStrategy
                    );
                    resolveOnUi(call, toJSObject(result));
                } catch (Exception e) {
                    rejectOnUi(call, messageOf(e), "CAPTURE_FAILED", e);
                }
            }
        });
    }

    private JSObject toJSObject(DualCameraCapture.PairResult result) {
        JSObject ret = new JSObject();
        ret.put("available", true);
        ret.put("mode", result.mode);
        ret.put("front", encode(result.front));
        ret.put("rear", encode(result.rear));
        ret.put("skewMs", result.skewMs);
        ret.put("frontCapturedAt", result.front == null ? 0L : result.front.capturedAtMs);
        ret.put("rearCapturedAt", result.rear == null ? 0L : result.rear.capturedAtMs);
        ret.put("frontWidth", result.front == null ? 0 : result.front.width);
        ret.put("frontHeight", result.front == null ? 0 : result.front.height);
        ret.put("rearWidth", result.rear == null ? 0 : result.rear.width);
        ret.put("rearHeight", result.rear == null ? 0 : result.rear.height);
        ret.put("frontBytes", result.front == null ? 0 : result.front.bytes.length);
        ret.put("rearBytes", result.rear == null ? 0 : result.rear.bytes.length);
        ret.put("apiLevel", result.apiLevel);
        ret.put("concurrentSupported", result.concurrentSupported);
        ret.put("warnings", new JSArray(result.warnings));
        return ret;
    }

    private static String encode(DualCameraCapture.Shot shot) {
        if (shot == null || shot.bytes == null || shot.bytes.length == 0) return null;
        return Base64.encodeToString(shot.bytes, Base64.NO_WRAP);
    }

    private static int intOption(final PluginCall call, String name, int fallback) {
        Integer value = call.getInt(name, Integer.valueOf(fallback));
        return value == null ? fallback : value.intValue();
    }

    private void resolveOnUi(final PluginCall call, final JSObject data) {
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve(data);
            return;
        }
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                call.resolve(data);
            }
        });
    }

    private void rejectOnUi(final PluginCall call, final String message, final String code, final Exception cause) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject(message, code, cause);
            return;
        }
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                call.reject(message, code, cause);
            }
        });
    }

    private static String messageOf(Exception e) {
        String message = e.getMessage();
        return message == null || message.isEmpty() ? e.getClass().getSimpleName() : message;
    }
}
