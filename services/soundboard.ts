/**
 * Soundboard — preloaded sound effects routed through the master mixer
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools).
 *
 * Effects are synthesized with Web Audio (no audio files to ship or
 * license), and play into a dedicated MediaStreamDestination. The studio
 * attaches that stream to the AudioMixerEngine as a `sfx` channel (see
 * hooks/useAudioPipeline.ts `attachExternalStream`), so effects ride the
 * same master chain — compressor, limiter, program stream — as every
 * other source. The AudioContext factory is injectable so the trigger
 * logic is unit-tested with a fake context.
 */

export type SynthKind =
  | 'airhorn'
  | 'applause'
  | 'drumroll'
  | 'rimshot'
  | 'buzzer'
  | 'cheer'
  | 'siren'
  | 'crickets';

export interface SoundEffectDef {
  id: string;
  name: string;
  description: string;
  synth: SynthKind;
  /** Nominal length of the effect in ms. */
  durationMs: number;
}

export const BUILTIN_SOUND_EFFECTS: SoundEffectDef[] = [
  { id: 'airhorn', name: 'Airhorn', description: 'Classic stadium airhorn blast', synth: 'airhorn', durationMs: 1200 },
  { id: 'applause', name: 'Applause', description: 'Crowd applause swell', synth: 'applause', durationMs: 2500 },
  { id: 'drumroll', name: 'Drumroll', description: 'Snare roll building to a hit', synth: 'drumroll', durationMs: 1800 },
  { id: 'rimshot', name: 'Rimshot', description: 'Ba-dum-tss', synth: 'rimshot', durationMs: 700 },
  { id: 'buzzer', name: 'Buzzer', description: 'Wrong-answer buzzer', synth: 'buzzer', durationMs: 900 },
  { id: 'cheer', name: 'Cheer', description: 'Crowd cheer', synth: 'cheer', durationMs: 2000 },
  { id: 'siren', name: 'Siren', description: 'Two-tone alert siren', synth: 'siren', durationMs: 1600 },
  { id: 'crickets', name: 'Crickets', description: 'Awkward-silence crickets', synth: 'crickets', durationMs: 2000 },
];

export const SOUNDBOARD_CHANNEL_ID = 'soundboard';

export type SoundboardContextFactory = () => AudioContext;

const defaultCreateContext: SoundboardContextFactory = () => {
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) throw new Error('AudioContext is not available in this browser');
  return new Ctor({ latencyHint: 'interactive' });
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export interface SoundboardOptions {
  createContext?: SoundboardContextFactory;
  masterVolume?: number;
}

interface ActiveEffect {
  id: string;
  nodes: AudioNode[];
  stop: () => void;
}

/**
 * The soundboard owns its own AudioContext and a MediaStreamDestination.
 * `initialize()` returns the stream the studio routes into the master
 * mixer; effects play into that destination and nowhere else.
 */
export class Soundboard {
  private createContext: SoundboardContextFactory;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;
  private masterVolume: number;
  private active = new Map<string, ActiveEffect>();
  private playCount = 0;

  constructor(options: SoundboardOptions = {}) {
    this.createContext = options.createContext ?? defaultCreateContext;
    this.masterVolume = options.masterVolume ?? 0.9;
  }

  get initialized(): boolean {
    return this.ctx !== null;
  }

  /** Effects currently sounding, by id. */
  listActive(): string[] {
    return [...this.active.keys()];
  }

  get totalPlays(): number {
    return this.playCount;
  }

  listEffects(): SoundEffectDef[] {
    return [...BUILTIN_SOUND_EFFECTS];
  }

  getEffect(id: string): SoundEffectDef | null {
    return BUILTIN_SOUND_EFFECTS.find((e) => e.id === id) ?? null;
  }

  initialize(): MediaStream {
    if (this.ctx && this.dest) {
      void this.ctx.resume?.();
      return this.dest.stream;
    }
    const ctx = this.createContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.masterVolume;
    this.dest = ctx.createMediaStreamDestination();
    this.master.connect(this.dest);
    void ctx.resume?.();
    return this.dest.stream;
  }

