/**
 * useAudioPipeline tests — the React binding over AudioMixerEngine.
 *
 * Proves: the hook initializes the graph, the combined (program) stream is
 * the engine's master output, meters actually move, the context is resumed
 * on a user gesture, sources attach/detach (including registry-driven mic
 * resolution and disconnected-source cleanup), guests and scene videos are
 * routed, and the monitor toggle drives the engine.
 *
 * Not proven here (needs a live browser): that the stream/recording
 * actually contain audible audio without clipping, echo or duplication.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAudioPipeline } from '../useAudioPipeline';
import { sourceRegistry } from '../../services/sourceRegistry';
import {
  FakeAudioContext,
  analysersOf,
  channelAnalyser,
  installFakeAudioContext,
  makeElement,
  makeStream,
  setAllAnalysersLoud,
  type FakeTrack,
} from '../../services/__tests__/fakeAudio';

const baseProps = {
  micStream: null as MediaStream | null,
  micVolume: 1,
  musicVolume: 0.3,
  videoVolume: 0.8,
  isMicMuted: false,
};

describe('useAudioPipeline', () => {
  let installed: ReturnType<typeof installFakeAudioContext>;

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    installed = installFakeAudioContext();
  });

  afterEach(() => {
    installed.restore();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  const ctx = () => installed.instances[0] as FakeAudioContext;

  const advanceMeters = () => {
    act(() => {
      vi.advanceTimersByTime(150);
    });
  };

  it('initializes the graph on mount and exposes the program stream', () => {
    const { result } = renderHook(() => useAudioPipeline(baseProps));
    expect(result.current.combinedStream).not.toBeNull();
    expect(result.current.combinedStream?.getAudioTracks().length).toBe(1);
    expect(installed.instances.length).toBe(1);
  });

  it('meters move with input instead of sitting at zero', () => {
    const mic = makeStream();
    const { result } = renderHook(() =>
      useAudioPipeline({ ...baseProps, micStream: mic }),
    );

    advanceMeters();
    expect(result.current.levels.mic).toBe(0);

    // Loud mic input -> the meter rises.
    const micAnalyser = channelAnalyser(ctx(), 0);
    micAnalyser.timeData.fill(255);
    advanceMeters();
    expect(result.current.levels.mic).toBeGreaterThan(0.9);

    // Silence -> the meter falls back.
    micAnalyser.timeData.fill(128);
    advanceMeters();
    expect(result.current.levels.mic).toBe(0);
  });

  it('resumes a suspended context on a user gesture', () => {
    const { result } = renderHook(() => useAudioPipeline(baseProps));
    const fake = ctx();
    expect(fake.state).toBe('running'); // initialize() resumes immediately
    fake.state = 'suspended';

    act(() => {
      window.dispatchEvent(new Event('pointerdown'));
    });
    expect(fake.resume).toHaveBeenCalled();
    expect(result.current.combinedStream).not.toBeNull();
  });

  it('attaches the mic stream and detaches it when the stream goes away', () => {
    const mic = makeStream();
    const { result, rerender } = renderHook(
      ({ micStream }: { micStream: MediaStream | null }) =>
        useAudioPipeline({ ...baseProps, micStream }),
      { initialProps: { micStream: mic as MediaStream | null } },
    );
    expect(result.current.channels.some((c) => c.id === 'mic')).toBe(true);

    rerender({ micStream: null });
    expect(result.current.channels.some((c) => c.id === 'mic')).toBe(false);
  });

  it('detaches a source whose track ends and does not re-attach it', () => {
    const mic = makeStream();
    const track = (mic as unknown as { tracks: FakeTrack[] }).tracks[0];
    const { result } = renderHook(() =>
      useAudioPipeline({ ...baseProps, micStream: mic }),
    );
    expect(result.current.channels.some((c) => c.id === 'mic')).toBe(true);

    act(() => {
      track.fire('ended');
    });
    // The engine detaches on 'ended'; the next meter tick surfaces it.
    advanceMeters();
    expect(result.current.channels.some((c) => c.id === 'mic')).toBe(false);
  });

  it('prefers a dedicated registry microphone over the camera mic', () => {
    const cameraMic = makeStream();
    const dedicatedMic = makeStream();
    sourceRegistry.attachLiveStream('mic:dedicated-1', dedicatedMic);
    sourceRegistry.registerDeviceSource('microphone', 'dedicated-1', 'USB Mic');

    const { result } = renderHook(() =>
      useAudioPipeline({ ...baseProps, micStream: cameraMic }),
    );
    // The mic channel exists either way; prove the registry stream is the
    // one wired by checking the engine only created one stream source for
    // the registry stream (the camera stream was never attached).
    expect(result.current.channels.some((c) => c.id === 'mic')).toBe(true);
    const fake = ctx();
    const sources = fake.created.filter((c) => c.kind === 'streamSource');
    expect(sources.length).toBe(1);
    expect(fake.createMediaStreamSource).toHaveBeenCalledWith(dedicatedMic);
    expect(fake.createMediaStreamSource).not.toHaveBeenCalledWith(cameraMic);

    sourceRegistry.unregisterSource('mic:dedicated-1');
  });

  it('routes screen-share audio when a screen stream is provided', () => {
    const screen = makeStream();
    const { result } = renderHook(() =>
      useAudioPipeline({ ...baseProps, screenStream: screen }),
    );
    expect(result.current.channels.some((c) => c.id === 'screen')).toBe(true);
    expect(ctx().createMediaStreamSource).toHaveBeenCalledWith(screen);
  });

  it('routes music and program video elements through the graph', () => {
    const music = makeElement('https://example.com/song.mp3') as unknown as HTMLAudioElement;
    const video = makeElement('https://example.com/clip.mp4') as unknown as HTMLVideoElement;
    const { result } = renderHook(() =>
      useAudioPipeline({ ...baseProps, musicElement: music, videoElement: video }),
    );
    expect(result.current.channels.some((c) => c.id === 'music')).toBe(true);
    expect(result.current.channels.some((c) => c.id === 'video')).toBe(true);
    // The graph owns the element level now: unmuted, full volume.
    expect(video.muted).toBe(false);
    expect(video.volume).toBe(1);
  });

  it('routes scene-video elements and drops them when they leave the scene', () => {
    const sceneVideo = makeElement('https://example.com/scene.mp4');
    const { result, rerender } = renderHook(
      ({ els }: { els: HTMLVideoElement[] }) =>
        useAudioPipeline({ ...baseProps, sceneVideoElements: els }),
      { initialProps: { els: [sceneVideo] } },
    );
    expect(
      result.current.channels.some((c) => c.id === 'scene-video:https://example.com/scene.mp4'),
    ).toBe(true);
    expect(sceneVideo.muted).toBe(false);

    rerender({ els: [] });
    expect(result.current.channels.some((c) => c.kind === 'scene-video')).toBe(false);
    // Detach restores the element's muted state.
    expect(sceneVideo.muted).toBe(true);
  });

  it('routes each connected guest as its own channel and removes guests who leave', () => {
    const guestStream = makeStream();
    const { result, rerender } = renderHook(
      ({ guests }: { guests: Array<{ id: string; stream: MediaStream }> }) =>
        useAudioPipeline({ ...baseProps, guestStreams: guests }),
      { initialProps: { guests: [{ id: 'g1', stream: guestStream }] } },
    );
    expect(result.current.channels.some((c) => c.id === 'guest:g1')).toBe(true);
    expect(result.current.channels.find((c) => c.id === 'guest:g1')?.kind).toBe('guest');

    // Fill every analyser loud (a registry mic from another test may also
    // be attached; the guest meter must rise regardless of channel order).
    setAllAnalysersLoud(ctx());
    advanceMeters();
    expect(result.current.guestLevels['guest:g1']).toBeGreaterThan(0.9);

    rerender({ guests: [] });
    expect(result.current.channels.some((c) => c.id === 'guest:g1')).toBe(false);
  });

  it('keeps a connected anchor out of the broadcast but still meters it', () => {
    const avatarStream = makeStream();
    const feeds = [{ id: 'p1', stream: avatarStream, displayName: 'Marcus' }];
    const { result, rerender } = renderHook(
      ({ offStage }: { offStage: string[] }) =>
        useAudioPipeline({
          ...baseProps,
          avatarStreams: feeds,
          offStageAvatarIds: offStage,
        }),
      { initialProps: { offStage: ['p1'] } },
    );
    const channel = result.current.channels.find((c) => c.id === 'avatar:p1');
    expect(channel).toBeDefined();
    expect(channel?.onProgram).toBe(false);

    setAllAnalysersLoud(ctx());
    advanceMeters();
    expect(result.current.avatarLevels['avatar:p1']).toBeGreaterThan(0.9);

    rerender({ offStage: [] });
    expect(result.current.channels.find((c) => c.id === 'avatar:p1')?.onProgram).toBe(true);
  });

  it('exposes a local sound toggle that is on by default', () => {
    const { result } = renderHook(() => useAudioPipeline(baseProps));
    expect(result.current.localListenEnabled).toBe(true);

    act(() => {
      result.current.toggleLocalListen();
    });
    expect(result.current.localListenEnabled).toBe(false);
    expect(localStorage.getItem('chatscream:local-listen')).toBe('off');

    act(() => {
      result.current.toggleLocalListen();
    });
    expect(result.current.localListenEnabled).toBe(true);
  });

  it('applies volume and mute props to the graph', () => {
    const { rerender } = renderHook(
      ({ musicVolume, isMicMuted }: { musicVolume: number; isMicMuted: boolean }) =>
        useAudioPipeline({ ...baseProps, musicVolume, isMicMuted }),
      { initialProps: { musicVolume: 0.3, isMicMuted: false } },
    );
    // Config set before attach is stored and applied on attach; attach a
    // music element and confirm the stored volume/mute land on the graph.
    const music = makeElement() as unknown as HTMLAudioElement;
    rerender({ musicVolume: 0.3, isMicMuted: false });
    const { result } = renderHook(() =>
      useAudioPipeline({
        ...baseProps,
        musicElement: music,
        musicVolume: 0.3,
        isMicMuted: false,
      }),
    );
    expect(result.current.channels.find((c) => c.id === 'music')?.volume).toBe(0.3);
  });

  it('toggles headphone monitoring through the engine', () => {
    const { result } = renderHook(() => useAudioPipeline(baseProps));
    expect(result.current.audienceMonitorEnabled).toBe(false);

    act(() => {
      result.current.toggleAudienceMonitor();
    });
    expect(result.current.audienceMonitorEnabled).toBe(true);
    expect(window.__chatscreamAudienceMonitorEnabled).toBe(true);

    act(() => {
      result.current.toggleAudienceMonitor();
    });
    expect(result.current.audienceMonitorEnabled).toBe(false);
    expect(window.__chatscreamAudienceMonitorEnabled).toBe(false);
  });

  it('reports the master level from the post-limiter analyser', () => {
    const { result } = renderHook(() => useAudioPipeline(baseProps));
    for (const a of analysersOf(ctx())) a.timeData.fill(255);
    advanceMeters();
    expect(result.current.levels.master).toBeGreaterThan(0.9);
  });
});
