package com.gracewood.industry.pings;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Periodic duty-location capture.
 *
 * WorkManager runs this even when the WebView is closed or the task was
 * swiped away. It obtains one fresh fix (Fused -> GPS -> Network, with a
 * deduplicated last-known fallback), appends it to the durable queue, and
 * flushes every queued session with its own ping token.
 *
 * Limit: Android force-stop cancels WorkManager until the user opens the app
 * again. No third-party app can bypass that OS rule.
 */
public class DutyPingWorker extends Worker {

    private static final String TAG = "DutyPingWorker";
    private static final long LAST_KNOWN_MAX_AGE_MS = 15 * 60 * 1000L;
    private static final long RECENT_CHECKIN_FIX_MAX_AGE_MS = 5 * 60 * 1000L;

    public DutyPingWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        try {
            boolean flushOnly = getInputData().getBoolean("flushOnly", false);
            if (!flushOnly && DutyPingStore.isActive(context)) {
                boolean force = getInputData().getBoolean("force", false);
                if (force) DutyPingStore.clearThrottle(context);
                // Skip GPS acquisition when already inside the throttle window
                // (for example, an app-resume token refresh) and go straight to flush.
                if (force || !DutyPingStore.isThrottled(context)) {
                    captureOne(context);
                }
            }
            // Always flush: a one-time worker is also used to drain the queue
            // after check-out, when active is already false.
            DutyPingStore.flush(context);
        } catch (Exception e) {
            Log.w(TAG, "duty ping worker failed", e);
            DutyPingStore.setError(context, "Location capture failed: " + e.getMessage());
        }
        return Result.success();
    }

    private void captureOne(Context context) {
        boolean hasFine = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        if (!hasFine && !hasCoarse) {
            DutyPingStore.setError(context, "Location permission is off — open the app and allow location");
            return;
        }

        LocationManager manager = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        if (manager == null) {
            DutyPingStore.setError(context, "Location service is unavailable");
            return;
        }

        List<String> activeProviders = new ArrayList<>();
        List<String> lastKnownProviders = new ArrayList<>();
        try {
            List<String> available = manager.getProviders(true);
            // Android 12+ (API 31+) exposes the system FUSED_PROVIDER which combines
            // GPS, Wi-Fi and cell triangulation — dramatically faster and far more
            // reliable indoors than raw GPS_PROVIDER alone.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                    && available.contains(LocationManager.FUSED_PROVIDER)) {
                activeProviders.add(LocationManager.FUSED_PROVIDER);
                lastKnownProviders.add(LocationManager.FUSED_PROVIDER);
            }
            if (hasFine && available.contains(LocationManager.GPS_PROVIDER)) {
                activeProviders.add(LocationManager.GPS_PROVIDER);
                lastKnownProviders.add(LocationManager.GPS_PROVIDER);
            }
            if (available.contains(LocationManager.NETWORK_PROVIDER)) {
                activeProviders.add(LocationManager.NETWORK_PROVIDER);
                lastKnownProviders.add(LocationManager.NETWORK_PROVIDER);
            }
            // PASSIVE_PROVIDER never triggers a fresh fix; use it only for last-known.
            if (available.contains(LocationManager.PASSIVE_PROVIDER)) {
                lastKnownProviders.add(LocationManager.PASSIVE_PROVIDER);
            }
        } catch (Exception e) {
            Log.w(TAG, "could not list location providers", e);
        }

        AtomicBoolean securityDenied = new AtomicBoolean(false);
        Location location = null;
        for (String provider : activeProviders) {
            long timeoutSeconds = LocationManager.NETWORK_PROVIDER.equals(provider) ? 10L : 15L;
            location = requestFresh(manager, provider, timeoutSeconds, securityDenied);
            if (location != null) break;
        }

        boolean usedLastKnown = false;
        if (location == null) {
            location = newestLastKnown(manager, lastKnownProviders, DutyPingStore.lastFixTime(context));
            usedLastKnown = location != null;
        }

        if (location == null) {
            boolean missingBackground = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    && ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                        != PackageManager.PERMISSION_GRANTED;
            if (securityDenied.get() || missingBackground) {
                DutyPingStore.setError(context,
                        "Background location is not allowed — open the app and choose 'Allow all the time'");
            } else {
                DutyPingStore.setError(context, "No fresh GPS fix yet — will retry in 15 minutes");
            }
            return;
        }

        long nowMs = System.currentTimeMillis();
        long rawFixTime = location.getTime();
        long capturedAt = rawFixTime > 0 ? Math.min(rawFixTime, nowMs) : nowMs;
        // Right after check-in, a fallback last-known fix from a couple minutes earlier
        // would fall before the server's check_in - 60s window and be dropped. Clamp
        // a fresh (<5 min) fallback fix to now so the first duty point is preserved.
        long sessionStart = DutyPingStore.sessionStartedAt(context);
        if (usedLastKnown
                && sessionStart > 0
                && capturedAt < sessionStart - 30_000L
                && (nowMs - capturedAt) <= RECENT_CHECKIN_FIX_MAX_AGE_MS) {
            capturedAt = nowMs;
        }

        boolean stored = DutyPingStore.addPing(
                context,
                location.getLatitude(),
                location.getLongitude(),
                location.hasAccuracy() ? location.getAccuracy() : 0d,
                capturedAt,
                rawFixTime > 0 ? rawFixTime : capturedAt);
        if (stored) {
            Log.i(TAG, "stored location ping for " + DutyPingStore.attendanceId(context));
        }
    }

    private Location requestFresh(
            LocationManager manager,
            String provider,
            long timeoutSeconds,
            AtomicBoolean securityDenied) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            final CountDownLatch latch = new CountDownLatch(1);
            final AtomicReference<Location> result = new AtomicReference<>();
            CancellationSignal cancellation = new CancellationSignal();
            try {
                manager.getCurrentLocation(
                        provider,
                        cancellation,
                        ContextCompat.getMainExecutor(getApplicationContext()),
                        location -> {
                            result.set(location);
                            latch.countDown();
                        });
                if (!latch.await(timeoutSeconds, TimeUnit.SECONDS)) {
                    cancellation.cancel();
                }
                return result.get();
            } catch (SecurityException e) {
                securityDenied.set(true);
                return null;
            } catch (Exception e) {
                try { cancellation.cancel(); } catch (Exception ignored) {}
                return null;
            }
        }

        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<Location> result = new AtomicReference<>();
        final LocationListener listener = location -> {
            result.set(location);
            latch.countDown();
        };
        try {
            manager.requestSingleUpdate(provider, listener, Looper.getMainLooper());
            latch.await(timeoutSeconds, TimeUnit.SECONDS);
            return result.get();
        } catch (SecurityException e) {
            securityDenied.set(true);
            return null;
        } catch (Exception e) {
            return null;
        } finally {
            try { manager.removeUpdates(listener); } catch (Exception ignored) {}
        }
    }

    private Location newestLastKnown(LocationManager manager, List<String> providers, long lastFixTimeMs) {
        Location best = null;
        for (String provider : providers) {
            try {
                Location candidate = manager.getLastKnownLocation(provider);
                if (candidate == null) continue;
                if (best == null || candidate.getTime() > best.getTime()) best = candidate;
            } catch (Exception ignored) {
                // provider disappeared / permission changed
            }
        }
        if (best == null) return null;
        if (lastFixTimeMs > 0 && best.getTime() <= lastFixTimeMs) return null;
        long age = System.currentTimeMillis() - best.getTime();
        return age >= 0 && age <= LAST_KNOWN_MAX_AGE_MS ? best : null;
    }
}
