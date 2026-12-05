import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SCREEN_SOURCE_ID,
  SOURCES_STORAGE_KEY,
  SourceRegistry,
  deviceSourceId,
  guestSourceId,
} from '../sourceRegistry';

const makeStream = (deviceId = 'dev-cam-1', label = 'Fake Cam') => {
  const track = {
    stop: vi.fn(),
    label,
    getSettings: () => ({ deviceId }),
  } as unknown as MediaStreamTrack;
  const stream = {
    getVideoTracks: () => [track],
    getAudioTracks: () => [track],
    getTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, track };
};

const mockMediaDevices = (overrides: Record<string, unknown> = {}) => {
  Object.defineProperty(navigator, 'mediaDevices', {
    value: {
      enumerateDevices: vi.fn().mockResolvedValue([]),
      getUserMedia: vi.fn().mockResolvedValue(makeStream().stream),
      getDisplayMedia: vi.fn().mockResolvedValue(makeStream('screen-1', 'Screen').stream),
      ...overrides,
    },
    configurable: true,
  });
};

describe('SourceRegistry', () => {
  beforeEach(() => {
    localStorage.clear();
    mockMediaDevices();
  });

  it('registers URL sources of every kind with unique persistent ids', () => {
    const registry = new SourceRegistry();
    const kinds = ['image', 'video', 'audio', 'browser', 'guest'] as const;
    const ids = new Set<string>();
    for (const kind of kinds) {
      const entry = registry.registerUrlSource(kind, `https://example.test/${kind}`, `${kind} one`);
      expect(entry.kind).toBe(kind);
      expect(entry.url).toBe(`https://example.test/${kind}`);
      expect(entry.id).toBeTruthy();
      ids.add(entry.id);
    }
    expect(ids.size).toBe(kinds.length);
    expect(registry.listSources()).toHaveLength(kinds.length);
    expect(registry.listSources('browser')).toHaveLength(1);
    expect(registry.listSources('browser')[0].name).toBe('browser one');
  });

  it('registers guest cameras under a deterministic guest:<id> id', () => {
    const registry = new SourceRegistry();
    const { stream } = makeStream();
    const entry = registry.registerGuestSource('guest_abc123', 'Phone — Guest');
    expect(entry.id).toBe('guest:guest_abc123');
    expect(guestSourceId('guest_abc123')).toBe('guest:guest_abc123');
    expect(entry.kind).toBe('guest');
    expect(entry.name).toBe('Phone — Guest');
    // Re-registering keeps the id and the original createdAt.
    const again = registry.registerGuestSource('guest_abc123', 'Phone — Renamed');
    expect(again.id).toBe(entry.id);
    expect(again.createdAt).toBe(entry.createdAt);
    expect(again.name).toBe('Phone — Renamed');
    // A live stream attaches to the same id the scene system binds to.
    registry.attachLiveStream(entry.id, stream);
    expect(registry.getLiveStream(entry.id)).toBe(stream);
    expect(registry.listSources('guest')).toHaveLength(1);
  });

  it('gives device sources deterministic ids and keeps createdAt on re-register', () => {
    const registry = new SourceRegistry();
    const first = registry.registerDeviceSource('camera', 'dev-9', 'Cam 9');
    expect(first.id).toBe('camera:dev-9');
    expect(first.id).toBe(deviceSourceId('camera', 'dev-9'));
    const mic = registry.registerDeviceSource('microphone', 'dev-9', 'Mic 9');
    expect(mic.id).toBe('mic:dev-9');
    const again = registry.registerDeviceSource('camera', 'dev-9', 'Renamed Cam 9');
    expect(again.id).toBe(first.id);
    expect(again.createdAt).toBe(first.createdAt);
    expect(again.name).toBe('Renamed Cam 9');
    expect(registry.listSources()).toHaveLength(2);
  });

  it('persists registry metadata so a fresh instance restores it (simulated reload)', () => {
    const first = new SourceRegistry();
    first.registerDeviceSource('camera', 'dev-1', 'Cam 1');
    first.registerUrlSource('browser', 'https://example.test/overlay', 'Overlay');
    expect(JSON.parse(localStorage.getItem(SOURCES_STORAGE_KEY) || '[]')).toHaveLength(2);

    const reloaded = new SourceRegistry();
    expect(reloaded.getSource('camera:dev-1')?.name).toBe('Cam 1');
    expect(reloaded.listSources('browser')[0].url).toBe('https://example.test/overlay');
    // Live streams are in-memory only and do not survive the reload.
    expect(reloaded.getLiveStream('camera:dev-1')).toBeNull();
  });

  it('enumerates cameras and microphones into the registry', async () => {
    mockMediaDevices({
      enumerateDevices: vi.fn().mockResolvedValue([
        { kind: 'videoinput', deviceId: 'cam-a', label: 'Front Cam' },
        { kind: 'videoinput', deviceId: 'cam-b', label: '' },
        { kind: 'audioinput', deviceId: 'mic-a', label: 'USB Mic' },
        { kind: 'audiooutput', deviceId: 'spk-a', label: 'Speakers' },
      ]),
    });
    const registry = new SourceRegistry();
    const cameras = await registry.enumerateCameras();
    expect(cameras.map((c) => c.id)).toEqual(['camera:cam-a', 'camera:cam-b']);
    expect(cameras[0].name).toBe('Front Cam');
    expect(cameras[1].name).toBe('Camera 2');
    const mics = await registry.enumerateMicrophones();
    expect(mics.map((m) => m.id)).toEqual(['mic:mic-a']);
    expect(registry.listSources()).toHaveLength(3);
  });

  it('acquires a camera stream under its device id and releases it by stopping tracks', async () => {
    const { stream, track } = makeStream('dev-cam-7', 'Rear Cam');
    mockMediaDevices({ getUserMedia: vi.fn().mockResolvedValue(stream) });
    const registry = new SourceRegistry();

    const { sourceId, stream: acquired } = await registry.acquireCameraStream({
      facingMode: 'environment',
    });
    expect(sourceId).toBe('camera:dev-cam-7');
    expect(acquired).toBe(stream);
    expect(registry.getLiveStream(sourceId)).toBe(stream);
    expect(registry.getSource(sourceId)?.name).toBe('Rear Cam');

    expect(registry.releaseSource(sourceId)).toBe(true);
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(registry.getLiveStream(sourceId)).toBeNull();
    // Metadata survives the release so the source can be re-acquired.
    expect(registry.getSource(sourceId)).not.toBeNull();
    expect(registry.releaseSource(sourceId)).toBe(false);
  });

  it('acquires the screen share under the stable screen id', async () => {
    const registry = new SourceRegistry();
    const first = await registry.acquireScreenStream();
    expect(first.sourceId).toBe(SCREEN_SOURCE_ID);
    expect(registry.getLiveStream(SCREEN_SOURCE_ID)).toBe(first.stream);
    const second = await registry.acquireScreenStream();
    expect(second.sourceId).toBe(SCREEN_SOURCE_ID);
  });

  it('acquires a microphone stream under its device id', async () => {
    const { stream } = makeStream('dev-mic-3', 'USB Mic');
    mockMediaDevices({ getUserMedia: vi.fn().mockResolvedValue(stream) });
    const registry = new SourceRegistry();
    const { sourceId } = await registry.acquireMicrophoneStream();
    expect(sourceId).toBe('mic:dev-mic-3');
    expect(registry.getLiveStream(sourceId)).toBe(stream);
  });

  it('unregisters a source and stops its live stream', async () => {
    const { stream, track } = makeStream('dev-cam-2');
    mockMediaDevices({ getUserMedia: vi.fn().mockResolvedValue(stream) });
    const registry = new SourceRegistry();
    const { sourceId } = await registry.acquireCameraStream();
    expect(registry.unregisterSource(sourceId)).toBe(true);
    expect(track.stop).toHaveBeenCalled();
    expect(registry.getSource(sourceId)).toBeNull();
    expect(registry.unregisterSource(sourceId)).toBe(false);
  });
});
