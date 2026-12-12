/**
 * AudioMixerEngine — the Web Audio mixing engine for the ChatScream studio
 * (ChatScream Assembly Bible Phase 1, item 3).
 *
 * This is the single place that owns the studio's audio graph. The React
 * hook (hooks/useAudioPipeline.ts) is a thin binding over it; the engine
 * itself is framework-free so it can be unit-tested with a fake
 * AudioContext.
 *
 * Graph (per channel):
 *   source ──► [high-pass, mic only] ──► input ──► analyser ──► fader
 *     ──► mute ──► duck ──► bus
 * Master:
 *   bus ──► master gain ──► compressor ──► limiter ──► master analyser
 *     ──► MediaStreamDestination (the program stream: broadcast + recording)
 *   limiter ──► monitor gain ──► ctx.destination (headphone monitoring)
 * Local listen (always-on studio sound):
 *   duck ──► listen send ──► listen gain ──► ctx.destination
 *   Every channel except the mic reaches the speakers this way, so the
 *   operator hears anchors, guests, music and video without turning on
 *   the headphone monitor. The mic is deliberately excluded: it is the
 *   one source that would feed back through a phone speaker. The listen
 *   sends close automatically whenever the headphone monitor is on, so
 *   nothing is ever heard twice.
 * Off-stage talkback (guest-to-stage feature):
 *   duck ──► program send ──► bus           (gain 1 on stage, 0 off stage)
 *   duck ──► talkback send ──► monitor gain (gain 0 on stage, 1 off stage)
 *   An off-stage channel is silent in the program stream (broadcast and
 *   recording) but still reaches the director's headphone monitor, so the
 *   studio can talk to a guest who is waiting to go on. The two sends are
 *   complementary, so the monitor never hears a channel twice.
 *
 * Why this shape:
 * - Per-channel fader / mute / solo / analyser give every source
 *   independent volume, mute, solo and a real-time meter.
 * - The analyser taps the signal *after* the fader and *before* the mute
 *   gate, so meters show what the channel contributes at its current
 *   volume, while a muted channel is forced to silence downstream.
 * - Music / video / screen channels are ducked while the mic is speaking
 *   (see `tick()`); guests are never ducked — they are speech too.
 * - The master chain is compressor then limiter: the compressor glues the
 *   mix, the limiter is a brick wall at -1 dBFS so the program output can
 *   never clip no matter how hot the sources run.
 * - Noise suppression comes from the capture constraints the source
 *   registry requests (echoCancellation / noiseSuppression /
 *   autoGainControl) plus an 80 Hz high-pass on the mic channel, which
 *   removes rumble and handling noise before it hits the compressor.
 * - Media elements are routed with createMediaElementSource, which moves
 *   their audio into this graph. Once attached, the element no longer
 *   plays to the speakers directly, so its `muted`/`volume` are owned by
 *   the graph (set to unmuted / full on attach, restored on detach).
 *   That is what keeps scene-video audio in sync with its pictures: the
 *   canvas draws the same element the graph hears, on the same clock.
 * - The monitor is the post-limiter mix straight to the context
 *   destination. It is OFF by default and must only be used with
 *   headphones: playing the mix on speakers feeds it back into the mic.
 *   Guests never receive a return feed from this engine, so a guest can
 *   never hear themselves back — if a return feed is ever added it must
 *   be a mix-minus (program minus that guest's own channel).
 */

export const LIMITER_CEILING_DB = -1;

/** Master glue compressor: gentle, always on. */
export const COMPRESSOR_CONFIG = {
  threshold: -18,
  knee: 12,
  ratio: 4,
  attack: 0.003,
  release: 0.25,
} as const;

/** Brick-wall limiter: nothing leaves the mixer above -1 dBFS. */
export const LIMITER_CONFIG = {
  threshold: LIMITER_CEILING_DB,
  knee: 0,
  ratio: 20,
  attack: 0.002,
  release: 0.1,
} as const;

/** Mic RMS above this counts as speech for ducking. */
export const DUCK_THRESHOLD_RMS = 0.08;
/** Music/video fall to 20% of their fader level while someone speaks. */
export const DUCK_DEPTH = 0.2;
/** Mic high-pass corner: removes rumble / handling noise. */
export const MIC_HIGHPASS_HZ = 80;

