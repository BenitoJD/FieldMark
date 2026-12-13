package com.gracewood.industry.pings;

import android.content.Context;

import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import java.util.concurrent.TimeUnit;

/** Registers the 15-minute duty-location worker with WorkManager. */
final class DutyPingScheduler {

    private static final String UNIQUE_PERIODIC = "duty-location-pings";
    private static final String UNIQUE_NOW = "duty-location-now";
    private static final String UNIQUE_FLUSH = "duty-location-flush";
    private static final String UNIQUE_ONLINE_FLUSH = "duty-location-online-flush";
    private static final long PERIOD_MINUTES = 15L;

    private DutyPingScheduler() {}

    static void start(Context context) {
        start(context, true);
    }

    /**
     * Schedule the 15-minute periodic worker and an immediate first fix.
     *
     * The periodic request carries an initial delay equal to the period so it
     * does not race with UNIQUE_NOW at t=0. Re-entering start() for the same
     * already-active session (e.g. MainLayout mounting 1.5 s after Attendance)
     * keeps both the periodic cadence and any in-flight GPS fix intact.
     */
    static void start(Context context, boolean newSession) {
        WorkManager manager = WorkManager.getInstance(context);
        long periodMinutes = Math.max(PERIOD_MINUTES, DutyPingStore.intervalMinutes(context));
        PeriodicWorkRequest periodic = new PeriodicWorkRequest.Builder(
                DutyPingWorker.class, periodMinutes, TimeUnit.MINUTES)
                .setInitialDelay(periodMinutes, TimeUnit.MINUTES)
                .addTag("duty-location")
                .build();
        manager.enqueueUniquePeriodicWork(
                UNIQUE_PERIODIC,
                newSession ? ExistingPeriodicWorkPolicy.UPDATE : ExistingPeriodicWorkPolicy.KEEP,
                periodic);
        manager.enqueueUniqueWork(
                UNIQUE_NOW,
                newSession ? ExistingWorkPolicy.REPLACE : ExistingWorkPolicy.KEEP,
                oneTime(false, false, 0, false));
    }

    static void now(Context context, boolean force) {
        now(context, force, 0);
    }

    static void now(Context context, boolean force, int delaySeconds) {
        WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_NOW,
                force || delaySeconds > 0 ? ExistingWorkPolicy.REPLACE : ExistingWorkPolicy.KEEP,
                oneTime(force, false, delaySeconds, false));
    }

    static void flush(Context context) {
        WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_FLUSH,
                ExistingWorkPolicy.REPLACE,
                oneTime(false, true, 0, false));
    }

    /** Drain offline-queued pings automatically as soon as connectivity returns. */
    static void flushWhenOnline(Context context) {
        WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_ONLINE_FLUSH,
                ExistingWorkPolicy.KEEP,
                oneTime(false, true, 0, true));
    }

    /** Cancel periodic capture without enqueueing another flush (e.g. server closed session). */
    static void cancelPeriodic(Context context) {
        WorkManager manager = WorkManager.getInstance(context);
        manager.cancelUniqueWork(UNIQUE_PERIODIC);
        manager.cancelUniqueWork(UNIQUE_NOW);
    }

    static void stop(Context context) {
        cancelPeriodic(context);
        // A final one-time worker drains pings captured before check-out, using
        // each session's own token even though tracking is now inactive.
        WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_FLUSH,
                ExistingWorkPolicy.REPLACE,
                oneTime(false, true, 0, false));
    }

    private static OneTimeWorkRequest oneTime(
            boolean force,
            boolean flushOnly,
            int delaySeconds,
            boolean requireNetwork) {
        OneTimeWorkRequest.Builder builder = new OneTimeWorkRequest.Builder(DutyPingWorker.class)
                .addTag("duty-location")
                .setInputData(new androidx.work.Data.Builder()
                        .putBoolean("force", force)
                        .putBoolean("flushOnly", flushOnly)
                        .build());
        if (delaySeconds > 0) {
            builder.setInitialDelay(Math.min(delaySeconds, 600), TimeUnit.SECONDS);
        }
        if (requireNetwork) {
            builder.setConstraints(new Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build());
        }
        return builder.build();
    }
}
