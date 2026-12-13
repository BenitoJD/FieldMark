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


## 7. Place names (reverse geocoding)

A ping stores coordinates; the trail shows a place name. That name is resolved
server-side by `server/src/geocoding/` and is deliberately conservative: a wrong
landmark ("the temple in the next village") is worse than a plain village name.

### Providers

| Order | Provider | Why |
|---|---|---|
| 1 | **ArcGIS World Geocoding** (free, keyless) | Deepest Indian POI/street coverage, and returns the matched feature's own coordinates |
| 1 | **Photon** (Komoot/OSM) | Independent POI + street source, cross-checks ArcGIS |
| 2 | **Nominatim** (OSM) | Reliable administrative fallback, 1 req/s policy |
| 2 | **BigDataCloud** | Free keyless locality fallback |

Wave 1 is issued in parallel. Wave 2 is only called when wave 1 did not reach a
POI/street answer, so a typical fix costs two requests. Every provider call runs
behind a per-provider rate limit and circuit breaker (`geocoding/limits.ts`):
after repeated failures the provider is skipped for its cooldown instead of
slowing every resolution down.

### Why the label can be trusted

1. **Geometric validation** — the provider returns where its matched feature
   actually is; a POI more than **250 m** from the pin is discarded. A nearby
   POI (≤80 m) earns a large bonus, 80–250 m a small one.
2. **Specificity wins** — the label is composed from structured parts
   (landmark → building → road → locality → suburb → city → district → state →
   PIN → country) and scored by how much of that chain is known. Provider
   trust is only a tiebreaker, and a near-tie prefers the more complete chain.
3. **Office geofence** — a point inside a configured `officeLocations` radius is
   prefixed with the site name (`JACOB DESIGN STUDIO · …`).

### Caching: accuracy-sized cells, not a fixed grid

Cells are sized from the device's reported GPS accuracy (20/40/80/150/300/400 m,
always the smallest bucket at or above the fix accuracy):

- a ±100 m fix maps to one 150 m cell, so a stationary phone reuses **one name**
  instead of flapping between a temple and a bakery as the fix jitters;
- a ±8 m fix maps to a 20 m cell, so two shops across the road stay distinct.

Lookups are **proximity based** (`geocode_cache` is read by nearest row within
the cell radius), so a fix that drifts across a grid boundary still reads the
same place. Results are cached in memory (LRU, 5 000) and in the durable
`geocode_cache` table (14 days for POI answers, 3 days for area answers, 12 h
for weak answers, 30 min for "nothing found").

### Provenance and healing

`location_pings` stores `address_provider`, `address_score` and
`address_resolved_at`. A label scoring **below 8** (or any row from before
provenance existed) is upgraded once by the `geocode-backfill` cron job (every
10 minutes, 20 rows per tick) and by the trail read itself (two inline lookups,
rest in the background). This is what upgrades the old OSM-only labels such as
"Navalkadu, Thovalai, Kanniyakumari, Tamil Nadu, 629002, India" to
"Sri Sudalai Madaswamy Temple, Hindu College South Street, …" where a real
landmark exists.

The trail UI shows the label source under each point and a provider attribution
footer — required by the OSM and Esri terms.

### Troubleshooting

```bash
# provider circuits, cache size, unresolved/coarse counts (ADMIN token)
curl -fsS https://DOMAIN/api/ops/geocode-health -H "Authorization: Bearer <token>"
```

| Symptom | Meaning |
|---|---|
| Coordinates instead of a place | No provider answered, or the answer was rejected as too far. The backfill retries every 10 minutes |
| `provider.open = true` | That provider failed repeatedly (429/5xx) and is cooling down; the others still resolve |
| `unresolved` stays high | Check outbound HTTPS from the app container (`app.log` logs provider errors) |
| A name looks like a neighbouring village | That is the nearest administrative answer; send the coordinates and correct name so the office geofence or a landmark check can be added |

## 8. Files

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
| `server/src/geocoding/providers.ts` | ArcGIS / Photon / Nominatim / BigDataCloud adapters |
| `server/src/geocoding/service.ts` | Resolution order, accuracy cells, ping backfill |
| `server/src/geocoding/cache.ts` | Memory LRU + `geocode_cache` table |
| `server/src/geocoding/limits.ts` | Per-provider rate limits and circuit breakers |

## 9. Verification and device acceptance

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

## 10. Troubleshooting

| Symptom | Check |
|---|---|
| One point then nothing | “Allow all the time” granted? Battery optimization for the app? |
| No points at all | Is there an open attendance session? Is the user signed in? |
| Notice says **not running** | Tap Retry while online; check WorkManager/logcat |
| Notice says **no ping in 30 min** | Background permission, battery saver, GPS signal, force-stop |
| Points appear late | Doze/OEM deferral; the captured time is preserved |
| Trail empty after check-out | Final flush worker may still be queued; reconnect and open the app |
| Browser/PWA closed | Not possible; use the Android app |

## 11. Deployment notes

- Server: restart normally. No schema migration is required for this feature;
  `location_pings` already exists.
- Android: the WorkManager dependency is declared in `android/app/build.gradle`;
  rebuild and distribute. The manifest adds `ACCESS_BACKGROUND_LOCATION`.
- Users will be asked for background location once; explain that it is required
  for the duty trail. Denying it still allows foreground pings but not the
  closed-app guarantee.
- No new environment variables.