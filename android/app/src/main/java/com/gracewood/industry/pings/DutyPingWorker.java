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
import java.util.concurrent.atomic.AtomicReference;

/**
 * Periodic duty-location capture.
 *
 * WorkManager runs this even when the WebView is closed or the task was
 * swiped away. It obtains one fresh fix (GPS, then network, with a last-known
 * fallback), appends it to the durable queue, and flushes every queued session
 * with its own ping token.
 *
 * Limit: Android force-stop cancels WorkManager until the user opens the app
 * again. No third-party app can bypass that OS rule.
 */
public class DutyPingWorker extends Worker {

    private static final String TAG = "DutyPingWorker";
    private static final long LAST_KNOWN_MAX_AGE_MS = 10 * 60 * 1000L;

    public DutyPingWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        try {
            if (DutyPingStore.isActive(context)) {
                boolean force = getInputData().getBoolean("force", false);
                if (force) DutyPingStore.clearThrottle(context);
                captureOne(context);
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
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
                != PackageManager.PERMISSION_GRANTED) {
            DutyPingStore.setError(context, "Location permission is off — open the app and allow location");
            return;
        }

        LocationManager manager = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        if (manager == null) {
            DutyPingStore.setError(context, "Location service is unavailable");
            return;
        }

        List<String> providers = new ArrayList<>();
        try {
            List<String> available = manager.getProviders(true);
            if (available.contains(LocationManager.GPS_PROVIDER)) providers.add(LocationManager.GPS_PROVIDER);
            if (available.contains(LocationManager.NETWORK_PROVIDER)) providers.add(LocationManager.NETWORK_PROVIDER);
            if (available.contains(LocationManager.PASSIVE_PROVIDER)) providers.add(LocationManager.PASSIVE_PROVIDER);
        } catch (Exception e) {
            Log.w(TAG, "could not list location providers", e);
        }

        Location location = null;
        for (String provider : providers) {
            long timeoutSeconds = LocationManager.GPS_PROVIDER.equals(provider) ? 15L : 10L;
            location = requestFresh(manager, provider, timeoutSeconds);
            if (location != null) break;
        }

        if (location == null) {
            location = newestLastKnown(manager, providers);
        }

        if (location == null) {
            DutyPingStore.setError(context, "No fresh GPS fix yet — will retry in 15 minutes");
            return;
        }

        boolean stored = DutyPingStore.addPing(
                context,
                location.getLatitude(),
                location.getLongitude(),
                location.hasAccuracy() ? location.getAccuracy() : 0d,
                location.getTime() > 0 ? location.getTime() : System.currentTimeMillis());
        if (stored) {
            Log.i(TAG, "stored location ping for " + DutyPingStore.attendanceId(context));
        }
    }

    private Location requestFresh(LocationManager manager, String provider, long timeoutSeconds) {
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
                DutyPingStore.setError(getApplicationContext(),
                        "Background location is not allowed — open the app and choose 'Allow all the time'");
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
            DutyPingStore.setError(getApplicationContext(),
                    "Background location is not allowed — open the app and choose 'Allow all the time'");
            return null;
        } catch (Exception e) {
            return null;
        } finally {
            try { manager.removeUpdates(listener); } catch (Exception ignored) {}
        }
    }

    private Location newestLastKnown(LocationManager manager, List<String> providers) {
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
        long age = System.currentTimeMillis() - best.getTime();
        return age >= 0 && age <= LAST_KNOWN_MAX_AGE_MS ? best : null;
    }
}
