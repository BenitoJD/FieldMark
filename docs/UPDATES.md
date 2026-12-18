# Automatic updates

The app updates itself in two different ways, because it is delivered in two
different ways:

| How it was installed | What updates | How it is applied |
|---|---|---|
| Browser / "Add to Home Screen" (PWA) | the React bundle served by the API | the service worker downloads the new build and the page reloads itself |
| Android APK (sideloaded) | the whole APK | the app downloads the APK, verifies it, and opens the system installer |

Both channels read the same version source (`version.json`) and the same
server manifest (`GET /api/app/release`), so a build and its update can never
disagree.

---

## 1. How the pieces fit

```
                 push to main
                      │
          ┌───────────┴────────────┐
          ▼                        ▼
   Docker image (web)        Android APK (optional CI job)
          │                        │
   deploy to VPS            publish-release.mjs
          │                        │  verifies signature + version
          ▼                        ▼
   /api/app/release  ◄──── /opt/fieldmark/releases/android.json
   /downloads/android/*  ◄─ /opt/fieldmark/releases/*.apk
          │
   ┌──────┴────────┐
   ▼               ▼
 PWA clients    Android clients
 (service       (in-app updater)
  worker)
```

**Server manifest** — `GET /api/app/release` is public (a device must be able to
find an update even when login is broken) and is never cached:

```json
{
  "schema": 1,
  "web": { "version": "1.1.0", "buildId": "a1b2c3d", "builtAt": "2026-12-10T01:00:00Z" },
  "android": {
    "versionCode": 2,
    "versionName": "1.1.0",
    "url": "/downloads/android/gracewood-hr-1.1.0-2.apk",
    "sha256": "d3d7…a471",
    "size": 15682850,
    "notes": "Fixes check-in",
    "mandatory": false,
    "minSupportedVersionCode": 1,
    "publishedAt": "2026-12-10T01:05:00Z"
  }
}
```

The `android` block only exists after an APK has been published. A web-only
deployment returns `"android": null` and nothing breaks.

### Web / PWA flow

1. Every build ships a new service worker with a new precache manifest.
2. `useServiceWorker()` checks for a new worker every 60 s and whenever the
   app regains focus or connectivity.
3. When a new worker is waiting, the app reloads **automatically** — but only
   when it is safe:
   - the tab is hidden, **or**
   - the user is on the login screen, **or**
   - the app has been idle for 2 minutes with no text field focused,
   - and no screen is holding an update blocker (camera capture, camera
     switching, the capture review screen).
4. Otherwise the bottom banner offers **Update now**. The Settings page shows
   the installed version, the published version and a **Check now** button.

This means a user who closes the app, switches away, or leaves it on the login
screen gets the new build without doing anything. Someone halfway through a
check-in never gets interrupted.

### Android flow

1. `AppUpdater` (local plugin: `android/.../updates/AppUpdaterPlugin.java`)
   checks the manifest shortly after launch, when the app returns to the
   foreground (at most every 30 min), every 6 h, and when connectivity returns.
2. If `versionCode` is newer:
   - On Wi-Fi (or an unknown connection) the APK is downloaded in the
     background when it is ≤ 80 MB.
   - On cellular it waits for the **Download** button (no surprise data use) —
     unless the release sets `"autoDownloadOnCellular": true` in `android.json`,
     in which case the background download also runs on mobile data. Publish
     with `--cellular-download` to set it. The ≤ 80 MB ceiling still applies.
3. The APK streams into app-private storage while its SHA-256 is computed.
   The download is rejected if the size or checksum differs from the manifest.
4. **Install** hands the verified file to `PackageInstaller`. Android shows
   its own confirmation screen — this one tap cannot be removed for a normal
   app (silent installs require device-owner/MDM provisioning). After the tap
   the APK is replaced and the app restarts on the new version.
5. The first time, Android may ask to allow **Install unknown apps** for this
   app; the UI links straight to that setting.
