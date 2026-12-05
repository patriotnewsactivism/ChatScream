# Physical-device testing

Playwright's mobile emulation (Pixel 5 / iPhone 12 projects in
`playwright.config.ts`) catches layout and viewport bugs, but it does **not**
replace real Android hardware: Camera2, MediaCodec, thermal throttling,
OEM skins, and Play Store install behaviour only exist on a device.

## Status: NOT executed

No Android SDK and no Android hardware exist in this environment (CI or the
dev VM). Everything in this document is procedure + scripts + a result
format. The first real pass is still owed, on a human's machine with a
device attached. Do not claim a device pass happened until a
`result.json` (schemaVersion 1) exists for it.

## Device matrix

| Vendor | Model | API | Android | Role |
| --- | --- | --- | --- | --- |
| Google | Pixel 7 | 34 | 14 | Reference — closest to AOSP |
| Google | Pixel 8 | 35 | 15 | Latest platform |
| Samsung | Galaxy S23 | 34 | 14 | OEM skin (One UI) |
| Samsung | Galaxy A54 | 33 | 13 | Mid-range / slower SoC |
| OnePlus | 11 | 33 | 13 | OEM skin (OxygenOS) |

The matrix is also encoded in `scripts/device-test/validate-result.mjs`
(`DEVICE_MATRIX`) and asserted by `tests/device/device-matrix.test.ts`, so
a matrix change without a test update fails the suite. Add a row when a new
device class matters (e.g. a foldable, Android 16); remove one only with a
reason in the commit message.

Minimum bar for a release: the reference device (Pixel 7) plus one Samsung
pass green. A fail on any device blocks the release for that device class,
not necessarily for all of them — record per-device verdicts, don't average
them away.

## Automated pass (ADB)

Prereqs: Android platform-tools (`adb`) on PATH, one device attached
(USB debugging on, or an emulator), and a built APK:

```bash
cd android && ./gradlew assembleDebug   # produces app-debug.apk
bash scripts/device-test/adb-smoke.sh --apk android/app/build/outputs/apk/debug/app-debug.apk
```

The script installs, launches `com.chatscream.studio/.MainActivity`,
captures a screenshot + `dumpsys` + `logcat`, fails on any FATAL crash line
for the app, and writes `device-test-out/result.json` (schemaVersion 1).
`--serial <id>` targets one device when several are attached;
`--dry-run` validates args/env without a device.

## Manual checklist (human-driven, per device)

Run through in the app, in order, on each matrix device:

1. **install** — APK installs cleanly (or Play internal track installs).
2. **launch** — app opens, no crash on first frame, login screen renders.
3. **camera-preview** — front camera preview live, correct orientation in
   portrait and landscape, no black preview.
4. **mic-level** — mic meter moves with speech; no feedback loop on speaker.
5. **go-live** — start a test stream; program output shows camera + overlay.
6. **chat-overlay** — a chat message appears on the program feed.
7. **scream-alert** — a test scream alert fires visibly and audibly.
8. **background-foreground** — background the app 30s mid-stream, return;
   stream and preview recover without a restart.
9. **rotation** — rotate portrait/landscape mid-stream; layout follows,
   no crash, no frozen frame.
10. **battery-thermal** — 10 minutes live: note battery % drop and any
    thermal warning / frame-rate drop.

## Recording results

Every run produces one JSON record (schema:
`scripts/device-test/device-result.schema.json`, validator:
`scripts/device-test/validate-result.mjs`):

```bash
node scripts/device-test/record-result.mjs device-test-out/result.json
# prints "valid, verdict pass|fail" or lists the problems
```

Rules:

- `checks` must contain all ten checklist ids; a check that wasn't
  attempted is `not-run`, never omitted.
- A `fail` check MUST carry a `detail` explaining what happened.
- `appVersion` names the build under test (APK `versionName` or
  `1.1.0+<sha>`); `device.serial` is the adb serial.
- An example record lives at `tests/device/device-result-template.json`
  (labelled EXAMPLE ONLY — no real run backs it).
- Store completed records under `docs/device-testing/results/` (create the
  dir on the first real run) and link them from the release notes.
