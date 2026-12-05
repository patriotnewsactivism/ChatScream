# ChatScream — Google Play listing (Phase 2, Assembly Bible item 8)

Metadata for the native Android container. The PWA remains the primary
distribution path; this listing ships the same `dist/` bundle inside the
Capacitor container (`capacitor.config.ts`, `android/`) with the native
modules in `services/nativeBridge.ts` and the `chatscream-native` plugin.

## Identity

- App name: ChatScream
- Package (appId): `com.chatscream.studio`
  - Assigned by this item — no app id existed before it. It is recorded
    here and in `capacitor.config.ts`; do not change it after the first
    Play upload (Play ties the listing to the package name forever).
- Version: 1.0 (`versionCode 1`, `versionName "1.0"` in
  `android/app/build.gradle`). Bump both together per release.
- Category: Video Players & Editors (primary); Social (secondary).
- Content rating: complete the Play Console questionnaire before
  submitting — the app carries user-generated live chat and donations,
  so it is not a "Everyone" title by default.

## Store copy

- Title: ChatScream — Multi-Stream Studio
- Short description (80 chars max):
  `Stream to YouTube, Twitch, Facebook and TikTok from your phone.`
- Full description:
  `ChatScream is a mobile multi-streaming studio. Go live to YouTube,
  Twitch, Facebook and TikTok at once, direct your show from Director
  Mode, bring guests in over a link, and run donation overlays that
  shout out your supporters on screen. Built for creators who run the
  whole show from their phone.`
- Feature graphic / screenshots: capture on a real device from the
  Director Mode scene wall and the studio (program + preview). Do not
  ship emulator screenshots as the primary art.

## Privacy & data safety (Play Console declarations)

- Privacy policy URL: the in-app Privacy Policy page
  (`/privacy-policy`; see `pages/PrivacyPolicyPage.tsx`). The same URL
  serves the web listing.
- Data deletion: `public/data-deletion.html`.
- Permissions and why each is declared (see `AndroidManifest.xml`):
  - Camera / Record audio — the studio's capture sources.
  - Foreground service (mediaPlayback) — keeps a live broadcast
    running when the app backgrounds.
  - Foreground service (mediaProjection) — screen capture, only while
    the user has it active.
  - Post notifications — the persistent "broadcast is live"
    notification (Android 13+, requested at runtime).
  - Internet — the app is a streaming client.
- Accounts: sign-in is email/password + OAuth (Google); no account is
  required to browse the landing page.

## Release procedure (dev machine or CI with an Android SDK)

This workspace has no Android SDK, so no Gradle build was run here.
On a machine with Android Studio / SDK 37:

```bash
npm install
npm run build            # produces dist/ (the Capacitor webDir)
npx cap sync android     # copies dist/ + capacitor.config.json into android/
cd android
./gradlew bundleRelease  # Play App Bundle (.aab) for the Play Console
```

- Signing: create a release keystore once, keep it OUT of the repo
  (never commit `*.jks` / `*.keystore` — see `.gitignore`), and store
  the key + passwords in the team's secret store. Play App Signing is
  recommended so the upload key can be reset if lost.
- `versionCode` must increase on every upload, including rejected ones.

## Binary assets NOT in the repo push (regenerate on the dev machine)

The GitHub push connector used for this branch cannot push binary
files, so these generated binaries are excluded from the push and must
be regenerated after checkout:

- `android/gradle/wrapper/gradle-wrapper.jar` — run `gradle wrapper`
  (or use a system Gradle) to restore it. `gradlew` / `gradlew.bat`
  and `gradle-wrapper.properties` are text and ARE in the repo.
- Launcher + splash PNGs under `android/app/src/main/res/` (mipmap-*
  and drawable-*-*). They are currently the Capacitor defaults. To
  replace them with ChatScream branding, place a 1024x1024
  `assets/icon.png` and a 2732x2732 `assets/splash.png` at the repo
  root and run:
  `npx @capacitor/assets generate --iconBackgroundColor '#0a0a0f' --splashBackgroundColor '#0a0a0f'`
  (install `@capacitor/assets` on the dev machine first).

## What is NOT done in this item

- No Gradle build was run (no Android SDK in this workspace) — the
  Kotlin plugin, manifest, and Gradle files are written against the
  installed Capacitor 9 sources and compileSdk 37, but the first
  `bundleRelease` is still the proof they compile.
- No Play Console account, signing key, or store graphics exist yet.
- Live device checks (real Android phone + live broadcast: Director
  Mode touch, foreground-service survival while backgrounded, guest QR
  join, screen-capture permission flow) are still owed.
