/**
 * nativeBridge — thin wrapper over the local `chatscream-native`
 * Capacitor plugin (Phase 2, Assembly Bible item 8), with graceful
 * no-ops everywhere else. Same conventions as `directorNative.ts`:
 *
 * - On the web (or any non-native build) every call resolves its
 *   "absent" value and touches nothing. The studio must work as a
 *   plain web surface first; the native bits are Android extras, not
 *   requirements.
 * - The plugin package is imported lazily so a web bundle never pays
 *   for (or fails on) native code, and every call is wrapped so a
 *   missing or rejected plugin can never crash the studio.
 * - `initNativeBridge()` runs once at app startup (see `index.tsx`).
 *   It warms the capability cache so Director Mode and the studio can
 *   read encoder / thermal / camera support without another bridge hop.
 * - `setNativeBroadcastLive()` is wired to the studio's streaming
 *   transitions in `App.tsx`: going live starts the foreground service
 *   so Android cannot kill the broadcast when the app backgrounds;
 *   ending the stream stops it.
 */
import { Capacitor } from '@capacitor/core';
import type { NativeCapabilities, ThermalStatus } from '../plugins/chatscream-native/definitions';

export type { NativeCapabilities, NativeCameraInfo, ThermalStatus } from '../plugins/chatscream-native/definitions';

export const isNativeApp = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

let capabilitiesCache: NativeCapabilities | null = null;

/** Warm the bridge and cache the capability probe. Resolves false on web. */
export const initNativeBridge = async (): Promise<boolean> => {
  if (!isNativeApp()) return false;
  try {
    const caps = await getNativeCapabilities();
    return caps !== null;
  } catch {
    return false;
  }
};

/**
 * One-shot capability probe (encoders, thermal, USB cameras, Camera2
 * list). Cached after the first call. Resolves null on web or when the
 * plugin is unavailable.
 */
export const getNativeCapabilities = async (): Promise<NativeCapabilities | null> => {
  if (!isNativeApp()) return null;
  if (capabilitiesCache) return capabilitiesCache;
  try {
    const { default: ChatscreamNative } = await import('../plugins/chatscream-native');
    const caps = await ChatscreamNative.getCapabilities();
    capabilitiesCache = caps;
    return caps;
  } catch {
    return null;
  }
};

/** Current thermal state. Resolves 'unknown' on web. */
export const getNativeThermalStatus = async (): Promise<ThermalStatus> => {
  if (!isNativeApp()) return 'unknown';
  try {
    const { default: ChatscreamNative } = await import('../plugins/chatscream-native');
    const { status } = await ChatscreamNative.getThermalStatus();
    return status;
  } catch {
    return 'unknown';
  }
};

/** Hardware video encoders (AVC/HEVC). Resolves [] on web. */
export const getNativeHardwareEncoders = async (): Promise<string[]> => {
  if (!isNativeApp()) return [];
  try {
    const { default: ChatscreamNative } = await import('../plugins/chatscream-native');
    const { encoders } = await ChatscreamNative.getHardwareEncoders();
    return encoders;
  } catch {
    return [];
  }
};

/** USB video-class cameras. Resolves [] on web. */
export const listNativeUsbCameras = async (): Promise<string[]> => {
  if (!isNativeApp()) return [];
  try {
    const { default: ChatscreamNative } = await import('../plugins/chatscream-native');
    const { cameras } = await ChatscreamNative.listUsbCameras();
    return cameras;
  } catch {
    return [];
  }
};

/** Cameras as seen by CameraX (lens facing only). Resolves [] on web. */
export const listNativeCameras = async (): Promise<Array<{ lensFacing: string }>> => {
  if (!isNativeApp()) return [];
  try {
    const { default: ChatscreamNative } = await import('../plugins/chatscream-native');
    const { cameras } = await ChatscreamNative.listCameras();
    return cameras;
  } catch {
    return [];
  }
};

/**
 * Start the broadcast foreground service when `live` is true, stop it
 * when false. Resolves false on web or when the plugin is unavailable.
 */
export const setNativeBroadcastLive = async (live: boolean): Promise<boolean> => {
  if (!isNativeApp()) return false;
  try {
    const { default: ChatscreamNative } = await import('../plugins/chatscream-native');
    if (live) {
      await ChatscreamNative.startBroadcastService({ title: 'ChatScream is live' });
    } else {
      await ChatscreamNative.stopBroadcastService();
    }
    return true;
  } catch {
    return false;
  }
};

/**
 * Ask the user for screen-capture permission (MediaProjection system
 * dialog). Resolves false on web, when declined, or when the plugin is
 * unavailable.
 */
export const requestNativeScreenCapture = async (): Promise<boolean> => {
  if (!isNativeApp()) return false;
  try {
    const { default: ChatscreamNative } = await import('../plugins/chatscream-native');
    const { granted } = await ChatscreamNative.requestScreenCapture();
    return granted;
  } catch {
    return false;
  }
};

/** Release the MediaProjection capture. Resolves false on web. */
export const stopNativeScreenCapture = async (): Promise<boolean> => {
  if (!isNativeApp()) return false;
  try {
    const { default: ChatscreamNative } = await import('../plugins/chatscream-native');
    await ChatscreamNative.stopScreenCapture();
    return true;
  } catch {
    return false;
  }
};