6. If the installer is cancelled or rejected, the plugin reports the result
   back to JS immediately, and the banner returns to **Update ready to install**
   (with the reason) so the user can retry. The installer is a translucent
   window over the app, so the WebView never sees a visibility change for it —
   without that native event the banner used to disappear for hours.

Everything outside that confirmation tap is automatic.

Because the update arrives as a new APK, only a build with a higher
`versionCode` is offered. A web-only deploy (same `version.json`) does not
produce a new APK and installed devices stay on their current build.

### The Android shell must not use a service worker

The APK already contains the React bundle, so a PWA service worker in the
native shell is actively harmful: it caches `index.html` and the hashed assets
under `https://localhost`, survives an APK install, and keeps serving the
**previous** build. The freshly installed APK then runs the old UI — "it
installed but did not update" — and because the safe-reload guard deliberately
refuses to reload while a signed-in user is working, the old bundle can stick
indefinitely.

The shell therefore never registers a service worker: `UpdateProvider` uses an
inert web channel on native, and `nativeShell.ts` runs before React mounts,
unregisters any worker left by an older build, deletes Cache Storage and
reloads once. A worker shipped inside the APK self-activates when served from
`localhost`, so that one-time migration also works while the old bundle is
still running. Browsers keep the normal prompt-based service-worker flow.

---

## 2. Versioning

`version.json` at the repository root is the single source of truth:

```json
{
  "version": "1.1.0",
  "android": { "versionCode": 2, "versionName": "1.1.0" }
}
```

It is read by Vite (baked into the bundle), by Gradle (stamped into the APK)
and by the publisher. `versionCode` **must increase on every Android release**
— Android refuses to install an update with an equal or lower code.

```bash
node scripts/bump-version.mjs patch    # 1.1.0 -> 1.1.1, versionCode + 1
node scripts/bump-version.mjs minor
node scripts/bump-version.mjs major
node scripts/bump-version.mjs --set 2.0.0 --code 42
```

---

## 3. Releasing

### Web / API

```bash
git push origin main
```

The release workflow runs the tests, builds and pushes the image, deploys it,
and health-checks it. Every connected browser/PWA updates itself on its next
check. Nothing else to do.

### Android

```bash
node scripts/bump-version.mjs minor

# Build the bundle the native app will embed. VITE_API_URL is the public API
# origin; an empty value would make the installed app call https://localhost.
VITE_API_URL=https://hr.example.com npm run build
npx cap sync android

cd android
./gradlew :app:assembleRelease
cd ..

node scripts/publish-release.mjs \
  --apk android/app/build/outputs/apk/release/app-release.apk \
  --host root@hr.example.com \
  --notes "Faster check-in, fixes overtime rounding"
```

`publish-release.mjs`:

- verifies the APK signature against `android/signing-cert.sha256` (refuses a
  different key),
- verifies the APK's `versionCode`/`versionName` match `version.json`,
- copies the APK to `releases/publish/gracewood-hr-<version>-<code>.apk`,
- writes `android.json`,
- uploads the APK **first**, then the manifest, so no device can see a manifest
  pointing at a file that is not there yet.

Flags: `--mandatory` (cannot be dismissed), `--min-version-code N` (any
installed build below N must update), `--dry-run` (prepare without uploading),
`--remote-dir` (default `/opt/fieldmark/releases`), `--force` (replace an
already-published versionCode).

Before uploading, the script reads the live `android.json` and refuses to
overwrite a version that is already published — re-publishing the same
versionCode would swap the APK bytes under devices that are already running
it. Bump `version.json` instead.

The APK is uploaded as a normal file; the app container reads
`/opt/fieldmark/releases` through the read-only bind mount in
`deploy/docker-compose.prod.yml`.

### GitHub Releases (required for every version)

Every new version must also have a published GitHub Release in
`BenitoJD/FieldMark`, tagged `v<versionName>`, with the same signed APK
attached as `gracewood-hr-<versionName>-<versionCode>.apk`. This is the public,
no-login link to share with new users:
<https://github.com/BenitoJD/FieldMark/releases/latest>.

