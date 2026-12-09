# Android launcher icon

## Design

The app icon is a custom, in-repo design built from the existing Grace Wood
brand mark (not a generic Android/Capacitor placeholder):

- deep navy field with a subtle turned-wood/growth-ring texture;
- warm cream medallion with a gold rim;
- the existing wood-textured **GW** brand mark;
- a small gold **verified check** badge for attendance.

It is designed to stay legible at 48 px and to sit inside the adaptive-icon
safe zone.

![Launcher icon preview](launcher-preview.png)

## Assets

| Asset | Purpose |
|---|---|
| `mipmap-anydpi-v26/ic_launcher.xml` | Adaptive icon (squircle/launcher mask) |
| `mipmap-anydpi-v26/ic_launcher_round.xml` | Adaptive round icon |
| `mipmap-*/ic_launcher_foreground.png` | 108–432 px adaptive foreground layer |
| `mipmap-*/ic_launcher_background.png` | 108–432 px adaptive background layer |
| `mipmap-*/ic_launcher.png` | Legacy 36–192 px launcher icon |
| `mipmap-*/ic_launcher_round.png` | Legacy round icon |
| `values/ic_launcher_background.xml` | Matching `#0D1725` fallback colour |

The adaptive XML intentionally has **no inset**: the foreground medallion is
already inside the 66 dp safe zone, and the background is full-bleed. The
old 16.7% inset shrank the medallion unnecessarily.

## Verification

- Generated deterministically by [`scripts/generate-android-icons.py`](../../scripts/generate-android-icons.py)
  (Pillow; no external image API/key required).
- APK installed on the Android 16 / API 36 emulator.
- Adaptive icon rendered correctly in **Settings → App info**:

  ![Icon in Android app info](emulator-app-info.png)

- Android route smoke after the icon build: all 13 routes rendered; **0
  exceptions, 0 console errors, 0 HTTP 4xx/5xx**.
- Legacy/round/foreground/background PNGs regenerated at every density.

## Regenerate

```bash
python3 scripts/generate-android-icons.py
cd android
JAVA_HOME=/path/to/jdk-21 ./gradlew :app:assembleDebug
```

If the brand mark changes, replace `public/img/icon-512.png` and rerun; the
script crops to its alpha bounds and composes all densities.