export type MixerChannelKind = 'mic' | 'screen' | 'music' | 'video' | 'scene-video' | 'guest' | 'avatar' | 'sfx';

/** Channel kinds whose level is ducked while the mic is speaking. */
const DUCKABLE_KINDS: ReadonlySet<MixerChannelKind> = new Set([
  'screen',
  'music',
  'video',
  'scene-video',
]);

export type AudioContextFactory = () => AudioContext;

export interface MixerChannelOptions {
  name?: string;
  volume?: number;
  muted?: boolean;
  solo?: boolean;
  /**
   * False keeps the channel out of the program mix (broadcast + recording)
   * while it still reaches the director's monitor. Defaults to true.
   */
  onProgram?: boolean;
}

export interface MixerChannelState {
  id: string;
  kind: MixerChannelKind;
  name: string;
  volume: number;
  muted: boolean;
  solo: boolean;
  /** False while the channel is held off the program mix (monitor only). */
  onProgram: boolean;
  /** True while the underlying source/element is attached and live. */
  connected: boolean;
  /** Last measured RMS level, 0..1 (updated by getLevels()). */
  level: number;
}

export interface MixerLevels {
  channels: Record<string, number>;
  master: number;
}

export interface AudioMixerEngineOptions {
  createContext?: AudioContextFactory;
  duckingEnabled?: boolean;
  duckThreshold?: number;
  duckDepth?: number;
  masterVolume?: number;
  onChannelDetached?: (id: string, reason: 'ended' | 'manual') => void;
}

interface ChannelNodes {
  id: string;
  kind: MixerChannelKind;
  name: string;
  source: AudioNode;
  filter: BiquadFilterNode | null;
  input: GainNode;
  analyser: AnalyserNode;
  fader: GainNode;
  mute: GainNode;
  duck: GainNode;
  /** duck ──► program bus. 1 on stage, 0 off stage. */
  programSend: GainNode;
  /** duck ──► monitor only. 0 on stage, 1 off stage. */
  talkbackSend: GainNode;
  /** duck ──► local listen bus (speakers, mic excluded). */
  listenSend: GainNode;
  stream: MediaStream | null;
  element: HTMLMediaElement | null;
  prevElementMuted: boolean;
  prevElementVolume: number;
  endedListeners: Array<() => void>;
  config: { volume: number; muted: boolean; solo: boolean; onProgram: boolean };
  level: number;
}

