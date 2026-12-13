package com.gracewood.industry.pings;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;

/**
 * Durable storage for duty location pings.
 *
 * WorkManager can run this while the WebView is gone, so the pending queue and
 * the session token live in SharedPreferences rather than React state.
 * Pings are grouped by attendance id: an offline check-out flush can still use
 * the old session token after a new session has started, and a new token only
 * refreshes its own session.
 */
final class DutyPingStore {

    private static final String TAG = "DutyPingStore";
    static final String PREFS = "duty_ping_config";
    static final String KEY_ACTIVE = "active";
    static final String KEY_API_BASE = "api_base";
    static final String KEY_TOKEN = "token";
    static final String KEY_ATTENDANCE_ID = "attendance_id";
    static final String KEY_INTERVAL_MINUTES = "interval_minutes";
    static final String KEY_LAST_PING_AT = "last_ping_at";
    static final String KEY_LAST_PING_TEXT = "last_ping_text";
    static final String KEY_LAST_ERROR = "last_error";
    static final String KEY_SESSION_STARTED_AT = "session_started_at";
    static final String KEY_LAST_FIX_TIME = "last_fix_time";
    static final String KEY_SESSIONS = "sessions";

    private static final int MAX_PENDING = 5000;
    private static final int MAX_BATCH = 200;
    private static final int MAX_RESPONSE_BODY = 4096;
    private static final Object LOCK = new Object();
    private static boolean flushing = false;

    private DutyPingStore() {}

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean isActive(Context context) {
        return prefs(context).getBoolean(KEY_ACTIVE, false);
    }

    static int intervalMinutes(Context context) {
        return Math.max(1, Math.min(60, prefs(context).getInt(KEY_INTERVAL_MINUTES, 15)));
    }

    static String attendanceId(Context context) {
        return prefs(context).getString(KEY_ATTENDANCE_ID, null);
    }

    static String apiBase(Context context) {
        return prefs(context).getString(KEY_API_BASE, null);
    }

    static String token(Context context) {
        return prefs(context).getString(KEY_TOKEN, null);
    }

    static String lastError(Context context) {
        return prefs(context).getString(KEY_LAST_ERROR, null);
    }

    static void setError(Context context, String message) {
        prefs(context).edit().putString(KEY_LAST_ERROR, message == null ? "" : message).commit();
    }

    /** Diagnostics/retry: allow the next worker run to bypass the interval throttle. */
    static void clearThrottle(Context context) {
        prefs(context).edit().putLong(KEY_LAST_PING_AT, 0L).putLong(KEY_LAST_FIX_TIME, 0L).commit();
    }

    static long lastPingAt(Context context) {
        return prefs(context).getLong(KEY_LAST_PING_AT, 0L);
    }

    static long sessionStartedAt(Context context) {
        return prefs(context).getLong(KEY_SESSION_STARTED_AT, 0L);
    }

    static long lastFixTime(Context context) {
        return prefs(context).getLong(KEY_LAST_FIX_TIME, 0L);
    }

    static String lastPingText(Context context) {
        return prefs(context).getString(KEY_LAST_PING_TEXT, null);
    }

    static long throttleWindowMs(int intervalMinutes) {
        int clamped = Math.max(1, Math.min(60, intervalMinutes));
        long fullMs = clamped * 60_000L;
        // WorkManager ticks have jitter and GPS fixes take 15-35 s; leave 2 min
        // slack on 5+ min intervals so a normal 15-minute run is never dropped.
        long slackMs = clamped >= 5 ? 120_000L : 30_000L;
        return Math.max(30_000L, fullMs - slackMs);
    }

    static boolean isThrottled(Context context) {
        synchronized (LOCK) {
            SharedPreferences p = prefs(context);
            long lastPing = p.getLong(KEY_LAST_PING_AT, 0L);
            if (lastPing <= 0L) return false;
            int interval = Math.max(1, Math.min(60, p.getInt(KEY_INTERVAL_MINUTES, 15)));
            return System.currentTimeMillis() - lastPing < throttleWindowMs(interval);
        }
    }

