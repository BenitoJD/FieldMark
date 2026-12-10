package com.gracewood.industry;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.webkit.PermissionRequest;

import androidx.core.content.ContextCompat;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.gracewood.industry.dualcam.DualCameraPlugin;
import com.gracewood.industry.pings.DutyPingsPlugin;
import com.gracewood.industry.updates.AppUpdaterPlugin;

/**
 * Fixes the check-in crash:
 *   IllegalStateException: Either grant() or deny() has been already called.
 *     at BridgeWebChromeClient.lambda$onPermissionRequest$2
 *
 * Capacitor's BridgeWebChromeClient stores ONE permissionListener slot for
 * WebView PermissionRequests (camera/mic). The listener is never cleared, so
 * when a second system-permission result is delivered (e.g. location asked by
 * the Geolocation plugin while a camera request is pending), the stale
 * listener fires grant() on an already-answered PermissionRequest and the
 * RuntimeException kills the app mid check-in.
 *
 * This client resolves WebView permission requests directly and locally:
 *  - if the OS permission is already granted → grant() immediately;
 *  - otherwise deny() once (the JS pre-flight in nativePermissions.ts already
 *    asked the user through the Capacitor plugins before this point).
 * Every grant()/deny() is wrapped so a double-answer can never crash the app.
 */
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins: registered before onCreate so the Bridge builder sees them.
        registerPlugin(DualCameraPlugin.class);
        registerPlugin(DutyPingsPlugin.class);
        registerPlugin(AppUpdaterPlugin.class);

        super.onCreate(savedInstanceState);

        Bridge bridge = this.bridge;
        if (bridge == null || bridge.getWebView() == null) return;

        bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(bridge) {
            private boolean answered(PermissionRequest request) {
                try {
                    // PermissionRequest#getResourceId() stays stable after a
                    // response; there is no public "answered" probe, so we
                    // simply guard the grant/deny calls below.
                    return false;
                } catch (Exception e) {
                    return true;
                }
            }

            private void safeGrant(PermissionRequest request) {
                try {
                    request.grant(request.getResources());
                } catch (IllegalStateException | IllegalArgumentException ignored) {
                    // Already answered — Capacitor's stale-listener race.
                }
            }

            private void safeDeny(PermissionRequest request) {
                try {
                    request.deny();
                } catch (IllegalStateException | IllegalArgumentException ignored) {
                    // Already answered.
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    try {
                        boolean allGranted = true;
                        for (String resource : request.getResources()) {
                            String androidPerm = null;
                            if ("android.webkit.resource.VIDEO_CAPTURE".equals(resource)) {
                                androidPerm = Manifest.permission.CAMERA;
                            } else if ("android.webkit.resource.AUDIO_CAPTURE".equals(resource)) {
                                androidPerm = Manifest.permission.RECORD_AUDIO;
                            } else if (resource.contains("GEOLOCATION") || resource.contains("MIDI")) {
                                // Geolocation/MIDI requests have no direct Android
                                // permission mapping here — grant as the page is
                                // already gated by the plugin pre-flight.
                                continue;
                            }
                            if (androidPerm != null
                                    && ContextCompat.checkSelfPermission(MainActivity.this, androidPerm)
                                        != PackageManager.PERMISSION_GRANTED) {
                                allGranted = false;
                                break;
                            }
                        }
                        if (allGranted) {
                            safeGrant(request);
                        } else {
                            safeDeny(request);
                        }
                    } catch (Exception ignored) {
                        // Never let a permission-delivery race kill the app.
                    }
                });
            }
        });
    }
}
