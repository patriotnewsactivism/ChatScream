import { registerPlugin } from '@capacitor/core';
import type { ChatscreamNativePlugin } from './definitions';

export type {
  ChatscreamNativePlugin,
  LensFacing,
  NativeCameraInfo,
  NativeCameraXInfo,
  NativeCapabilities,
  ThermalStatus,
} from './definitions';

/**
 * The `chatscream-native` Capacitor plugin. Android-only: there is no
 * web implementation, so on the web the registered proxy rejects if a
 * method is ever called. Callers must go through
 * `services/nativeBridge.ts`, which checks `Capacitor.isNativePlatform()`
 * before touching the plugin.
 */
const ChatscreamNative = registerPlugin<ChatscreamNativePlugin>('ChatscreamNative');

export default ChatscreamNative;