    /**
     * Persist active session config. Returns true when a new session or a
     * previously-stopped worker is starting (scheduler should UPDATE/REPLACE);
     * false when refreshing an already-active session (scheduler should KEEP).
     */
    static boolean configure(Context context, String apiBaseUrl, String pingToken, String attendance, int interval) {
        synchronized (LOCK) {
            SharedPreferences p = prefs(context);
            boolean wasActive = p.getBoolean(KEY_ACTIVE, false);
            String previousAttendance = p.getString(KEY_ATTENDANCE_ID, null);
            int previousInterval = p.getInt(KEY_INTERVAL_MINUTES, 15);
            boolean sessionChanged = previousAttendance == null || !previousAttendance.equals(attendance);
            long nowMs = System.currentTimeMillis();

            SharedPreferences.Editor editor = p.edit()
                .putBoolean(KEY_ACTIVE, true)
                .putString(KEY_API_BASE, apiBaseUrl)
                .putString(KEY_TOKEN, pingToken)
                .putString(KEY_ATTENDANCE_ID, attendance)
                .putInt(KEY_INTERVAL_MINUTES, interval)
                .putString(KEY_LAST_ERROR, "");
            if (sessionChanged) {
                // A new duty session always gets an immediate first point;
                // app resumes within the same session keep the throttle.
                editor
                    .putLong(KEY_LAST_PING_AT, 0L)
                    .putString(KEY_LAST_PING_TEXT, "")
                    .putLong(KEY_LAST_FIX_TIME, 0L)
                    .putLong(KEY_SESSION_STARTED_AT, nowMs);
            } else if (p.getLong(KEY_SESSION_STARTED_AT, 0L) <= 0L) {
                editor.putLong(KEY_SESSION_STARTED_AT, nowMs);
            }
            editor.commit();

            if (pingToken != null && attendance != null) {
                try {
                    JSONObject sessions = readSessions(context);
                    JSONObject session = sessions.optJSONObject(attendance);
                    if (session != null) {
                        session.put("token", pingToken);
                        session.put("apiBase", apiBaseUrl);
                        writeSessions(context, sessions);
                    }
                } catch (Exception e) {
                    Log.w(TAG, "configure could not update session token", e);
                }
            }
            return sessionChanged || !wasActive || previousInterval != interval;
        }
    }

    static void markInactive(Context context) {
        synchronized (LOCK) {
            prefs(context).edit().putBoolean(KEY_ACTIVE, false).commit();
        }
    }

    static void updateToken(Context context, String newToken) {
        synchronized (LOCK) {
            SharedPreferences p = prefs(context);
            p.edit().putString(KEY_TOKEN, newToken).commit();
            String attendance = p.getString(KEY_ATTENDANCE_ID, null);
            if (attendance == null) return;
            try {
                JSONObject sessions = readSessions(context);
                JSONObject session = sessions.optJSONObject(attendance);
                if (session != null) {
                    session.put("token", newToken);
                    writeSessions(context, sessions);
                }
            } catch (Exception e) {
                Log.w(TAG, "updateToken could not update session", e);
            }
        }
    }

    static boolean addPing(Context context, double latitude, double longitude, double accuracy, long capturedAtMs) {
        return addPing(context, latitude, longitude, accuracy, capturedAtMs, capturedAtMs);
    }

    /** Record one fix if the service is active. Returns true when a ping was stored. */
    static boolean addPing(
            Context context,
            double latitude,
            double longitude,
            double accuracy,
            long capturedAtMs,
            long rawFixTimeMs) {
        synchronized (LOCK) {
            SharedPreferences p = prefs(context);
            if (!p.getBoolean(KEY_ACTIVE, false)) return false;

            // WorkManager may run on app resume as well as every 15 minutes.
            // Never create extra trail points inside the throttle window.
            int intervalMinutes = Math.max(1, Math.min(60, p.getInt(KEY_INTERVAL_MINUTES, 15)));
            long lastPing = p.getLong(KEY_LAST_PING_AT, 0L);
            long nowMs = System.currentTimeMillis();
            if (lastPing > 0 && nowMs - lastPing < throttleWindowMs(intervalMinutes)) {
                return false;
            }

            String attendance = p.getString(KEY_ATTENDANCE_ID, null);
            String token = p.getString(KEY_TOKEN, null);
            String base = p.getString(KEY_API_BASE, null);
            if (attendance == null) return false;
            try {
                JSONObject sessions = readSessions(context);
                JSONObject session = sessions.optJSONObject(attendance);
                if (session == null) {
                    session = new JSONObject();
                    session.put("token", token);
                    session.put("apiBase", base);
                    session.put("pings", new JSONArray());
                    sessions.put(attendance, session);
                }
                if (token != null) session.put("token", token);
                if (base != null) session.put("apiBase", base);
                JSONArray pings = session.optJSONArray("pings");
                if (pings == null) {
                    pings = new JSONArray();
                    session.put("pings", pings);
                }
                JSONObject ping = new JSONObject();
                ping.put("id", UUID.randomUUID().toString());
                ping.put("latitude", latitude);
                ping.put("longitude", longitude);
                if (Double.isFinite(accuracy) && accuracy >= 0) ping.put("accuracy", accuracy);
                long at = capturedAtMs > 0 ? Math.min(capturedAtMs, nowMs) : nowMs;
                ping.put("epoch", at);
                ping.put("capturedAt", iso(at));
                pings.put(ping);
                trim(sessions);
                writeSessions(context, sessions);

                String text = new SimpleDateFormat("HH:mm", Locale.US).format(new Date(at));
                p.edit()
                    .putLong(KEY_LAST_PING_AT, nowMs)
                    .putLong(KEY_LAST_FIX_TIME, rawFixTimeMs > 0 ? rawFixTimeMs : at)
                    .putString(KEY_LAST_PING_TEXT, text)
                    .putString(KEY_LAST_ERROR, "")
                    .commit();
                return true;
            } catch (Exception e) {
                Log.w(TAG, "addPing failed", e);
                return false;
            }
        }
    }

