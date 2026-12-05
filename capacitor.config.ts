import type { CapacitorConfig } from '@capacitor/cli';

/**
 * ChatScream native Android container (Phase 2, Assembly Bible item 8).
 *
 * The PWA stays the primary distribution path — this config only adds
 * the native shell so the same `dist/` bundle can also ship on Google
 * Play with real native capabilities (CameraX/Camera2 capture,
 * MediaCodec hardware encoding, MediaProjection screen capture, and a
 * foreground service that keeps a live broadcast alive). Simply
 * wrapping the website would not be sufficient; the native modules in
 * `services/nativeBridge.ts` and the `chatscream-native` plugin are
 * what make the container a native app.
 *
 * appId `com.chatscream.studio` is the package name used for the Play
 * listing (docs/play-store-listing.md). It was not assigned before this
 * item, so it is recorded here and in the listing doc rather than
 * invented elsewhere.
 */
const config: CapacitorConfig = {
  appId: 'com.chatscream.studio',
  appName: 'ChatScream',
  webDir: 'dist',
  backgroundColor: '#0a0a0f',
  server: {
    androidScheme: 'https',
  },
};

export default config;
