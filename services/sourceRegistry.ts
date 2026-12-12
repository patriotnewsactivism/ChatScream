import type { SourceKind, SourceRegistryEntry } from '../types';

/**
 * Centralized source registry — the single catalog for every capture and
 * media source in the studio: cameras, microphones, screen shares, images,
 * videos, music, browser sources and remote guests.
 *
 * This replaces the capture half of the deleted services/sceneManager.ts
 * (which nothing imported). The scene library in hooks/useScenes.ts owns
 * scenes; this module owns sources. Scene sources reference registry entries
 * by persistent id (SceneSource.deviceId / SceneSource.url).
 *
 * Persistence contract:
 * - Registry *metadata* (id, kind, name, deviceId, url) is persisted to
 *   localStorage under `chatscream.sources.v1`, so every source keeps a
 *   stable identifier across reloads. Device-bound sources use a
 *   deterministic id (`camera:<deviceId>`, `mic:<deviceId>`) so a reload
 *   rebinds the same physical device.
 * - Live MediaStream objects are in-memory only. They cannot survive a
 *   reload (browser permission), so they are never serialized.
 */
export const SOURCES_STORAGE_KEY = 'chatscream.sources.v1';

/** Stable id for the screen-share source; there is no deviceId for it. */
export const SCREEN_SOURCE_ID = 'screen:display';

/** Stable registry id for a connected guest camera. */
export const guestSourceId = (guestId: string): string => `guest:${guestId}`;

/**
 * Stable registry id for a virtual anchor (Phase 6, item 23).
 * Deterministic (`avatar:<personaId>`) so a scene source bound to it
 * rebinds when the same avatar reconnects — the same rule guest cameras
 * use (`guest:<guestId>`).
 */
export const avatarSourceId = (personaId: string): string => `avatar:${personaId}`;

/** The persona id behind an `avatar:<id>` registry id, or null. */
export function parseAvatarSourceId(sourceId: string): string | null {
  return sourceId.startsWith('avatar:') && sourceId.length > 'avatar:'.length
    ? sourceId.slice('avatar:'.length)
    : null;
}

const nowIso = () => new Date().toISOString();

