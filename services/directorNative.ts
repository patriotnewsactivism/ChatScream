/**
 * directorNative — thin wrapper over the Capacitor plugins Director Mode
 * uses on Android, with graceful no-ops everywhere else.
 *
 * - On the web (or any non-native build) every call resolves `false` and
 *   touches nothing. Director Mode must work as a plain web surface first;
 *   the native bits are immersion extras, not requirements.
 * - On Android (Capacitor 9) entering Director Mode hides the status bar
 *   so the program monitor gets the full screen; exiting restores it.
 * - Orientation is deliberately NOT forced here: Director Mode supports
 *   portrait and landscape, and the layout adapts to whichever the
 *   director holds the phone in. `lockOrientation` exists for a future
 *   explicit "lock to landscape" toggle.
 *
 * The plugin packages are imported lazily so a web bundle never pays for
 * (or fails on) native code, and every call is wrapped so a missing or
 * rejected plugin can never crash the director surface.
 */
import { Capacitor } from '@capacitor/core';

export type DirectorOrientation = 'portrait' | 'landscape';

export const isNativeDirector = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

/** Hide the status bar for fullscreen monitoring. Resolves false on web. */
export const enterDirectorNative = async (): Promise<boolean> => {
  if (!isNativeDirector()) return false;
  try {
    const { StatusBar } = await import('@capacitor/status-bar');
    await StatusBar.hide();
    return true;
  } catch {
    return false;
  }
};

/** Restore the status bar. Resolves false on web. */
export const exitDirectorNative = async (): Promise<boolean> => {
  if (!isNativeDirector()) return false;
  try {
    const { StatusBar } = await import('@capacitor/status-bar');
    await StatusBar.show();
    return true;
  } catch {
    return false;
  }
};

/**
 * Lock the device orientation. `'any'` releases the lock. Resolves false
 * on web or when the plugin is unavailable.
 */
export const lockDirectorOrientation = async (
  orientation: DirectorOrientation | 'any',
): Promise<boolean> => {
  if (!isNativeDirector()) return false;
  try {
    const { ScreenOrientation } = await import('@capacitor/screen-orientation');
    if (orientation === 'any') {
      await ScreenOrientation.unlock();
    } else {
      await ScreenOrientation.lock({ orientation });
    }
    return true;
  } catch {
    return false;
  }
};
