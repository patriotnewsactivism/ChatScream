/**
 * useAudioPipeline — React binding over AudioMixerEngine
 * (services/audioMixer.ts), which owns the Web Audio graph.
 *
 * What this hook does (and the old version did not):
 * - Meters are live: an interval runs engine.tick() (ducking) and reads
 *   engine.getLevels() (per-channel + master RMS) ~10x/second.
 * - Every audio source is attached through the engine: the mic, the
 *   screen share, music, the program video element, every scene-video
 *   element the compositor is drawing, and every connected guest.
 * - The mic/screen sources are resolved against the Item 1 source
 *   registry first (a dedicated registry mic beats the camera's mic; the
 *   registry's `screen:display` live stream beats the getDisplayMedia
 *   interception fallback), so the registry is the source of truth for
 *   which media sources exist. Sources whose tracks end are detached by
 *   the engine and never re-attached.
 * - The AudioContext is resumed on every user gesture (pointerdown /
 *   keydown listeners) as well as from initAudio(), because browsers
 *   start contexts suspended until a gesture and a suspended context
 *   feeds silence to the program stream.
 * - The mixed program stream (engine.getProgramStream()) is what
 *   broadcast and local recording consume — see App.tsx
 *   handleBroadcast / toggleRecording. It is the mixer's master output,
 *   not a sidecar.
 */
import { useRef, useEffect, useCallback, useState } from 'react';
import {
  AudioMixerEngine,
  type MixerChannelState,
} from '../services/audioMixer';
import { sourceRegistry, SCREEN_SOURCE_ID } from '../services/sourceRegistry';

export interface GuestAudioInput {
  id: string;
  stream: MediaStream;
  displayName?: string;
}

/** One connected virtual anchor's audio (Phase 6, item 23). Same shape
 * as a guest: each avatar is its own mixer channel (`avatar:<id>`). */
export type AvatarAudioInput = GuestAudioInput;

interface AudioPipelineProps {
  micStream: MediaStream | null;
  screenStream?: MediaStream | null;
  musicElement?: HTMLAudioElement | null;
  videoElement?: HTMLVideoElement | null;
  /** Scene-video elements the compositor is currently drawing. */
  sceneVideoElements?: HTMLVideoElement[];
  /** Connected remote guests (GuestHostService). */
  guestStreams?: GuestAudioInput[];
  /** Connected virtual anchors (avatar provider sessions). */
  avatarStreams?: AvatarAudioInput[];
  /**
   * Guest ids that are connected but off stage (not visible in the program
   * scene). Their channels are held out of the program mix (broadcast +
   * recording) but still reach the director's headphone monitor.
   */
  offStageGuestIds?: string[];
  /** Connected anchors that are not on the program scene. They stay out
   * of the broadcast but are still metered and audible locally. */
  offStageAvatarIds?: string[];
  micVolume: number;
  musicVolume: number;
  videoVolume: number;
  screenVolume?: number;
  isMicMuted: boolean;
  musicMuted?: boolean;
  videoMuted?: boolean;
  screenMuted?: boolean;
  musicSolo?: boolean;
  videoSolo?: boolean;
  screenSolo?: boolean;
  /** Music ducking while the mic is speaking. Defaults to on. */
  duckingEnabled?: boolean;
}

export interface AudioLevels {
  mic: number;
  screen: number;
  music: number;
  video: number;
  master: number;
}

declare global {
  interface Window {
    __chatscreamToggleAudienceMonitor?: () => void;
    __chatscreamAudienceMonitorEnabled?: boolean;
  }
}

const round2 = (v: number) => Math.round(v * 100) / 100;

const sameLevels = (a: AudioLevels, b: AudioLevels) =>
  a.mic === b.mic &&
  a.screen === b.screen &&
  a.music === b.music &&
  a.video === b.video &&
  a.master === b.master;

const sameGuestLevels = (a: Record<string, number>, b: Record<string, number>) => {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => a[k] === b[k]);
};