const newSourceId = (kind: SourceKind) =>
  `src_${kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

export const deviceSourceId = (kind: 'camera' | 'microphone', deviceId: string) =>
  `${kind === 'camera' ? 'camera' : 'mic'}:${deviceId}`;

const isEntry = (v: unknown): v is SourceRegistryEntry => {
  if (!v || typeof v !== 'object') return false;
  const e = v as Partial<SourceRegistryEntry>;
  return typeof e.id === 'string' && typeof e.kind === 'string' && typeof e.name === 'string';
};

const readStoredEntries = (): SourceRegistryEntry[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SOURCES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isEntry);
  } catch {
    return [];
  }
};

export interface AcquireCameraOptions {
  deviceId?: string;
  facingMode?: 'user' | 'environment';
  width?: number;
  height?: number;
  frameRate?: number;
}

export interface AcquireResult {
  stream: MediaStream;
  /** Persistent registry id the live stream is attached to. */
  sourceId: string;
}

export class SourceRegistry {
  private entries = new Map<string, SourceRegistryEntry>();
  private liveStreams = new Map<string, MediaStream>();

  constructor() {
    for (const entry of readStoredEntries()) {
      this.entries.set(entry.id, entry);
    }
  }

  private persist(): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(SOURCES_STORAGE_KEY, JSON.stringify([...this.entries.values()]));
    } catch {
      // A full or blocked quota costs persistence, not the session.
    }
  }

  /** All registered sources, optionally filtered by kind. */
  listSources(kind?: SourceKind): SourceRegistryEntry[] {
    const all = [...this.entries.values()];
    return kind ? all.filter((e) => e.kind === kind) : all;
  }

  getSource(id: string): SourceRegistryEntry | null {
    return this.entries.get(id) ?? null;
  }

  /**
   * Register (or re-register) a source. Re-registering an existing id keeps
   * the original createdAt and only updates the mutable fields, so the
   * identifier stays stable across sessions.
   */
  registerSource(
    entry: Omit<SourceRegistryEntry, 'createdAt' | 'updatedAt'> & {
      createdAt?: string;
      updatedAt?: string;
    },
  ): SourceRegistryEntry {
    const existing = this.entries.get(entry.id);
    const stored: SourceRegistryEntry = {
      ...entry,
      createdAt: existing?.createdAt ?? entry.createdAt ?? nowIso(),
      updatedAt: nowIso(),
    };
    this.entries.set(stored.id, stored);
    this.persist();
    return stored;
  }

  /** Register a camera or microphone by its deviceId (deterministic id). */
  registerDeviceSource(
    kind: 'camera' | 'microphone',
    deviceId: string,
    label?: string,
  ): SourceRegistryEntry {
    return this.registerSource({
      id: deviceSourceId(kind, deviceId),
      kind,
      name: label?.trim() || `${kind === 'camera' ? 'Camera' : 'Microphone'} ${deviceId.slice(0, 8)}`,
      deviceId,
    });
  }

  /** Register a URL-backed source (image, video, music, browser, guest). */
  registerUrlSource(
    kind: 'image' | 'video' | 'audio' | 'browser' | 'guest',
    url: string,
    name?: string,
  ): SourceRegistryEntry {
    return this.registerSource({
      id: newSourceId(kind),
      kind,
      name: name?.trim() || url,
      url,
    });
  }

  /**
   * Register a connected guest camera (Phase 2, item 9). The id is
   * deterministic (`guest:<guestId>`) so a scene source bound to it
   * rebinds when the same guest reconnects, and so the compositor can
   * resolve the live element from the scene source's deviceId.
   */
  registerGuestSource(guestId: string, displayName?: string, inviteUrl?: string): SourceRegistryEntry {
    return this.registerSource({
      id: guestSourceId(guestId),
      kind: 'guest',
      name: displayName?.trim() || `Guest ${guestId.slice(0, 8)}`,
      url: inviteUrl,
    });
  }

  /**
   * Register a virtual anchor (Phase 6, item 23). The id is deterministic
   * (`avatar:<personaId>`) so a scene source bound to it rebinds when the
   * same avatar reconnects, and so the compositor can resolve the live
   * element from the scene source's deviceId. The live feed is attached
   * separately with attachLiveStream — the registry never stores media.
   */
  registerAvatarSource(
    personaId: string,
    name: string,
    avatar?: import('../types').AvatarSourceConfig,
    feedUrl?: string,
  ): SourceRegistryEntry {
    return this.registerSource({
      id: avatarSourceId(personaId),
      kind: 'avatar',
      name: name.trim() || `Avatar ${personaId}`,
      url: feedUrl ?? avatar?.feedUrl,
      volume: avatar?.audio.volume,
      isMuted: avatar?.audio.isMuted,
      avatar,
    });
  }

  /** Attach a live capture stream to a registered source. */
  attachLiveStream(id: string, stream: MediaStream): void {
    this.liveStreams.set(id, stream);
  }

  getLiveStream(id: string): MediaStream | null {
    return this.liveStreams.get(id) ?? null;
  }

  /**
   * Stop a source's live tracks and detach it. The registry metadata stays
   * so the source can be re-acquired later under the same id.
   */
  releaseSource(id: string): boolean {
    const stream = this.liveStreams.get(id);
    if (!stream) return false;
    stream.getTracks().forEach((t) => t.stop());
    this.liveStreams.delete(id);
    return true;
  }

  releaseAllLiveStreams(): void {
    for (const id of [...this.liveStreams.keys()]) this.releaseSource(id);
  }

  /** Remove a source from the registry entirely (stops its live stream). */
  unregisterSource(id: string): boolean {
    this.releaseSource(id);
    const removed = this.entries.delete(id);
    if (removed) this.persist();
    return removed;
  }

  // ── capture ────────────────────────────────────────────────────────────

  async enumerateCameras(): Promise<SourceRegistryEntry[]> {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices
        .filter((d) => d.kind === 'videoinput')
        .map((device, i) =>
          this.registerDeviceSource(
            'camera',
            device.deviceId,
            device.label || `Camera ${i + 1}`,
          ),
        );
    } catch (error) {
      console.error('[sourceRegistry] Failed to enumerate cameras:', error);
      return [];
    }
  }

  async enumerateMicrophones(): Promise<SourceRegistryEntry[]> {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices
        .filter((d) => d.kind === 'audioinput')
        .map((device, i) =>
          this.registerDeviceSource(
            'microphone',
            device.deviceId,
            device.label || `Microphone ${i + 1}`,
          ),
        );
    } catch (error) {
      console.error('[sourceRegistry] Failed to enumerate microphones:', error);
      return [];
    }
  }

  /**
   * Acquire a camera stream and register it. Prefers an exact deviceId when
   * given, otherwise the facingMode the Studio already used.
   */
  async acquireCameraStream(options: AcquireCameraOptions = {}): Promise<AcquireResult> {
    const { deviceId, facingMode = 'user', width = 1280, height = 720, frameRate = 30 } = options;
    const stream = await navigator.mediaDevices.getUserMedia({
      video: deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: frameRate } }
        : { width: { ideal: width }, height: { ideal: height }, facingMode, frameRate: { ideal: frameRate } },
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const trackDeviceId = stream.getVideoTracks()[0]?.getSettings().deviceId;
    const sourceId = trackDeviceId ? deviceSourceId('camera', trackDeviceId) : 'camera:default';
    const label = stream.getVideoTracks()[0]?.label || 'Camera';
    this.registerDeviceSource('camera', trackDeviceId ?? 'default', label);
    this.attachLiveStream(sourceId, stream);
    return { stream, sourceId };
  }

  /** Acquire a screen-share stream under the stable `screen:display` id. */
  async acquireScreenStream(): Promise<AcquireResult> {
    const stream = await (navigator.mediaDevices as MediaDevices & {
      getDisplayMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
    }).getDisplayMedia({ video: true, audio: true });
    this.registerSource({ id: SCREEN_SOURCE_ID, kind: 'screen', name: 'Screen Share' });
    this.attachLiveStream(SCREEN_SOURCE_ID, stream);
    return { stream, sourceId: SCREEN_SOURCE_ID };
  }

  /** Acquire a microphone-only stream and register it. */
  async acquireMicrophoneStream(deviceId?: string): Promise<AcquireResult> {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: false,
      audio: deviceId
        ? { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        : { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const trackDeviceId = stream.getAudioTracks()[0]?.getSettings().deviceId;
    const sourceId = trackDeviceId ? deviceSourceId('microphone', trackDeviceId) : 'mic:default';
    const label = stream.getAudioTracks()[0]?.label || 'Microphone';
    this.registerDeviceSource('microphone', trackDeviceId ?? 'default', label);
    this.attachLiveStream(sourceId, stream);
    return { stream, sourceId };
  }
}

/** The app-wide singleton. Tests may construct a fresh SourceRegistry to prove persistence. */
export const sourceRegistry = new SourceRegistry();

/** Use the Studio's dedicated microphone when available, otherwise the camera mic. */
export function resolveStudioMicrophone(cameraStream: MediaStream | null): MediaStream | null {
  for (const entry of sourceRegistry.listSources('microphone')) {
    const stream = sourceRegistry.getLiveStream(entry.id);
    if (stream?.getAudioTracks().some((track) => track.readyState !== 'ended')) return stream;
  }
  return cameraStream;
}
