# Duty location trail — reliable 15-minute GPS

> **Status:** implemented and verified on an Android 16 emulator, including
> backgrounding and process death. Physical-phone/OEM acceptance is still
> required; see §8.

## 1. Why the old implementation failed

Duty pings were a `setInterval` inside the React `MainLayout`:

```ts
setInterval(() => navigator.geolocation.getCurrentPosition(...), 15 * 60 * 1000)
```

That only works while the WebView is alive and visible. Android/mobile browsers
throttle or suspend timers when the app is backgrounded, and the interval dies
completely when the app is closed or the task is removed. A failed tick was
also silently skipped — there was no retry and no local queue. That is why the
trail showed one point and then nothing.

## 2. What now happens

```
check-in
  └─ JS asks the API for a session ping token
        └─ DutyPings plugin stores it and schedules WorkManager
              ├─ immediate one-time worker (first point)
              ├─ periodic worker every 15 minutes
              └─ on check-out: cancel periodic, run a final flush worker

DutyPingWorker (runs with the WebView gone)
  ├─ fresh GPS fix (GPS → network → recent last-known)
  ├─ append to a durable per-session queue (SharedPreferences)
  ├─ POST /api/pings (batch) with that session's token
  └─ keep anything that fails and retry on the next run
```

WorkManager is the Android-sanctioned mechanism for periodic work that survives
the app being closed, the task being removed and the process being killed. It
also reschedules after a reboot. The worker does not depend on the WebView, the
React app, or a foreground service notification.

### Check-in / check-out

- **Check-in:** the Attendance page requests `/api/pings/token` for the new
  open attendance row, starts the worker and asks for background location.
  MainLayout does the same idempotently if the app is reopened.
- **Check-out:** the periodic work is cancelled and a final one-time flush
  worker drains pending pings with the old session token. The server accepts
  that flush for points captured before check-out.
- **App reopened with an open session:** MainLayout starts/refreshes the worker
  and mints a fresh token. Old queued sessions keep their own tokens.
- **Offline:** fixes are queued locally; the worker retries with
  `Result.success` and the next 15-minute run. A current session token can be
  refreshed by the app when it comes back online.
- **Token expiry:** the ping token lives 48 hours. Pending fixes stay queued;
  the next app open updates the token and flushes. A 7-day prune removes data
  that can no longer be accepted.

### Server token

`POST /api/pings/token` (normal auth) finds the caller's open attendance row
and signs a JWT with:

```json
{ "sub": "<profile id>", "org": "<org id>", "attendance": "<row id>", "type": "ping" }
```

It is not an access token: it can only call `POST /api/pings`, and only for
that one attendance row. The route additionally verifies that each ping falls
inside the session window (with 60 s grace). A closed session can be flushed
only for points captured before check-out.

### Batch upload

`POST /api/pings` accepts one or up to 200 points:

```json
{
  "pings": [
    { "latitude": 23.81, "longitude": 90.41, "accuracy": 5,
      "capturedAt": "2026-12-09T14:22:47.000Z" }
  ]
}
```

The worker batches its local queue; the web fallback sends the same shape with
the normal access token.

## 3. Permissions

Android 10+ requires **background location** for a WorkManager worker to read
location while the app is not in use. The app:

1. requests foreground location during the existing attendance pre-flight;
2. asks for `ACCESS_BACKGROUND_LOCATION` after check-in;
3. shows a persistent notice on the dashboard if the OS is only allowing
   “While using the app”, with **Allow all the time** and **Open settings**
   actions;
4. warns if no ping has arrived for over 30 minutes.

The user must choose **Allow all the time** (Android 11+ may require the app
settings page for this). Without it, Android pauses background fixes; the trail
is incomplete. The permission is the one thing the app cannot grant for the
user.

No notification permission/foreground service is required because this uses
WorkManager, not a foreground service.

## 4. Guarantees and limits

| Scenario | Behaviour |
|---|---|
| App open, on duty | Immediate point + every 15 min |
| App backgrounded / screen off | WorkManager continues; exact moment may be deferred by Doze |
| App closed (task swiped away) | WorkManager is independent of the Activity/task; background and process-death were tested here. Run the physical checklist for the gesture itself |
| Process killed | WorkManager restarts the app for the job; verified after a SIGKILL (next point arrived in a new process) |
| Device reboot | WorkManager reschedules; the token/config are persisted |
| Offline | Points queue locally per session and flush when connectivity returns |
| Check-out | Periodic work stops; final flush keeps in-session points |
| Force-stop | **Android cancels all jobs until the user opens the app again.** No app can bypass this OS rule |
| Deep Doze / aggressive OEM battery saver | The 15-minute cadence can be delayed; a foreground service with a persistent notification is the alternative if strict cadence is more important than battery |
| Browser / PWA | The web fallback logs only while the app is open; browsers cannot geolocate a closed tab. Use the Android app for the “app closed” guarantee |

