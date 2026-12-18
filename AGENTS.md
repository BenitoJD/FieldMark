# Agent instructions — FieldMark / Grace Wood Industry HR

## Every release must be published on GitHub

GitHub Releases is the public, shareable home of the latest Android APK. Treat
a release as incomplete until its GitHub Release exists.

When you bump `version.json` or cut any new version:

1. Build, sign and verify the APK, then publish it to the update server
   (`scripts/publish-release.mjs` or `.github/workflows/release.yml`) as usual.
2. Create a **published** (not draft, not prerelease) GitHub Release in
   `BenitoJD/FieldMark`:
   - tag: `v<versionName>` (for example `v1.4.2`)
   - title: `v<versionName> — <short description>`
   - asset: the exact signed APK that is live on the update server,
     `gracewood-hr-<versionName>-<versionCode>.apk`
   - notes: the user-facing changes, version, versionCode, size and SHA-256
3. Verify `https://github.com/BenitoJD/FieldMark/releases/latest` resolves to
   the new tag and that the APK downloads without signing in.

The `Publish GitHub Release` step in `.github/workflows/release.yml` does this
automatically after the update-server upload succeeds. It skips when the
release already exists so a push without a version bump cannot re-release.

Share the GitHub Release page (or its APK asset), never a GitHub Actions
artifact: artifacts expire after 30 days and require a GitHub login.

- Latest release page: https://github.com/BenitoJD/FieldMark/releases/latest
- Asset URL: https://github.com/BenitoJD/FieldMark/releases/download/v<versionName>/gracewood-hr-<versionName>-<versionCode>.apk

The server manifest (`/api/app/release`) remains the in-app updater source;
the GitHub Release mirrors the same signed APK and SHA-256 for new users and
sharing. Keep both in sync. See `docs/UPDATES.md` for the full release runbook.
