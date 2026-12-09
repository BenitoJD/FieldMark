package com.gracewood.industry.pings;

import android.content.Context;

import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import java.util.concurrent.TimeUnit;

/** Registers the 15-minute duty-location worker with WorkManager. */
final class DutyPingScheduler {

    private static final String UNIQUE_PERIODIC = "duty-location-pings";
    private static final String UNIQUE_NOW = "duty-location-now";
    private static final String UNIQUE_FLUSH = "duty-location-flush";
    private static final long PERIOD_MINUTES = 15L;

    private DutyPingScheduler() {}

    static void start(Context context) {
        WorkManager manager = WorkManager.getInstance(context);
        PeriodicWorkRequest periodic = new PeriodicWorkRequest.Builder(
                DutyPingWorker.class, PERIOD_MINUTES, TimeUnit.MINUTES)
                .addTag("duty-location")
                .build();
        manager.enqueueUniquePeriodicWork(UNIQUE_PERIODIC, ExistingPeriodicWorkPolicy.UPDATE, periodic);
        manager.enqueueUniqueWork(UNIQUE_NOW, ExistingWorkPolicy.REPLACE, oneTime(false, 0));
    }

    static void now(Context context, boolean force) {
        now(context, force, 0);
    }

    static void now(Context context, boolean force, int delaySeconds) {
        WorkManager.getInstance(context)
                .enqueueUniqueWork(UNIQUE_NOW, ExistingWorkPolicy.REPLACE, oneTime(force, delaySeconds));
    }

    static void flush(Context context) {
        WorkManager.getInstance(context)
                .enqueueUniqueWork(UNIQUE_FLUSH, ExistingWorkPolicy.REPLACE, oneTime(false, 0));
    }

    static void stop(Context context) {
        WorkManager manager = WorkManager.getInstance(context);
        manager.cancelUniqueWork(UNIQUE_PERIODIC);
        manager.cancelUniqueWork(UNIQUE_NOW);
        // A final one-time worker drains pings captured before check-out, using
        // each session's own token even though tracking is now inactive.
        manager.enqueueUniqueWork(UNIQUE_FLUSH, ExistingWorkPolicy.REPLACE, oneTime(false, 0));
    }

    private static OneTimeWorkRequest oneTime(boolean force, int delaySeconds) {
        OneTimeWorkRequest.Builder builder = new OneTimeWorkRequest.Builder(DutyPingWorker.class)
                .addTag("duty-location")
                .setInputData(new androidx.work.Data.Builder().putBoolean("force", force).build());
        if (delaySeconds > 0) {
            builder.setInitialDelay(Math.min(delaySeconds, 600), TimeUnit.SECONDS);
        }
        return builder.build();
    }
}