The server stores the actual `captured_at` time, not the upload time, so a
delayed delivery still appears at the correct place in the trail.

## 5. Data and API

`location_pings` already existed. The new contract adds:

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/pings/token` | Mint a 48 h, attendance-scoped ping token |
| POST | `/api/pings` | Single or batch pings; accepts access token or ping token |
| GET | `/api/pings?date=...&employeeId=...` | Existing trail read, unchanged auth |

The native queue is stored in the app's private SharedPreferences as:

```json
{
  "<attendanceId>": {
    "token": "<ping token>",
    "apiBase": "https://hr.example.com",
    "pings": [
      { "id": "...", "latitude": 23.81, "longitude": 90.41,
        "accuracy": 5, "epoch": 1796818967429,
        "capturedAt": "2026-12-09T14:22:47.429Z" }
    ]
  }
}
```

At most 5,000 points are kept (several weeks at 15 min). Pending sessions older
than 7 days are pruned because their token cannot be valid.

## 6. Web behaviour

The browser/PWA fallback remains:

- immediate ping on start, then every 15 minutes while the tab is alive;
- `online` and `visibilitychange` flush a localStorage retry queue
  (`gw_pending_pings`, max 500);
- normal access token, batch endpoint.

It cannot log while the tab/browser is closed. That is a browser platform
limitation, not an app bug.

## 7. Files

| File | Responsibility |
|---|---|
| `server/src/auth.ts` | `signPingToken` / `verifyPingToken` |
| `server/src/routes/pings.routes.ts` | Token endpoint, batch ingest, session-window validation, closed-session flush |
| `android/.../pings/DutyPingsPlugin.java` | Capacitor bridge, permissions, start/stop/update/status |
| `android/.../pings/DutyPingScheduler.java` | WorkManager periodic + one-time jobs |
| `android/.../pings/DutyPingWorker.java` | Fresh fix, queue, upload |
| `android/.../pings/DutyPingStore.java` | Per-session durable queue, batching, HTTP, retry |
| `src/services/locationPings/` | Native bridge, token/start/stop service, permission helpers |
| `src/hooks/attendance/useLocationPings.ts` | Native delegation + browser fallback |
| `src/components/attendance/DutyTrackingNotice.tsx` | “Allow all the time” / stale-trail notice |
| `src/pages/Attendance.tsx`, `MainLayout.tsx` | Start on check-in, stop on check-out, restart on app open |

## 8. Verification and device acceptance

Verified on Android 16 (API 36) emulator:

- WorkManager produced a ping at **23.8103, 90.4125** immediately after check-in.
- After pressing Home (app backgrounded), a point at **23.9, 90.5** arrived.
- A delayed worker (diagnostic, 20 s) produced **24.1, 90.7** while the app was
  in the background/recents.
- After **SIGKILLing the app process**, WorkManager started a new process and
  delivered **24.3, 90.9**.
- Server API suite: **24/24**, including ping-token issuance, batch ingest,
  trail read, invalid-token rejection and closed-session flush.
- Web E2E stayed **7/7**; unit tests **127/127**; Android and server builds pass.

See [`reports/location-tracking/TEST-REPORT.md`](../reports/location-tracking/TEST-REPORT.md)
for the raw evidence.

### Physical-device checklist

1. Install the production APK (build with the real API URL) and open it.
2. Check in. When prompted, choose **Allow all the time** for location.
3. Put the phone in airplane mode for 20 minutes, then restore connectivity.
4. Confirm the pending points flush and the trail shows them.
5. Background the app, wait 20–30 minutes, then confirm a new point in
   **My Attendance** / **Attendance Audit**.
6. If a point does not arrive, open the dashboard: the duty GPS notice reports
   the permission/error. Send that to IT along with `adb logcat -s DutyPingWorker`.

## 9. Troubleshooting

| Symptom | Check |
|---|---|
| One point then nothing | “Allow all the time” granted? Battery optimization for the app? |
| No points at all | Is there an open attendance session? Is the user signed in? |
| Notice says **not running** | Tap Retry while online; check WorkManager/logcat |
| Notice says **no ping in 30 min** | Background permission, battery saver, GPS signal, force-stop |
| Points appear late | Doze/OEM deferral; the captured time is preserved |
| Trail empty after check-out | Final flush worker may still be queued; reconnect and open the app |
| Browser/PWA closed | Not possible; use the Android app |

## 10. Deployment notes

- Server: restart normally. No schema migration is required for this feature;
  `location_pings` already exists.
- Android: the WorkManager dependency is declared in `android/app/build.gradle`;
  rebuild and distribute. The manifest adds `ACCESS_BACKGROUND_LOCATION`.
- Users will be asked for background location once; explain that it is required
  for the duty trail. Denying it still allows foreground pings but not the
  closed-app guarantee.
- No new environment variables.
