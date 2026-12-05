/**
 * Type definitions for the `chatscream-native` Capacitor plugin — the
 * local native module behind the Android container (Phase 2, Assembly
 * Bible item 8). Implemented in Kotlin at
 * `android/app/src/main/java/com/chatscream/studio/ChatscreamNativePlugin.kt`
 * and registered in `MainActivity`.
 *
 * The plugin is Android-only. On the web (and in jsdom) the methods are
 * never called — `services/nativeBridge.ts` guards every call with
 * `Capacitor.isNativePlatform()` first.
 */

export type ThermalStatus =
  | 'none'
  | 'light'
  | 'moderate'
  | 'severe'
  | 'critical'
  | 'emergency'
  | 'shutdown'
  | 'unknown';

export type LensFacing = 'front' | 'back' | 'external' | 'unknown';

/** One physical camera, enumerated through Camera2 (CameraManager). */
export interface NativeCameraInfo {
  /** Camera2 camera id (e.g. "0", "1"). */
  id: string;
  lensFacing: LensFacing;
  /** Camera2 hardware level: legacy | limited | full | level3 | external | unknown. */
  hardwareLevel: string;
}

/** One camera as seen by CameraX (ProcessCameraProvider). */
export interface NativeCameraXInfo {
  lensFacing: LensFacing;
}

export interface NativeCapabilities {
  /** Hardware video encoders (MediaCodec) supporting AVC or HEVC. */
  hardwareEncoders: string[];
  /** Current thermal state (PowerManager). */
  thermalStatus: ThermalStatus;
  /** USB video-class devices (UsbManager). */
  usbCameras: string[];
  /** Physical cameras (Camera2). */
  cameras: NativeCameraInfo[];
}

export interface ChatscreamNativePlugin {
  /** One-shot capability probe: encoders, thermal, USB cameras, Camera2 list. */
  getCapabilities(): Promise<NativeCapabilities>;
  /** Cameras as seen by CameraX (ProcessCameraProvider). */
  listCameras(): Promise<{ cameras: NativeCameraXInfo[] }>;
  /** Current thermal state (PowerManager). */
  getThermalStatus(): Promise<{ status: ThermalStatus }>;
  /** Hardware video encoders (MediaCodec) supporting AVC or HEVC. */
  getHardwareEncoders(): Promise<{ encoders: string[] }>;
  /** USB video-class devices (UsbManager). */
  listUsbCameras(): Promise<{ cameras: string[] }>;
  /** Start the foreground service that keeps a live broadcast alive. */
  startBroadcastService(options: { title: string }): Promise<void>;
  /** Stop the broadcast foreground service. */
  stopBroadcastService(): Promise<void>;
  /**
   * Ask the user for screen-capture permission (MediaProjection).
   * Resolves `{ granted: true }` only after the user accepts the system
   * dialog and the projection + VirtualDisplay are live.
   */
  requestScreenCapture(): Promise<{ granted: boolean }>;
  /** Release the MediaProjection, VirtualDisplay, and ImageReader. */
  stopScreenCapture(): Promise<void>;
}
