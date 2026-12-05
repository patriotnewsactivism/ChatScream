import { describe, expect, it } from 'vitest';
import {
  getNativeCapabilities,
  getNativeHardwareEncoders,
  getNativeThermalStatus,
  initNativeBridge,
  isNativeApp,
  listNativeCameras,
  listNativeUsbCameras,
  requestNativeScreenCapture,
  setNativeBroadcastLive,
  stopNativeScreenCapture,
} from '../nativeBridge';

/**
 * On the web (jsdom included) there is no native bridge, so every call
 * must resolve its "absent" value without throwing. Real Android
 * behaviour — foreground service, MediaProjection, encoder/thermal/USB
 * queries — can only be verified on a device.
 */
describe('nativeBridge (web)', () => {
  it('reports non-native off-device', () => {
    expect(isNativeApp()).toBe(false);
  });

  it('init resolves false without throwing', async () => {
    await expect(initNativeBridge()).resolves.toBe(false);
  });

  it('capability probe resolves null without throwing', async () => {
    await expect(getNativeCapabilities()).resolves.toBeNull();
  });

  it('thermal status resolves unknown without throwing', async () => {
    await expect(getNativeThermalStatus()).resolves.toBe('unknown');
  });

  it('encoder and camera lists resolve empty without throwing', async () => {
    await expect(getNativeHardwareEncoders()).resolves.toEqual([]);
    await expect(listNativeUsbCameras()).resolves.toEqual([]);
    await expect(listNativeCameras()).resolves.toEqual([]);
  });

  it('broadcast live on/off resolves false without throwing', async () => {
    await expect(setNativeBroadcastLive(true)).resolves.toBe(false);
    await expect(setNativeBroadcastLive(false)).resolves.toBe(false);
  });

  it('screen capture request/stop resolve false without throwing', async () => {
    await expect(requestNativeScreenCapture()).resolves.toBe(false);
    await expect(stopNativeScreenCapture()).resolves.toBe(false);
  });
});