    static int pendingCount(Context context) {
        synchronized (LOCK) {
            try {
                return totalPings(readSessions(context));
            } catch (Exception e) {
                return 0;
            }
        }
    }

    /**
     * Upload everything queued, oldest session first. Runs outside the lock
     * while the HTTP request is in flight so the UI status call cannot block
     * behind a slow network. Only one flush runs at a time.
     */
    static void flush(Context context) {
        synchronized (LOCK) {
            // The check-out path enqueues exactly one flush worker. Returning
            // immediately when another flush happened to be mid-request dropped
            // the final trail upload for good (the periodic work is already
            // cancelled), so wait for it and then run.
            long waitUntil = System.currentTimeMillis() + 30_000L;
            while (flushing) {
                long remaining = waitUntil - System.currentTimeMillis();
                if (remaining <= 0) return;
                try {
                    LOCK.wait(remaining);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
            flushing = true;
        }
        boolean shouldCancelPeriodic = false;
        boolean needsOnlineFlush = false;
        try {
            synchronized (LOCK) {
                pruneExpired(context);
            }
            java.util.Set<String> attempted = new java.util.HashSet<>();
            for (int batchNo = 0; batchNo < 20; batchNo++) {
                Batch batch;
                synchronized (LOCK) {
                    batch = nextBatch(context, attempted);
                }
                if (batch == null) break;
                PostResult res = post(batch.apiBase, batch.token, batch.pings);
                int code = res.statusCode;
                synchronized (LOCK) {
                    if (code >= 200 && code < 300) {
                        removeIds(context, batch.attendanceId, batch.ids);
                        prefs(context).edit().putString(KEY_LAST_ERROR, "").commit();
                        if (isSessionClosedResponse(res.body)) {
                            String activeId = prefs(context).getString(KEY_ATTENDANCE_ID, null);
                            if (batch.attendanceId.equals(activeId) && !hasSessionPings(context, batch.attendanceId)) {
                                prefs(context).edit().putBoolean(KEY_ACTIVE, false).commit();
                                shouldCancelPeriodic = true;
                                Log.i(TAG, "session " + batch.attendanceId + " closed on server; stopping duty worker");
                            }
                        }
                    } else if (code == 400 || code == 404) {
                        // Permanent rejection (deleted attendance row / invalid payload):
                        // drop this batch so it cannot poison the queue for 7 days.
                        removeIds(context, batch.attendanceId, batch.ids);
                        String activeId = prefs(context).getString(KEY_ATTENDANCE_ID, null);
                        if (batch.attendanceId.equals(activeId) && isSessionMissingBody(res.body)) {
                            prefs(context).edit().putBoolean(KEY_ACTIVE, false).putString(KEY_LAST_ERROR, "").commit();
                            shouldCancelPeriodic = true;
                            Log.i(TAG, "session " + batch.attendanceId + " no longer exists; stopping duty worker");
                        } else {
                            String message = "Ping rejected by server (HTTP " + code + ")";
                            prefs(context).edit().putString(KEY_LAST_ERROR, message).commit();
                            Log.w(TAG, message);
                        }
                    } else if (code == 401 || code == 403) {
                        String message = "Session token expired — open the app to refresh";
                        prefs(context).edit().putString(KEY_LAST_ERROR, message).commit();
                        Log.w(TAG, message);
                        attempted.add(batch.attendanceId);
                    } else {
                        String message = code < 0
                            ? "Offline — pings queued and will sync when back online"
                            : "Ping upload failed (HTTP " + code + ")";
                        prefs(context).edit().putString(KEY_LAST_ERROR, message).commit();
                        Log.w(TAG, message);
                        needsOnlineFlush = true;
                        // Do not let one stale session block newer sessions.
                        attempted.add(batch.attendanceId);
                    }
                }
            }
        } finally {
            synchronized (LOCK) {
                flushing = false;
                LOCK.notifyAll();
            }
        }
        if (shouldCancelPeriodic) {
            DutyPingScheduler.cancelPeriodic(context);
        }
        if (needsOnlineFlush && pendingCount(context) > 0) {
            DutyPingScheduler.flushWhenOnline(context);
        }
    }

    static boolean isSessionClosedResponse(String body) {
        if (body == null || body.isEmpty()) return false;
        try {
            return new JSONObject(body).optBoolean("sessionClosed", false);
        } catch (org.json.JSONException ignored) {
            return false;
        } catch (RuntimeException ignored) {
            // Host JVM unit tests use Android's unmocked org.json stubs.
            return body.replaceAll("\\s+", "").contains("\"sessionClosed\":true");
        }
    }

    private static boolean isSessionMissingBody(String body) {
        if (body == null || body.isEmpty()) return false;
        String lower = body.toLowerCase(Locale.US);
        return lower.contains("session not found") || lower.contains("no open duty session");
    }

    private static boolean hasSessionPings(Context context, String attendanceId) {
        JSONObject sessions = readSessions(context);
        JSONObject session = sessions.optJSONObject(attendanceId);
        JSONArray pings = session == null ? null : session.optJSONArray("pings");
        return pings != null && pings.length() > 0;
    }

    /** A ping token lives 48h; data older than 7 days can never be accepted. */
    private static void pruneExpired(Context context) {
        try {
            JSONObject sessions = readSessions(context);
            long cutoff = System.currentTimeMillis() - 7L * 24 * 60 * 60 * 1000;
            Iterator<String> keys = sessions.keys();
            java.util.List<String> names = new ArrayList<>();
            while (keys.hasNext()) names.add(keys.next());
            boolean changed = false;
            for (String key : names) {
                JSONObject session = sessions.optJSONObject(key);
                JSONArray pings = session == null ? null : session.optJSONArray("pings");
                if (pings == null) {
                    sessions.remove(key);
                    changed = true;
                    continue;
                }
                JSONArray remaining = new JSONArray();
                for (int i = 0; i < pings.length(); i++) {
                    JSONObject ping = pings.optJSONObject(i);
                    long epoch = ping == null ? 0L : ping.optLong("epoch", 0L);
                    if (epoch > 0 && epoch >= cutoff) remaining.put(ping);
                    else changed = true;
                }
                if (remaining.length() == 0) {
                    sessions.remove(key);
                    changed = true;
                } else if (remaining.length() != pings.length()) {
                    session.put("pings", remaining);
                }
            }
            if (changed) writeSessions(context, sessions);
        } catch (Exception e) {
            Log.w(TAG, "pruneExpired failed", e);
        }
    }

    // ── session queue ────────────────────────────────────────────────────────

    private static final class Batch {
        String attendanceId;
        String token;
        String apiBase;
        JSONArray pings;
        List<String> ids;
    }

    private static final class PostResult {
        final int statusCode;
        final String body;

        PostResult(int statusCode, String body) {
            this.statusCode = statusCode;
            this.body = body;
        }
    }

    private static Batch nextBatch(Context context, java.util.Set<String> skip) {
        try {
            JSONObject sessions = readSessions(context);
            Iterator<String> keys = sessions.keys();
            while (keys.hasNext()) {
                String attendanceId = keys.next();
                if (skip.contains(attendanceId)) continue;
                JSONObject session = sessions.optJSONObject(attendanceId);
                if (session == null) continue;
                String token = session.optString("token", null);
                String base = session.optString("apiBase", null);
                JSONArray pings = session.optJSONArray("pings");
                if (token == null || token.isEmpty() || base == null || base.isEmpty()) continue;
                if (pings == null || pings.length() == 0) continue;

                int count = Math.min(MAX_BATCH, pings.length());
                JSONArray outgoing = new JSONArray();
                List<String> ids = new ArrayList<>();
                for (int i = 0; i < count; i++) {
                    JSONObject ping = pings.optJSONObject(i);
                    if (ping == null) continue;
                    JSONObject item = new JSONObject();
                    item.put("latitude", ping.optDouble("latitude"));
                    item.put("longitude", ping.optDouble("longitude"));
                    if (ping.has("accuracy")) item.put("accuracy", ping.optDouble("accuracy"));
                    item.put("capturedAt", ping.optString("capturedAt"));
                    outgoing.put(item);
                    ids.add(ping.optString("id"));
                }
                if (outgoing.length() == 0) continue;
                Batch batch = new Batch();
                batch.attendanceId = attendanceId;
                batch.token = token;
                batch.apiBase = base;
                batch.pings = outgoing;
                batch.ids = ids;
                return batch;
            }
            return null;
        } catch (Exception e) {
            Log.w(TAG, "nextBatch failed", e);
            return null;
        }
    }

    private static void removeIds(Context context, String attendanceId, List<String> ids) {
        try {
            JSONObject sessions = readSessions(context);
            JSONObject session = sessions.optJSONObject(attendanceId);
            if (session == null) return;
            JSONArray pings = session.optJSONArray("pings");
            if (pings == null) return;
            JSONArray remaining = new JSONArray();
            for (int i = 0; i < pings.length(); i++) {
                JSONObject ping = pings.optJSONObject(i);
                if (ping == null) continue;
                if (!ids.contains(ping.optString("id"))) remaining.put(ping);
            }
            if (remaining.length() == 0) sessions.remove(attendanceId);
            else session.put("pings", remaining);
            writeSessions(context, sessions);
        } catch (Exception e) {
            Log.w(TAG, "removeIds failed", e);
        }
    }

    private static JSONObject readSessions(Context context) {
        try {
            String raw = prefs(context).getString(KEY_SESSIONS, "{}");
            if (raw == null || raw.isEmpty()) return new JSONObject();
            return new JSONObject(raw);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static void writeSessions(Context context, JSONObject sessions) {
        prefs(context).edit().putString(KEY_SESSIONS, sessions.toString()).commit();
    }

    private static int totalPings(JSONObject sessions) {
        int total = 0;
        Iterator<String> keys = sessions.keys();
        while (keys.hasNext()) {
            JSONObject session = sessions.optJSONObject(keys.next());
            JSONArray pings = session == null ? null : session.optJSONArray("pings");
            if (pings != null) total += pings.length();
        }
        return total;
    }

    private static void trim(JSONObject sessions) {
        while (totalPings(sessions) > MAX_PENDING) {
            String bestKey = null;
            int bestIndex = -1;
            long bestEpoch = Long.MAX_VALUE;
            Iterator<String> keys = sessions.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                JSONObject session = sessions.optJSONObject(key);
                JSONArray pings = session == null ? null : session.optJSONArray("pings");
                if (pings == null) continue;
                for (int i = 0; i < pings.length(); i++) {
                    JSONObject ping = pings.optJSONObject(i);
                    long epoch = ping == null ? Long.MAX_VALUE : ping.optLong("epoch", Long.MAX_VALUE);
                    if (epoch < bestEpoch) {
                        bestEpoch = epoch;
                        bestKey = key;
                        bestIndex = i;
                    }
                }
            }
            if (bestKey == null) return;
            JSONObject session = sessions.optJSONObject(bestKey);
            JSONArray pings = session == null ? null : session.optJSONArray("pings");
            if (pings == null) return;
            pings.remove(bestIndex);
            if (pings.length() == 0) sessions.remove(bestKey);
        }
    }

    // ── HTTP ─────────────────────────────────────────────────────────────────

    private static PostResult post(String apiBase, String token, JSONArray pings) {
        HttpURLConnection connection = null;
        try {
            JSONObject body = new JSONObject();
            body.put("pings", pings);
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);

            URL url = new URL(apiBase + "/api/pings");
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(20000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Authorization", "Bearer " + token);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(bytes);
            }
            int code = connection.getResponseCode();
            InputStream stream = code >= 400 ? connection.getErrorStream() : connection.getInputStream();
            StringBuilder sb = new StringBuilder();
            if (stream != null) {
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        if (sb.length() < MAX_RESPONSE_BODY) {
                            int remaining = MAX_RESPONSE_BODY - sb.length();
                            sb.append(line, 0, Math.min(line.length(), remaining));
                        }
                    }
                }
            }
            return new PostResult(code, sb.toString());
        } catch (Exception e) {
            Log.w(TAG, "ping upload failed", e);
            return new PostResult(-1, "");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static String iso(long epochMs) {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date(epochMs));
    }
}