The `Publish GitHub Release` step in `.github/workflows/release.yml` creates
the release automatically after the update-server upload succeeds, with
generated notes and the APK SHA-256. It is idempotent: if the release for that
version already exists it skips, so a push without a version bump cannot
re-release.

For a manual publish, after `publish-release.mjs`:

```bash
gh release create "v<versionName>" \
  "releases/publish/gracewood-hr-<versionName>-<versionCode>.apk" \
  --repo BenitoJD/FieldMark \
  --target "$(git rev-parse HEAD)" \
  --generate-notes \
  --title "v<versionName> — <short description>" \
  --notes "Signed Android APK ... SHA-256: <sha256>" \
  --latest
```

Never share the GitHub Actions `android-apk` artifact instead: artifacts need
a GitHub login and expire after 30 days. The in-app updater still reads
`/api/app/release`; the GitHub Release mirrors the identical APK and checksum.

### CI publishing

The `android` job builds and signs the APK, and `publish-android` uploads it
after the web deploy. It is skipped (and the pipeline stays green) until these
exist:

| Name | Kind | Value |
|---|---|---|
| `ANDROID_KEYSTORE_BASE64` | secret | `base64 -w0 release.keystore` |
| `ANDROID_KEYSTORE_PASSWORD` | secret | keystore password |
| `ANDROID_KEY_ALIAS` | secret | key alias |
| `ANDROID_KEY_PASSWORD` | secret | key password |
| `APP_URL` | repository **variable** | `https://hr.example.com` |
| `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` | secrets | already used by the deploy job |

The build number is taken from `version.json`; bump it before pushing, or the
APK is built with the version already installed.

The upload step runs with `--require-signature-check`: if `apksigner` is not
available the publish fails instead of silently skipping the certificate pin.
It also runs with `--skip-if-published`, so a normal code push whose
`version.json` was not bumped leaves the live APK untouched and the job stays
green. Bump the version when you actually want to ship a new APK.

After a successful upload, the same `publish-android` job's `Publish GitHub
Release` step attaches the signed APK to the public GitHub Release (see
above). It has `contents: write` for that step and skips if that release
already exists. A release is not finished until this step succeeds and
`https://github.com/BenitoJD/FieldMark/releases/latest` points at it.

---

## 4. The signing key (read this twice)

Android will only install an update whose signing certificate **exactly
matches** the installed app. If a build is signed with a different key, every
phone fails with "App not installed" — and the only fix is to uninstall and
reinstall, losing local data.

- `android/signing-cert.sha256` pins the certificate
  (`b5871391…9bfed`, the key that signed v1.0). Commit it; the publisher
  refuses any APK signed with another key.
- **Back up the keystore and its passwords** (password manager / offline
  vault). Never commit the keystore: `android/keystore.properties`,
  `android/*.keystore` and `android/*.jks` are git-ignored.
- Local builds read `android/keystore.properties`:

  ```properties
  # relative paths resolve against android/app/
  storeFile=release.keystore
  storePassword=…
  keyAlias=gracewood
  keyPassword=…
  ```

  or the `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`,
  `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` environment variables.

### ⚠ One-time rollout for already-installed APKs

The updater ships **in** the APK. Phones running v1.0 (or any build built
before this feature) have no updater and cannot self-update: the next release
(`1.1.0`, versionCode 2) must be installed **once** manually on every device
(over the old APK, same signing key, no data loss). From that build onward,
updates are automatic.

---

## 5. Mandatory updates

- `--mandatory` hides the dismiss button and keeps the banner on screen.
- `--min-version-code N`: any installed build below `N` is treated as
  mandatory. Use this to retire a broken release.
- A mandatory update is still only applied when the device can reach the
  server; the app keeps working offline on the installed build.

---

## 6. Rollback

**Web** — redeploy the previous image:

```bash
ssh root@hr.example.com
cd /opt/fieldmark
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=ghcr.io/benitojd/fieldmark:<previous-sha>/' .env
docker compose -f docker-compose.prod.yml up -d app
```

Clients roll back on their next service-worker check. Note that a service
worker never "downgrades" by itself if the cache still holds the newer build;
the **Reset App Cache** button on the login screen forces a clean fetch.