const defaultCreateContext: AudioContextFactory = () => {
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) throw new Error('AudioContext is not available in this browser');
  return new Ctor({ latencyHint: 'interactive' });
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export class AudioMixerEngine {
  private createContext: AudioContextFactory;
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;
  private monitorGain: GainNode | null = null;
  /** Always-on local sound bus (everything except the mic). */
  private listenGain: GainNode | null = null;
  private localListenEnabled = true;
  private channels = new Map<string, ChannelNodes>();
  /** Config set before a channel exists (or while detached) — applied on attach. */
  private pendingConfig = new Map<string, MixerChannelOptions>();
  /** Streams whose tracks ended: never re-attach the same dead stream. */
  private deadStreams = new WeakSet<MediaStream>();
  /** Live streams already feeding a channel, so one stream is never wired twice. */
  private streamOwners = new Map<MediaStream, string>();
  /** Elements already feeding a channel (one MediaElementSource per element). */
  private elementOwners = new Map<HTMLMediaElement, string>();
  private duckingEnabled: boolean;
  private duckThreshold: number;
  private duckDepth: number;
  private duckLevel = 1;
  private monitorEnabled = false;
  private masterVolume: number;
  private onChannelDetached?: (id: string, reason: 'ended' | 'manual') => void;
  private meterScratch = new Uint8Array(512);

  constructor(options: AudioMixerEngineOptions = {}) {
    this.createContext = options.createContext ?? defaultCreateContext;
    this.duckingEnabled = options.duckingEnabled ?? true;
    this.duckThreshold = options.duckThreshold ?? DUCK_THRESHOLD_RMS;
    this.duckDepth = options.duckDepth ?? DUCK_DEPTH;
    this.masterVolume = options.masterVolume ?? 1;
    this.onChannelDetached = options.onChannelDetached;
  }

  get initialized(): boolean {
    return this.ctx !== null;
  }

  get contextState(): AudioContextState | 'uninitialized' {
    return this.ctx ? this.ctx.state : 'uninitialized';
  }

  isDuckingEnabled(): boolean {
    return this.duckingEnabled;
  }

  isMonitorEnabled(): boolean {
    return this.monitorEnabled;
  }

  /** Current duck multiplier (1 = full level, DUCK_DEPTH = fully ducked). */
  getDuckLevel(): number {
    return this.duckLevel;
  }

  /**
   * Build the graph. Safe to call repeatedly — the second call just resumes
   * the existing context and returns the same program stream.
   */
  initialize(): MediaStream {
    if (this.ctx && this.dest) {
      void this.resume();
      return this.dest.stream;
    }
    const ctx = this.createContext();
    this.ctx = ctx;

    this.bus = ctx.createGain();
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.masterVolume;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = COMPRESSOR_CONFIG.threshold;
    this.compressor.knee.value = COMPRESSOR_CONFIG.knee;
    this.compressor.ratio.value = COMPRESSOR_CONFIG.ratio;
    this.compressor.attack.value = COMPRESSOR_CONFIG.attack;
    this.compressor.release.value = COMPRESSOR_CONFIG.release;

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = LIMITER_CONFIG.threshold;
    this.limiter.knee.value = LIMITER_CONFIG.knee;
    this.limiter.ratio.value = LIMITER_CONFIG.ratio;
    this.limiter.attack.value = LIMITER_CONFIG.attack;
    this.limiter.release.value = LIMITER_CONFIG.release;

    this.masterAnalyser = ctx.createAnalyser();
    this.masterAnalyser.fftSize = 512;

    this.dest = ctx.createMediaStreamDestination();

    // Headphone monitor: post-limiter mix, off until explicitly enabled.
    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = this.monitorEnabled ? 1 : 0;
    this.monitorGain.connect(ctx.destination);

    // Local listen: the sound the operator hears in the room. Separate
    // from the headphone monitor so the studio is never silent by default.
    this.listenGain = ctx.createGain();
    this.listenGain.gain.value = this.localListenEnabled ? 1 : 0;
    this.listenGain.connect(ctx.destination);

    this.bus.connect(this.masterGain);
    this.masterGain.connect(this.compressor);
    this.compressor.connect(this.limiter);
    this.limiter.connect(this.masterAnalyser);
    this.masterAnalyser.connect(this.dest);
    this.limiter.connect(this.monitorGain);

    // Re-apply any config set before init, and re-attach nothing: channels
    // are attached by the caller after initialize().
    for (const [id, config] of this.pendingConfig) this.applyConfig(id, config);
    // A context created before any user gesture starts suspended and feeds
    // silence; resume whenever the browser allows it.
    void this.resume();
    return this.dest.stream;
  }

  /**
   * Resume a suspended context. Browsers start AudioContexts suspended
   * until a user gesture; call this from every gesture handler that
   * touches audio (the hook also wires pointerdown/keydown globally).
   */
  async resume(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch (e) {
        console.warn('[audioMixer] AudioContext resume failed', e);
      }
    }
  }

  /** The mixed program stream — this is what broadcast and recording consume. */
  getProgramStream(): MediaStream | null {
    return this.dest ? this.dest.stream : null;
  }

  // ── channels ───────────────────────────────────────────────────────────

  /**
   * Attach a MediaStream as a channel. Returns false when the stream has
   * no audio tracks, is already attached under another id, or already
   * ended (a dead stream is never re-attached).
   */
  attachStream(
    id: string,
    stream: MediaStream,
    kind: MixerChannelKind,
    options: MixerChannelOptions = {},
  ): boolean {
    if (!this.ctx || !this.bus) return false;
    if (this.deadStreams.has(stream)) return false;
    if (!stream.getAudioTracks || stream.getAudioTracks().length === 0) return false;
    const owner = this.streamOwners.get(stream);
    if (owner && owner !== id) {
      console.warn(`[audioMixer] Stream already attached as ${owner}; refusing ${id}`);
      return false;
    }
    const existing = this.channels.get(id);
    if (existing) {
      if (existing.stream === stream) return true; // already attached, no-op
      this.detach(id, 'manual');
    }
    let source: MediaStreamAudioSourceNode;
    try {
      source = this.ctx.createMediaStreamSource(stream);
    } catch (e) {
      console.warn(`[audioMixer] Could not attach stream ${id}`, e);
      return false;
    }
    const nodes = this.buildChannel(id, kind, source, options);
    nodes.stream = stream;
    this.streamOwners.set(stream, id);

    // A track ending (device unplugged, screen share stopped, guest left)
    // detaches the channel instead of leaving a dead node in the graph.
    const onEnded = () => {
      this.deadStreams.add(stream);
      this.detach(id, 'ended');
    };
    const listeners: Array<() => void> = [];
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', onEnded, { once: true });
      listeners.push(() => track.removeEventListener('ended', onEnded));
    }
    nodes.endedListeners = listeners;
    return true;
  }

  /**
   * Attach a media element as a channel. The element's own volume/mute
   * are taken over by the graph (set to full/unmuted) and restored on
   * detach. Returns false when the element is already attached elsewhere.
   */
  attachElement(
    id: string,
    element: HTMLMediaElement,
    kind: MixerChannelKind,
    options: MixerChannelOptions = {},
  ): boolean {
    if (!this.ctx || !this.bus) return false;
    const owner = this.elementOwners.get(element);
    if (owner && owner !== id) {
      console.warn(`[audioMixer] Element already attached as ${owner}; refusing ${id}`);
      return false;
    }
    const existing = this.channels.get(id);
    if (existing) {
      if (existing.element === element) return true; // already attached, no-op
      this.detach(id, 'manual');
    }
    let source: MediaElementAudioSourceNode;
    try {
      source = this.ctx.createMediaElementSource(element);
    } catch (e) {
      console.warn(`[audioMixer] Could not attach element ${id}`, e);
      return false;
    }
    const nodes = this.buildChannel(id, kind, source, options);
    nodes.element = element;
    nodes.prevElementMuted = element.muted;
    nodes.prevElementVolume = element.volume;
    // The graph owns the level now; the element must not also play to the
    // speakers (which would double the audio) or attenuate the graph input.
    element.muted = false;
    element.volume = 1;
    this.elementOwners.set(element, id);
    return true;
  }

  /** Detach a channel and disconnect its nodes. Restores element state. */
  detach(id: string, reason: 'ended' | 'manual' = 'manual'): boolean {
    const nodes = this.channels.get(id);
    if (!nodes) return false;
    this.channels.delete(id);
    for (const remove of nodes.endedListeners) {
      try {
        remove();
      } catch {
        // Listener removal is best-effort.
      }
    }
    try {
      nodes.source.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      nodes.duck.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      nodes.programSend.disconnect();
      nodes.talkbackSend.disconnect();
      nodes.listenSend.disconnect();
    } catch {
      // Already disconnected.
    }
    if (nodes.stream) this.streamOwners.delete(nodes.stream);
    if (nodes.element) {
      this.elementOwners.delete(nodes.element);
      nodes.element.muted = nodes.prevElementMuted;
      nodes.element.volume = nodes.prevElementVolume;
    }
    this.applySolo();
    if (reason === 'ended') this.onChannelDetached?.(id, reason);
    return true;
  }

  listChannels(): MixerChannelState[] {
    return [...this.channels.values()].map((n) => ({
      id: n.id,
      kind: n.kind,
      name: n.name,
      volume: n.config.volume,
      muted: n.config.muted,
      solo: n.config.solo,
      onProgram: n.config.onProgram,
      connected: true,
      level: n.level,
    }));
  }

  getChannel(id: string): MixerChannelState | null {
    const n = this.channels.get(id);
    if (!n) return null;
    return {
      id: n.id,
      kind: n.kind,
      name: n.name,
      volume: n.config.volume,
      muted: n.config.muted,
      solo: n.config.solo,
      onProgram: n.config.onProgram,
      connected: true,
      level: n.level,
    };
  }

  // ── per-channel controls ───────────────────────────────────────────────

  setVolume(id: string, volume: number): void {
    const config = { ...this.pendingConfig.get(id), volume: clamp01(volume) };
    this.pendingConfig.set(id, config);
    this.applyConfig(id, config);
  }

  setMuted(id: string, muted: boolean): void {
    const config = { ...this.pendingConfig.get(id), muted };
    this.pendingConfig.set(id, config);
    this.applyConfig(id, config);
    this.applySolo();
  }

  setSolo(id: string, solo: boolean): void {
    const config = { ...this.pendingConfig.get(id), solo };
    this.pendingConfig.set(id, config);
    this.applyConfig(id, config);
    this.applySolo();
  }

  /**
   * Hold a channel off the program mix (false) or put it back (true). An
   * off-program channel still feeds the director's headphone monitor.
   */
  setOnProgram(id: string, onProgram: boolean): void {
    const config = { ...this.pendingConfig.get(id), onProgram };
    this.pendingConfig.set(id, config);
    this.applyConfig(id, config);
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = clamp01(volume);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.02);
    }
  }

  setDuckingEnabled(enabled: boolean): void {
    this.duckingEnabled = enabled;
    if (!enabled) {
      this.duckLevel = 1;
      this.applyDuckLevel();
    }
  }

  /** Headphone monitor on/off. Off by default; use headphones when on. */
  setMonitorEnabled(enabled: boolean): void {
    this.monitorEnabled = enabled;
    if (this.monitorGain && this.ctx) {
      this.monitorGain.gain.setTargetAtTime(enabled ? 1 : 0, this.ctx.currentTime, 0.02);
    }
    // The monitor already carries every channel; closing the listen sends
    // keeps a channel from being heard twice.
    this.applyListenRouting();
  }

  /** Local studio sound (speakers) on/off. On by default. */
  setLocalListenEnabled(enabled: boolean): void {
    this.localListenEnabled = enabled;
    if (this.listenGain && this.ctx) {
      this.listenGain.gain.setTargetAtTime(enabled ? 1 : 0, this.ctx.currentTime, 0.02);
    }
    this.applyListenRouting();
  }

  isLocalListenEnabled(): boolean {
    return this.localListenEnabled;
  }

  // ── meters + ducking ───────────────────────────────────────────────────

  /**
   * One tick of the meter/ducking loop (the hook runs this ~10x/second).
   * Reads the mic level; while speech is present the duckable channels
   * ride down toward DUCK_DEPTH, and ease back when speech stops.
   */
  tick(): void {
    if (!this.ctx) return;
    const mic = this.channels.get('mic');
    const micSpeaking =
      this.duckingEnabled &&
      !!mic &&
      !mic.config.muted &&
      this.analyserRms(mic.analyser) > this.duckThreshold;
    const target = micSpeaking ? this.duckDepth : 1;
    // Fast attack, slow release: speech ducks the music almost at once,
    // and the music fades back in over about a second.
    const step = target < this.duckLevel ? 0.55 : 0.12;
    this.duckLevel += (target - this.duckLevel) * step;
    if (Math.abs(this.duckLevel - target) < 0.005) this.duckLevel = target;
    this.applyDuckLevel();
  }

  /** RMS levels for every channel plus the post-limiter master. */
  getLevels(): MixerLevels {
    const channels: Record<string, number> = {};
    for (const [id, nodes] of this.channels) {
      const level = this.analyserRms(nodes.analyser);
      nodes.level = level;
      channels[id] = level;
    }
    return {
      channels,
      master: this.masterAnalyser ? this.analyserRms(this.masterAnalyser) : 0,
    };
  }

  /** Disconnect everything and close the context. */
  dispose(): void {
    for (const id of [...this.channels.keys()]) this.detach(id, 'manual');
    try {
      this.bus?.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      this.monitorGain?.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      this.listenGain?.disconnect();
    } catch {
      // Already disconnected.
    }
    const ctx = this.ctx;
    this.ctx = null;
    this.bus = null;
    this.masterGain = null;
    this.compressor = null;
    this.limiter = null;
    this.masterAnalyser = null;
    this.dest = null;
    this.monitorGain = null;
    this.listenGain = null;
    this.duckLevel = 1;
    if (ctx) {
      try {
        void ctx.close();
      } catch {
        // Closing is best-effort.
      }
    }
  }

  // ── internals ──────────────────────────────────────────────────────────

  private buildChannel(
    id: string,
    kind: MixerChannelKind,
    source: AudioNode,
    options: MixerChannelOptions,
  ): ChannelNodes {
    const ctx = this.ctx as AudioContext;
    const bus = this.bus as GainNode;
    const stored = this.pendingConfig.get(id) ?? {};
    const config = {
      volume: options.volume ?? stored.volume ?? 1,
      muted: options.muted ?? stored.muted ?? false,
      solo: options.solo ?? stored.solo ?? false,
      onProgram: options.onProgram ?? stored.onProgram ?? true,
    };
    this.pendingConfig.set(id, { ...stored, ...config });

    const input = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    const fader = ctx.createGain();
    const mute = ctx.createGain();
    const duck = ctx.createGain();
    const programSend = ctx.createGain();
    const talkbackSend = ctx.createGain();
    const listenSend = ctx.createGain();
    programSend.gain.value = config.onProgram ? 1 : 0;
    talkbackSend.gain.value = config.onProgram ? 0 : 1;
    listenSend.gain.value = 0;

    let filter: BiquadFilterNode | null = null;
    if (kind === 'mic') {
      filter = ctx.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.value = MIC_HIGHPASS_HZ;
      source.connect(filter);
      filter.connect(input);
    } else {
      source.connect(input);
    }
    input.connect(analyser);
    analyser.connect(fader);
    fader.connect(mute);
    mute.connect(duck);
    duck.connect(programSend);
    programSend.connect(bus);
    duck.connect(talkbackSend);
    if (this.monitorGain) talkbackSend.connect(this.monitorGain);
    duck.connect(listenSend);
    if (this.listenGain) listenSend.connect(this.listenGain);

    const nodes: ChannelNodes = {
      id,
      kind,
      name: options.name ?? stored.name ?? id,
      source,
      filter,
      input,
      analyser,
      fader,
      mute,
      duck,
      programSend,
      talkbackSend,
      listenSend,
      stream: null,
      element: null,
      prevElementMuted: false,
      prevElementVolume: 1,
      endedListeners: [],
      config,
      level: 0,
    };
    this.channels.set(id, nodes);
    this.applyConfig(id, config);
    this.applySolo();
    this.applyDuckLevel();
    this.applyListenRouting();
    return nodes;
  }

  private applyConfig(id: string, config: MixerChannelOptions): void {
    const nodes = this.channels.get(id);
    if (!nodes || !this.ctx) return;
    if (config.volume !== undefined) {
      nodes.config.volume = clamp01(config.volume);
      nodes.fader.gain.setTargetAtTime(nodes.config.volume, this.ctx.currentTime, 0.02);
    }
    if (config.muted !== undefined) nodes.config.muted = config.muted;
    if (config.solo !== undefined) nodes.config.solo = config.solo;
    if (config.onProgram !== undefined) {
      nodes.config.onProgram = config.onProgram;
      nodes.programSend.gain.setTargetAtTime(config.onProgram ? 1 : 0, this.ctx.currentTime, 0.02);
      nodes.talkbackSend.gain.setTargetAtTime(config.onProgram ? 0 : 1, this.ctx.currentTime, 0.02);
    }
    if (config.name !== undefined) nodes.name = config.name;
    this.applySolo();
  }

  /**
   * Solo rule: when any channel is soloed, every non-solo channel is
   * silenced at its mute gate; a muted channel is always silenced.
   */
  private applySolo(): void {
    if (!this.ctx) return;
    const anySolo = [...this.channels.values()].some((n) => n.config.solo);
    for (const nodes of this.channels.values()) {
      const silenced = nodes.config.muted || (anySolo && !nodes.config.solo);
      nodes.mute.gain.setTargetAtTime(silenced ? 0 : 1, this.ctx.currentTime, 0.01);
    }
  }

  /**
   * Local listen routing: every channel except the mic plays to the
   * speakers while the headphone monitor is off. Turning the monitor on
   * closes these sends so a channel is never heard twice.
   */
  private applyListenRouting(): void {
    if (!this.ctx) return;
    const active = this.localListenEnabled && !this.monitorEnabled;
    for (const nodes of this.channels.values()) {
      const on = active && nodes.kind !== 'mic';
      nodes.listenSend.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.02);
    }
  }

  private applyDuckLevel(): void {
    if (!this.ctx) return;
    for (const nodes of this.channels.values()) {
      if (!DUCKABLE_KINDS.has(nodes.kind)) continue;
      nodes.duck.gain.setTargetAtTime(this.duckLevel, this.ctx.currentTime, 0.05);
    }
  }

  private analyserRms(analyser: AnalyserNode): number {
    const size = Math.min(analyser.fftSize, this.meterScratch.length);
    const data = this.meterScratch.subarray(0, size);
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < size; i++) {
      const v = (data[i] as number) - 128;
      sum += v * v;
    }
    return clamp01(Math.sqrt(sum / size) / 128);
  }
}
