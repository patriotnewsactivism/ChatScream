import { describe, expect, it } from 'vitest';
import {
  enterDirectorNative,
  exitDirectorNative,
  isNativeDirector,
  lockDirectorOrientation,
} from '../directorNative';

/**
 * On the web (jsdom included) there is no native bridge, so every call
 * must resolve false without throwing. Real Android behaviour — status
 * bar hide/show, orientation lock — can only be verified on a device.
 */
describe('directorNative (web)', () => {
  it('reports non-native off-device', () => {
    expect(isNativeDirector()).toBe(false);
  });

  it('enter/exit resolve false without throwing', async () => {
    await expect(enterDirectorNative()).resolves.toBe(false);
    await expect(exitDirectorNative()).resolves.toBe(false);
  });

  it('orientation lock resolves false without throwing', async () => {
    await expect(lockDirectorOrientation('landscape')).resolves.toBe(false);
    await expect(lockDirectorOrientation('portrait')).resolves.toBe(false);
    await expect(lockDirectorOrientation('any')).resolves.toBe(false);
  });
});