**Android** — Android refuses a lower `versionCode`. To undo a bad release,
rebuild the previous code with a **higher** `versionCode` and publish it, or
ask users to uninstall and reinstall the old APK (local data loss). Test APKs
before publishing: `--dry-run` validates everything but uploads nothing.

---

## 7. Configuration

| Variable | Default | Meaning |
|---|---|---|
| `RELEASES_DIR` | `$DATA_DIR/releases` | Where `android.json` + APKs live |
| `APP_VERSION` | from `version.json` | Version reported by `/api/health` and the manifest |
| `GIT_SHA` | unset | Deployed commit (diagnostics / build id) |
| `BUILD_TIME` | unset | Image build time |

In production, `deploy/docker-compose.prod.yml` mounts
`/opt/fieldmark/releases` read-only at `/app/data/releases`. The deploy job
creates the directory on first run.

---

## 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Android: "App not installed" / "Update could not be installed — signed with a different key" | The installed build was signed with another key (a debug build or an old keystore). The updater now detects this **before** opening the system installer. Uninstall the app once, then install the published APK — server data is unaffected. |
| Android: "Install blocked" | Allow "Install unknown apps" for the app (the UI has an **Allow installs** button). |
| Android: update banner vanished after tapping Install | Fixed: the installer result is reported back to the app, so cancelling returns the **Install** button immediately (see step 6). |
| Android: installed a new APK but the app still shows the old version/UI | The old build's PWA service worker was serving its cached bundle. From 1.2.2 the shell purges it once and never registers it again, so every later APK shows the new UI immediately. |
| Android: never auto-downloads on Wi-Fi | Check `navigator.connection.type` — only a real `cellular` transport (or a release with `autoDownloadOnCellular`) blocks the background download. A quality estimate such as `effectiveType: "4g"` no longer counts as cellular. |
| Android: stuck on "Downloading 0%" | The device cannot reach the API origin over the embedded URL. Check `curl https://<APP_URL>/api/app/release` and that the APK was built with `VITE_API_URL=<APP_URL>`. |
| Android: "Checksum mismatch" | The APK on the server differs from the manifest (partial upload, disk issue). Re-publish. |
| Android: card says updates are unavailable | The installed APK predates the updater plugin. Reinstall once (§4). |
| Android: no update offered, but a new APK exists | The published `versionCode` is not greater than the installed one. |
| Web: banner never appears | SW registration failed or the tab is controlled by an old worker: login screen → **Reset App Cache**. |
| Web: reload did not happen | An update blocker was active (camera), or a field was focused. Use **Update now**, or leave the tab hidden for a moment. |
| `/api/app/release` returns `"android": null` | No APK has been published, or `android.json` failed validation — check the container logs (`[releases] ignoring invalid android.json`). |
| CI: "Publish APK" skipped | Missing `ANDROID_*` secrets or the `APP_URL` variable. |

---

## 9. Security model

- `/api/app/release` and `/downloads/android/*` are public by design (like a
  store listing). They expose only the build number, notes and the APK.
- The APK URL is resolved over HTTPS from the manifest and the file is checked
  against the manifest's SHA-256 while streaming. The real guarantee is
  Android's own rule: an update must be signed with the installed app's
  certificate.
- The native plugin only accepts `https` URLs (plain `http` only for
  debuggable builds), refuses paths outside its private updates directory, and
  scopes the installer session to this package.
- The server re-validates the published manifest (filename pattern, checksum
  format, size cap, no path traversal) before serving it, and rate-limits APK
  downloads.
- No silent installation: every Android update ends at the system confirmation
  screen.

---

## 10. Verifying an update locally

```bash
# Manifest + APK, end to end
curl -s https://hr.example.com/api/app/release | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s)))"
curl -sI https://hr.example.com/downloads/android/<file>.apk

# Unit tests for the update logic
npx vitest run src/test/appUpdates.test.ts src/test/updateNative.test.ts src/test/releaseManifestServer.test.ts

# Android compile
cd android && ./gradlew :app:assembleDebug
```