export const LOCAL_LISTEN_KEY = 'chatscream:local-listen';

const readLocalListenPreference = (): boolean => {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(LOCAL_LISTEN_KEY) !== 'off';
  } catch {
    return true;
  }
};

export const useAudioPipeline = (props: AudioPipelineProps) => {
  const {
    micStream,
    screenStream,
    musicElement,
    videoElement,
    sceneVideoElements,
    guestStreams,
    avatarStreams,
    offStageGuestIds,
    offStageAvatarIds,
    micVolume,
    musicVolume,
    videoVolume,
    screenVolume = 0.8,
    isMicMuted,
    musicMuted = false,
    videoMuted = false,
    screenMuted = false,
    musicSolo = false,
    videoSolo = false,
    screenSolo = false,
    duckingEnabled = true,
  } = props;

  const engineRef = useRef<AudioMixerEngine | null>(null);
  const getEngine = useCallback(() => {
    if (!engineRef.current) engineRef.current = new AudioMixerEngine();
    return engineRef.current;
  }, []);

  const [levels, setLevels] = useState<AudioLevels>({
    mic: 0,
    screen: 0,
    music: 0,
    video: 0,
    master: 0,
  });
  const [guestLevels, setGuestLevels] = useState<Record<string, number>>({});
  const [avatarLevels, setAvatarLevels] = useState<Record<string, number>>({});
  const [sceneVideoLevel, setSceneVideoLevel] = useState(0);
  const [channels, setChannels] = useState<MixerChannelState[]>([]);
  const [combinedStreamState, setCombinedStreamState] = useState<MediaStream | null>(null);
  const [audienceMonitorEnabled, setAudienceMonitorEnabled] = useState(false);
  const [localListenEnabled, setLocalListenEnabled] = useState(() => readLocalListenPreference());
  const [interceptedScreenStream, setInterceptedScreenStream] = useState<MediaStream | null>(null);

  const monitorEnabledRef = useRef(false);
  const localListenRef = useRef(localListenEnabled);
  localListenRef.current = localListenEnabled;

  const initAudio = useCallback(() => {
    const engine = getEngine();
    try {
      const stream = engine.initialize();
      setCombinedStreamState(stream);
      // Local sound is on by default so the studio is never silent on a
      // phone; the stored preference survives a reload.
      engine.setLocalListenEnabled(localListenRef.current);
      // initAudio is always called from a user gesture or on mount; a
      // context created before any gesture starts suspended and feeds
      // silence until it is resumed, so always attempt a resume here.
      void engine.resume();
      console.log('🔈 Audio Pipeline Initialized (interactive latency mode)');
    } catch (e) {
      console.warn('[audio] AudioContext unavailable — program audio will be silent', e);
    }
  }, [getEngine]);

  // Auto-initialize on studio load so combinedStream is ready for the
  // broadcast / recording pre-flight checks. The context stays suspended
  // until the first gesture resumes it (see the gesture listeners below).
  useEffect(() => {
    initAudio();
  }, [initAudio]);

  // Resume explicitly on user gesture: a context created on load is
  // suspended by the browser, and nothing else in the studio resumes it.
  useEffect(() => {
    const resume = () => {
      const engine = engineRef.current;
      if (engine?.initialized) void engine.resume();
    };
    window.addEventListener('pointerdown', resume);
    window.addEventListener('keydown', resume);
    return () => {
      window.removeEventListener('pointerdown', resume);
      window.removeEventListener('keydown', resume);
    };
  }, []);

  // ── source resolution (registry is the source of truth) ───────────────

  // A dedicated microphone acquired through the registry wins over the
  // camera's built-in mic; otherwise the camera stream's audio is the mic.
  const resolveMicStream = useCallback((): MediaStream | null => {
    for (const entry of sourceRegistry.listSources('microphone')) {
      const live = sourceRegistry.getLiveStream(entry.id);
      if (live && live.getAudioTracks().length > 0) return live;
    }
    return micStream;
  }, [micStream]);

  // Screen audio: the prop stream first, then the registry's live screen
  // share, then the getDisplayMedia interception fallback below.
  const resolveScreenStream = useCallback((): MediaStream | null => {
    if (screenStream && screenStream.getAudioTracks().length > 0) return screenStream;
    const registered = sourceRegistry.getLiveStream(SCREEN_SOURCE_ID);
    if (registered && registered.getAudioTracks().length > 0) return registered;
    if (interceptedScreenStream && interceptedScreenStream.getAudioTracks().length > 0) {
      return interceptedScreenStream;
    }
    return null;
  }, [screenStream, interceptedScreenStream]);

  const offStageAvatarKey = (offStageAvatarIds ?? []).slice().sort().join('|');
  const avatarIdKey = (avatarStreams ?? []).map((a) => a.id).sort().join('|');

  // Attach every active source; detach whatever disappeared. The engine
  // dedupes by stream/element identity, so re-renders are cheap no-ops.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine?.initialized) return;

    const mic = resolveMicStream();
    if (mic) engine.attachStream('mic', mic, 'mic', { name: 'Microphone' });
    else engine.detach('mic');

    const screen = resolveScreenStream();
    if (screen) engine.attachStream('screen', screen, 'screen', { name: 'Screen Share' });
    else engine.detach('screen');

    if (musicElement) engine.attachElement('music', musicElement, 'music', { name: 'Music / SFX' });
    else engine.detach('music');

    if (videoElement) {
      engine.attachElement('video', videoElement, 'video', { name: 'Program Video' });
    } else {
      engine.detach('video');
    }

    // Scene videos: the compositor draws these elements muted; their audio
    // only reaches the audience through the mixer. Detach videos that
    // left the active scene so a stale element never keeps playing.
    const wantedSceneIds = new Set<string>();
    for (const el of sceneVideoElements ?? []) {
      const key = el.currentSrc || el.src || 'unknown';
      const id = `scene-video:${key}`;
      wantedSceneIds.add(id);
      engine.attachElement(id, el, 'scene-video', { name: 'Scene Video' });
    }
    for (const ch of engine.listChannels()) {
      if (ch.kind === 'scene-video' && !wantedSceneIds.has(ch.id)) engine.detach(ch.id);
    }

    // Guests: each connected guest is its own channel so it can be
    // metered and muted independently. A guest who leaves is detached.
    const wantedGuestIds = new Set<string>();
    for (const g of guestStreams ?? []) {
      const id = `guest:${g.id}`;
      wantedGuestIds.add(id);
      engine.attachStream(id, g.stream, 'guest', { name: g.displayName ?? 'Guest' });
    }
    for (const ch of engine.listChannels()) {
      if (ch.kind === 'guest' && !wantedGuestIds.has(ch.id)) engine.detach(ch.id);
    }

    // Virtual anchors (Phase 6, item 23): same rule as guests — one
    // channel per avatar (`avatar:<personaId>`) so each anchor can be
    // metered, faded and muted independently. An avatar that disconnects
    // is detached; its scene source then draws nothing that frame.
    const wantedAvatarIds = new Set<string>();
    const offStageAvatars = new Set(offStageAvatarKey ? offStageAvatarKey.split('|') : []);
    for (const a of avatarStreams ?? []) {
      const id = `avatar:${a.id}`;
      wantedAvatarIds.add(id);
      engine.attachStream(id, a.stream, 'avatar', {
        name: a.displayName ?? 'Avatar',
        // An anchor who is connected but not in the program scene stays
        // out of the broadcast while still being metered and audible.
        onProgram: !offStageAvatars.has(a.id),
      });
    }
    for (const ch of engine.listChannels()) {
      if (ch.kind === 'avatar' && !wantedAvatarIds.has(ch.id)) engine.detach(ch.id);
    }

    // Only publish when the channel set actually changed. The caller may
    // pass fresh arrays each render; without this guard the state update
    // would re-run this effect forever.
    setChannels((prev) => {
      const next = engine.listChannels();
      const same =
        prev.length === next.length &&
        prev.every((c, i) => c.id === next[i].id && c.kind === next[i].kind);
      return same ? prev : next;
    });
  }, [
    resolveMicStream,
    resolveScreenStream,
    musicElement,
    videoElement,
    sceneVideoElements,
    guestStreams,
    avatarStreams,
    offStageAvatarKey,
    combinedStreamState,
  ]);

  // ── off-stage guests: monitor only, out of the program mix ────────────
  // Keyed on id strings (not the per-render guestStreams array) and only
  // touches state when a channel actually changes, so it cannot loop.
  const offStageKey = (offStageGuestIds ?? []).slice().sort().join('|');
  const guestIdKey = (guestStreams ?? []).map((g) => g.id).sort().join('|');
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine?.initialized) return;
    const offStage = new Set(offStageKey ? offStageKey.split('|') : []);
    let changed = false;
    for (const guestId of guestIdKey ? guestIdKey.split('|') : []) {
      const id = `guest:${guestId}`;
      const want = !offStage.has(guestId);
      const ch = engine.getChannel(id);
      if (!ch || ch.onProgram !== want) {
        engine.setOnProgram(id, want);
        if (ch) changed = true;
      }
    }
    if (changed) setChannels(engine.listChannels());
  }, [offStageKey, guestIdKey, combinedStreamState]);

  // Same rule for virtual anchors: keyed on id strings so it cannot loop.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine?.initialized) return;
    const offStage = new Set(offStageAvatarKey ? offStageAvatarKey.split('|') : []);
    let changed = false;
    for (const avatarId of avatarIdKey ? avatarIdKey.split('|') : []) {
      const id = `avatar:${avatarId}`;
      const want = !offStage.has(avatarId);
      const ch = engine.getChannel(id);
      if (!ch || ch.onProgram !== want) {
        engine.setOnProgram(id, want);
        if (ch) changed = true;
      }
    }
    if (changed) setChannels(engine.listChannels());
  }, [offStageAvatarKey, avatarIdKey, combinedStreamState]);

  // ── per-channel controls (volumes / mute / solo / ducking) ─────────────

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine?.initialized) return;
    engine.setVolume('mic', micVolume);
    engine.setMuted('mic', isMicMuted);
  }, [micVolume, isMicMuted]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine?.initialized) return;
    engine.setVolume('screen', screenVolume);
    engine.setMuted('screen', screenMuted);
    engine.setSolo('screen', screenSolo);
  }, [screenVolume, screenMuted, screenSolo]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine?.initialized) return;
    engine.setVolume('music', musicVolume);
    engine.setMuted('music', musicMuted);
    engine.setSolo('music', musicSolo);
  }, [musicVolume, musicMuted, musicSolo]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine?.initialized) return;
    engine.setVolume('video', videoVolume);
    engine.setMuted('video', videoMuted);
    engine.setSolo('video', videoSolo);
  }, [videoVolume, videoMuted, videoSolo]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine?.initialized) return;
    engine.setDuckingEnabled(duckingEnabled);
  }, [duckingEnabled]);

  // ── meters + ducking loop ──────────────────────────────────────────────

  useEffect(() => {
    const id = window.setInterval(() => {
      const engine = engineRef.current;
      if (!engine?.initialized) return;
      engine.tick();
      const next = engine.getLevels();
      const rounded: AudioLevels = {
        mic: round2(next.channels['mic'] ?? 0),
        screen: round2(next.channels['screen'] ?? 0),
        music: round2(next.channels['music'] ?? 0),
        video: round2(next.channels['video'] ?? 0),
        master: round2(next.master),
      };
      setLevels((prev) => (sameLevels(prev, rounded) ? prev : rounded));
      const nextGuests: Record<string, number> = {};
      const nextAvatars: Record<string, number> = {};
      for (const [channelId, level] of Object.entries(next.channels)) {
        if (channelId.startsWith('guest:')) nextGuests[channelId] = round2(level);
        if (channelId.startsWith('avatar:')) nextAvatars[channelId] = round2(level);
      }
      setGuestLevels((prev) => (sameGuestLevels(prev, nextGuests) ? prev : nextGuests));
      setAvatarLevels((prev) => (sameGuestLevels(prev, nextAvatars) ? prev : nextAvatars));
      const nextScene = round2(
        Object.entries(next.channels)
          .filter(([channelId]) => channelId.startsWith('scene-video:'))
          .reduce((max, [, level]) => Math.max(max, level), 0),
      );
      setSceneVideoLevel((prev) => (prev === nextScene ? prev : nextScene));
      // A source whose track ended detaches itself inside the engine; the
      // sync effect above does not re-run for that, so surface the new
      // channel list here (only when the id set actually changed).
      const nextIds = engine
        .listChannels()
        .map((c) => c.id)
        .join(',');
      setChannels((prev) => {
        const prevIds = prev.map((c) => c.id).join(',');
        return prevIds === nextIds ? prev : engine.listChannels();
      });
    }, 100);
    return () => window.clearInterval(id);
  }, []);

  // ── screen-share interception (fallback) ───────────────────────────────
  //
  // Screen shares started outside the registry (another component calling
  // getDisplayMedia directly) still need their audio mixed. The wrapper
  // captures those streams; the registry path above takes precedence.

  useEffect(() => {
    const mediaDevices = navigator.mediaDevices as MediaDevices & {
      getDisplayMedia?: (...args: unknown[]) => Promise<MediaStream>;
    };
    const original = mediaDevices?.getDisplayMedia;
    if (!original || (original as unknown as { __chatscreamWrapped?: boolean }).__chatscreamWrapped) {
      return;
    }

    const wrapped = async (...args: unknown[]) => {
      const stream = await original.apply(mediaDevices, args as never);
      setInterceptedScreenStream(stream);
      stream.getTracks().forEach((track) => {
        track.addEventListener(
          'ended',
          () => {
            setInterceptedScreenStream((prev) => (prev === stream ? null : prev));
          },
          { once: true },
        );
      });
      return stream;
    };
    (wrapped as unknown as { __chatscreamWrapped?: boolean }).__chatscreamWrapped = true;

    try {
      mediaDevices.getDisplayMedia = wrapped as typeof mediaDevices.getDisplayMedia;
    } catch {
      // Some browsers expose a non-writable method; direct screenStream wiring still works there.
    }

    return () => {
      try {
        if (mediaDevices.getDisplayMedia === wrapped) {
          mediaDevices.getDisplayMedia = original;
        }
      } catch {
        // Best-effort restore.
      }
    };
  }, []);

  // ── headphone monitoring ───────────────────────────────────────────────
  //
  // The monitor is the post-limiter program mix, played through the
  // context destination. It is off by default and must be used with
  // headphones: on speakers it feeds back into the mic. Guests receive no
  // return feed from this engine, so a guest can never hear themselves.

  const toggleAudienceMonitor = useCallback(() => {
    initAudio();
    const engine = engineRef.current;
    if (!engine?.initialized) return;
    void engine.resume();
    const next = !monitorEnabledRef.current;
    monitorEnabledRef.current = next;
    engine.setMonitorEnabled(next);
    setAudienceMonitorEnabled(next);
    window.__chatscreamAudienceMonitorEnabled = next;
    window.dispatchEvent(new CustomEvent('chatscream-audience-monitor', { detail: next }));
  }, [initAudio]);

  /**
   * Local studio sound (speakers). On by default: anchors, guests, music
   * and video are audible without touching the headphone monitor. The mic
   * is excluded so a phone speaker cannot feed back.
   */
  const toggleLocalListen = useCallback(() => {
    initAudio();
    const engine = engineRef.current;
    if (!engine?.initialized) return;
    void engine.resume();
    const next = !localListenRef.current;
    localListenRef.current = next;
    setLocalListenEnabled(next);
    engine.setLocalListenEnabled(next);
    try {
      window.localStorage.setItem(LOCAL_LISTEN_KEY, next ? 'on' : 'off');
    } catch {
      // Private-mode storage failures must not break audio.
    }
  }, [initAudio]);

  useEffect(() => {
    window.__chatscreamToggleAudienceMonitor = toggleAudienceMonitor;
    window.__chatscreamAudienceMonitorEnabled = audienceMonitorEnabled;
    return () => {
      if (window.__chatscreamToggleAudienceMonitor === toggleAudienceMonitor) {
        delete window.__chatscreamToggleAudienceMonitor;
      }
    };
  }, [toggleAudienceMonitor, audienceMonitorEnabled]);

  useEffect(() => {
    return () => {
      const engine = engineRef.current;
      if (engine?.initialized) engine.setMonitorEnabled(false);
      monitorEnabledRef.current = false;
      window.__chatscreamAudienceMonitorEnabled = false;
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  // ── per-guest audio controls (Phase 2, item 9) ─────────────────────────
  // Guests are ordinary mixer channels (`guest:<id>`) — fader, mute and
  // solo go through the same engine calls as mic/music/video, so the
  // studio's AudioMixer drives them and the program mix hears the change.
  // Calls before the guest attaches are harmless: the engine keeps the
  // config and applies it on attach (see AudioMixerEngine).
  const setGuestVolume = useCallback((guestId: string, volume: number) => {
    getEngine().setVolume(`guest:${guestId}`, volume);
  }, [getEngine]);

  const setGuestMuted = useCallback((guestId: string, muted: boolean) => {
    getEngine().setMuted(`guest:${guestId}`, muted);
  }, [getEngine]);

  const setGuestSolo = useCallback((guestId: string, solo: boolean) => {
    getEngine().setSolo(`guest:${guestId}`, solo);
  }, [getEngine]);

  // ── per-avatar audio controls (Phase 6, item 23) ───────────────────────
  // Avatars are ordinary mixer channels (`avatar:<personaId>`) — fader,
  // mute and solo go through the same engine calls as guests, so the
  // studio's AudioMixer drives them and the program mix hears the change.
  // Calls before the avatar attaches are harmless: the engine keeps the
  // config and applies it on attach (see AudioMixerEngine).
  const setAvatarVolume = useCallback((personaId: string, volume: number) => {
    getEngine().setVolume(`avatar:${personaId}`, volume);
  }, [getEngine]);

  const setAvatarMuted = useCallback((personaId: string, muted: boolean) => {
    getEngine().setMuted(`avatar:${personaId}`, muted);
  }, [getEngine]);

  const setAvatarSolo = useCallback((personaId: string, solo: boolean) => {
    getEngine().setSolo(`avatar:${personaId}`, solo);
  }, [getEngine]);

  return {
    initAudio,
    combinedStream: combinedStreamState,
    levels,
    guestLevels,
    avatarLevels,
    sceneVideoLevel,
    channels,
    audienceMonitorEnabled,
    toggleAudienceMonitor,
    localListenEnabled,
    toggleLocalListen,
    setGuestVolume,
    setGuestMuted,
    setGuestSolo,
    setAvatarVolume,
    setAvatarMuted,
    setAvatarSolo,
    /**
     * Attach an external stream (e.g. the soundboard, Phase 3 item 14)
     * as a mixer channel so it rides the master chain. Returns false
     * when the engine is not initialized yet.
     */
    attachExternalStream: (id: string, stream: MediaStream, kind: 'sfx' | 'guest', name?: string) => {
      const engine = engineRef.current;
      if (!engine) return false;
      return engine.attachStream(id, stream, kind, { name: name ?? id });
    },
    detachExternalChannel: (id: string) => {
      engineRef.current?.detach(id, 'manual');
    },
    resumeAudio: () => {
      void engineRef.current?.resume();
    },
  };
};