  getStream(): MediaStream | null {
    return this.dest ? this.dest.stream : null;
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = clamp01(volume);
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.02);
    }
  }

  getMasterVolume(): number {
    return this.masterVolume;
  }

  /**
   * Play an effect by id. Returns false for an unknown id or when the
   * board is not initialized. Re-triggering a one-shot effect while it
   * is still sounding restarts it.
   */
  play(id: string, options: { volume?: number } = {}): boolean {
    const def = this.getEffect(id);
    if (!def || !this.ctx || !this.master) return false;
    const existing = this.active.get(id);
    if (existing) {
      existing.stop();
      this.active.delete(id);
    }
    const volume = clamp01(options.volume ?? 1);
    const built = this.buildSynth(def.synth, volume);
    if (!built) return false;
    this.active.set(id, { id, nodes: built.nodes, stop: built.stop });
    // One-shot effects clean themselves up when their envelope ends.
    const timer = setTimeout(() => {
      const current = this.active.get(id);
      if (current && current.stop === built.stop) this.active.delete(id);
    }, def.durationMs + 100);
    // The timer must not keep a test process alive.
    if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
      (timer as unknown as { unref: () => void }).unref();
    }
    this.playCount++;
    return true;
  }

  /** Stop a sounding effect, or all of them when no id is given. */
  stop(id?: string): void {
    if (id) {
      this.active.get(id)?.stop();
      this.active.delete(id);
      return;
    }
    for (const effect of this.active.values()) effect.stop();
    this.active.clear();
  }

  dispose(): void {
    this.stop();
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    this.dest = null;
    if (ctx) {
      try {
        void ctx.close();
      } catch {
        // Closing is best-effort.
      }
    }
  }

  // ── Synths ─────────────────────────────────────────────────────────────

  private noiseBuffer(seconds: number): AudioBuffer {
    const ctx = this.ctx as AudioContext;
    const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  private tone(
    type: OscillatorType,
    frequency: number,
    startAt: number,
    duration: number,
    peak: number,
    nodes: AudioNode[],
  ): void {
    const ctx = this.ctx as AudioContext;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = frequency;
    const gain = ctx.createGain();
    const t0 = ctx.currentTime + startAt;
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(peak, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + duration);
    osc.connect(gain);
    gain.connect(this.master as GainNode);
    osc.start(t0);
    osc.stop(t0 + duration + 0.05);
    nodes.push(osc, gain);
  }

  private noise(
    startAt: number,
    duration: number,
    peak: number,
    filterType: BiquadFilterType,
    filterFreq: number,
    nodes: AudioNode[],
  ): void {
    const ctx = this.ctx as AudioContext;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(duration + 0.1);
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = filterFreq;
    const gain = ctx.createGain();
    const t0 = ctx.currentTime + startAt;
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(peak, t0 + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + duration);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master as GainNode);
    src.start(t0);
    src.stop(t0 + duration + 0.05);
    nodes.push(src, filter, gain);
  }

  private buildSynth(
    kind: SynthKind,
    volume: number,
  ): { nodes: AudioNode[]; stop: () => void } | null {
    if (!this.ctx) return null;
    const nodes: AudioNode[] = [];
    const stop = () => {
      for (const node of nodes) {
        try {
          (node as OscillatorNode).stop?.();
        } catch {
          // Already stopped.
        }
        try {
          node.disconnect();
        } catch {
          // Already disconnected.
        }
      }
    };
    switch (kind) {
      case 'airhorn':
        // Detuned sawtooth chord, the stadium staple.
        this.tone('sawtooth', 233, 0, 1.1, 0.5 * volume, nodes);
        this.tone('sawtooth', 294, 0, 1.1, 0.4 * volume, nodes);
        this.tone('sawtooth', 466, 0, 1.1, 0.25 * volume, nodes);
        break;
      case 'applause':
        this.noise(0, 2.4, 0.5 * volume, 'bandpass', 1200, nodes);
        this.noise(0.15, 2.0, 0.35 * volume, 'highpass', 2000, nodes);
        break;
      case 'drumroll':
        // Sixteenth-note snare hits accelerating into a final hit.
        for (let i = 0; i < 12; i++) {
          this.noise(i * 0.11, 0.09, (0.15 + i * 0.03) * volume, 'bandpass', 1800, nodes);
        }
        this.noise(1.35, 0.4, 0.7 * volume, 'lowpass', 800, nodes);
        this.tone('sine', 120, 1.35, 0.4, 0.6 * volume, nodes);
        break;
      case 'rimshot':
        this.noise(0, 0.06, 0.6 * volume, 'bandpass', 3000, nodes);
        this.tone('sine', 180, 0.35, 0.3, 0.5 * volume, nodes);
        this.noise(0.35, 0.08, 0.5 * volume, 'bandpass', 2500, nodes);
        break;
      case 'buzzer':
        this.tone('square', 110, 0, 0.85, 0.5 * volume, nodes);
        this.tone('square', 116, 0, 0.85, 0.3 * volume, nodes);
        break;
      case 'cheer':
        this.noise(0, 1.9, 0.55 * volume, 'bandpass', 1000, nodes);
        this.noise(0.1, 1.6, 0.4 * volume, 'highpass', 2500, nodes);
        break;
      case 'siren':
        this.tone('sine', 660, 0, 0.7, 0.45 * volume, nodes);
        this.tone('sine', 520, 0.7, 0.7, 0.45 * volume, nodes);
        break;
      case 'crickets':
        for (let i = 0; i < 6; i++) {
          this.tone('sine', 4200, i * 0.32, 0.09, 0.18 * volume, nodes);
          this.tone('sine', 4300, i * 0.32 + 0.12, 0.07, 0.12 * volume, nodes);
        }
        break;
      default:
        return null;
    }
    return { nodes, stop };
  }
}
