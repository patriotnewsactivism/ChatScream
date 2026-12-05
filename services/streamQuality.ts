/**
 * Intelligent stream-quality adjustment (ChatScream Assembly Bible
 * Phase 1, item 5).
 *
 * This module connects the two systems the docx found already in the repo
 * — hooks/useResourceGuard.ts (frame rate + memory pressure) and the
 * bitrate-adaptation idea in services/bitrateAdaptation.ts — to the actual
 * production engine (services/compositor + services/destinationRouter).
 *
 * Two facts verified against the live code before this was written:
 * - BitrateAdaptationEngine exists but is imported NOWHERE: it was dead
 *   code that never drove anything, and its profiles (480p30/720p30/
 *   1080p30/1080p60 in kbps, no 360p tier) do not match the docx table.
 *   It is left alone; this controller replaces it as the live path.
 * - StreamHealthMonitor also exists unwired (autoAdjustBitrate: true in
 *   its default config, but nothing instantiates it). Same story.
 * - The broadcast MediaRecorder (DestinationRouter.startRecording) was
 *   created with NO videoBitsPerSecond, so the encoder always ran at the
 *   browser default no matter what profile the compositor rendered at.
 *
 * Quality profiles (docx item 5 starting profiles, subject to destination
 * requirements — no per-destination bitrate constraint exists in this
 * codebase, and all five profiles sit inside the ranges YouTube/Twitch/
 * Facebook accept, so none is enforced here). Each profile maps onto an
 * Item 2 compositor profile (resolution + frame rate) and carries the
 * target video bitrate the encoder is restarted with.
 */
import type { OutputProfileId } from './compositor/profiles';

export type QualityProfileId = 'emergency' | 'low' | 'mobile' | 'professional' | 'high';

export interface QualityProfile {
  id: QualityProfileId;
  /** Director-facing label (docx profile names). */
  label: string;
  /** Item 2 compositor profile this quality renders at. */
  compositorProfile: OutputProfileId;
  frameRate: number;
  /** Target video bitrate the encoder is (re)started with, bps. */
  videoBitrateBps: number;
}

export const QUALITY_PROFILES: Record<QualityProfileId, QualityProfile> = {
  emergency: {
    id: 'emergency',
    label: 'Emergency',
    compositorProfile: '360p',
    frameRate: 24,
    videoBitrateBps: 600_000,
  },
  low: {
    id: 'low',
    label: 'Low bandwidth',
    compositorProfile: '480p',
    frameRate: 30,
    videoBitrateBps: 1_200_000,
  },
  mobile: {
    id: 'mobile',
    label: 'Mobile standard',
    compositorProfile: '720p',
    frameRate: 30,
    videoBitrateBps: 2_500_000,
  },
  professional: {
    id: 'professional',
    label: 'Professional',
    compositorProfile: '1080p',
    frameRate: 30,
    videoBitrateBps: 5_000_000,
  },
  high: {
    id: 'high',
    label: 'High performance',
    compositorProfile: '1080p',
    frameRate: 60,
    videoBitrateBps: 8_000_000,
  },
};

/** Lowest-to-highest quality order; index is the level the controller moves on. */
export const QUALITY_ORDER: QualityProfileId[] = [
  'emergency',
  'low',
  'mobile',
  'professional',
  'high',
];

export const DEFAULT_QUALITY_PROFILE_ID: QualityProfileId = 'mobile';

/** Manual resolution cycle (App.tsx) maps onto these quality profiles. */
export function qualityProfileForResolution(
  resolution: OutputProfileId,
): QualityProfileId {
  switch (resolution) {
    case '360p':
      return 'emergency';
    case '480p':
      return 'low';
    case '720p':
      return 'mobile';
    case '1080p':
      return 'professional';
    case 'portrait1080':
      return 'professional';
  }
}

/** The measured signal that forced a quality change (shown in the UI). */
export type QualitySignal =
  | 'throughput'
  | 'encoder'
  | 'dropped-frames'
  | 'queue-depth'
  | 'device-pressure'
  | 'recovered'
  | 'manual';

export type QualityDirection = 'up' | 'down' | 'manual';

export interface QualityChange {
  previous: QualityProfile;
  profile: QualityProfile;
  direction: QualityDirection;
  /** The single signal that drove the decision. */
  signal: QualitySignal;
  /** Human-readable reason for the director UI. */
  reason: string;
  /** Wall-clock ms of the change. */
  at: number;
}

/**
 * One evaluation's worth of measured signals. Every field has a live
 * source in App.tsx; nothing here is estimated from a config file:
 * - throughputKbps: relay-reported received bitrate (DestinationRouter
 *   'stats' messages, every 2 s). Undefined until the first report.
 * - encoderFrameMs: ProgramRenderer avg draw time (getStats()).
 * - droppedFrames: ResourceGuard rAF jank count over its last window.
 * - queueBytes: router pending chunks + WebSocket bufferedAmount.
 * - droppedChunksDelta: router chunks dropped under backpressure since
 *   the last evaluation.
 * - memoryPressure / level / fps: ResourceGuard snapshot.
 */
export interface QualitySignals {
  throughputKbps?: number;
  encoderFrameMs?: number;
  droppedFrames: number;
  queueBytes: number;
  droppedChunksDelta: number;
  memoryPressure: number;
  level: 'green' | 'yellow' | 'red';
  fps: number;
}

/**
 * Hysteresis thresholds. A step-down needs DOWN_CONFIRMATIONS consecutive
 * evaluations demanding a lower level; a step-up needs UP_CONFIRMATIONS
 * consecutive evaluations where the next level is fully sustainable AND
 * MIN_DWELL_MS since the last change. Down is fast, up is slow — that is
 * what stops the profile flapping on a marginal connection.
 */
export const QUALITY_THRESHOLDS = {
  /** A profile is sustainable only when throughput covers its bitrate with this headroom. */
  throughputHeadroom: 0.85,
  /** Step-up wants more headroom than mere sustainability. */
  stepUpThroughputHeadroom: 1.25,
  /** Step-up wants the socket queue drained below this. */
  queueLowBytes: 1 * 1024 * 1024,
  /** Queue above this forces a step down. */
  queueHighBytes: 4 * 1024 * 1024,
  /** Dropped frames in one guard window above this forces a step down. */
  droppedFramesHigh: 10,
  /** Dropped frames allowed when considering a step up. */
  droppedFramesLow: 2,
  /** Memory pressure above this caps quality at Low; above RED caps at Emergency. */
  memoryYellow: 0.65,
  memoryRed: 0.85,
  /** Step-up wants memory pressure below this. */
  memoryLow: 0.5,
  /** fps below this caps at Low; below FPS_RED caps at Emergency. */
  fpsYellow: 25,
  fpsRed: 20,
  /** Consecutive bad evaluations before stepping down. */
  downConfirmations: 2,
  /** Consecutive good evaluations before stepping up. */
  upConfirmations: 3,
  /** Minimum ms at one level before any step up. */
  minDwellMs: 30_000,
} as const;

export interface StreamQualityControllerOptions {
  initialProfile?: QualityProfileId;
  /** Clock, injectable for tests. Defaults to Date.now. */
  now?: () => number;
  thresholds?: Partial<typeof QUALITY_THRESHOLDS>;
}

export class StreamQualityController {
  private currentIndex: number;
  private thresholds: typeof QUALITY_THRESHOLDS;
  private now: () => number;
  private downStreak = 0;
  private upStreak = 0;
  private lastChangeAt: number;
  private _lastChange: QualityChange | null = null;

  constructor(options: StreamQualityControllerOptions = {}) {
    this.currentIndex = Math.max(
      0,
      QUALITY_ORDER.indexOf(options.initialProfile ?? DEFAULT_QUALITY_PROFILE_ID),
    );
    this.thresholds = { ...QUALITY_THRESHOLDS, ...options.thresholds };
    this.now = options.now ?? Date.now;
    // Start "settled": a fresh controller may step up as soon as the
    // recovery evidence is in, instead of waiting out a dwell it never earned.
    this.lastChangeAt = this.now() - this.thresholds.minDwellMs;
  }

  get current(): QualityProfile {
    return QUALITY_PROFILES[QUALITY_ORDER[this.currentIndex]];
  }

  get lastChange(): QualityChange | null {
    return this._lastChange;
  }

  /** Highest level the absolute signals (throughput / device) sustain. */
  private absoluteCap(signals: QualitySignals): { cap: number; signal: QualitySignal } {
    let cap = QUALITY_ORDER.length - 1;
    let signal: QualitySignal = 'throughput';

    // Device pressure first: it outranks the network, and it is the
    // signal the ResourceGuard already measures.
    if (signals.level === 'red' || signals.memoryPressure > this.thresholds.memoryRed) {
      return {
        cap: 0,
        signal: 'device-pressure',
      };
    }
    if (signals.fps < this.thresholds.fpsRed) {
      return { cap: 0, signal: 'device-pressure' };
    }
    if (signals.level === 'yellow' || signals.memoryPressure > this.thresholds.memoryYellow) {
      cap = 1;
      signal = 'device-pressure';
    } else if (signals.fps < this.thresholds.fpsYellow) {
      cap = 1;
      signal = 'device-pressure';
    }

    // Upload throughput: the highest profile whose bitrate fits in the
    // measured throughput with headroom for audio + overhead.
    if (signals.throughputKbps !== undefined) {
      let throughputCap = 0;
      for (let i = 0; i < QUALITY_ORDER.length; i++) {
        const bitrateKbps = QUALITY_PROFILES[QUALITY_ORDER[i]].videoBitrateBps / 1000;
        if (signals.throughputKbps * this.thresholds.throughputHeadroom >= bitrateKbps) {
          throughputCap = i;
        }
      }
      if (throughputCap < cap) {
        cap = throughputCap;
        signal = 'throughput';
      }
    }

    return { cap, signal };
  }

  /** Whether a relative signal (encoder / queue / drops) demands a step down from here. */
  private relativeStepDown(signals: QualitySignals): QualitySignal | null {
    const frameBudgetMs = 1000 / this.current.frameRate;
    if (
      signals.encoderFrameMs !== undefined &&
      signals.encoderFrameMs > frameBudgetMs
    ) {
      return 'encoder';
    }
    if (signals.droppedFrames > this.thresholds.droppedFramesHigh) {
      return 'dropped-frames';
    }
    if (
      signals.queueBytes > this.thresholds.queueHighBytes ||
      signals.droppedChunksDelta > 0
    ) {
      return 'queue-depth';
    }
    return null;
  }

  /** Whether the next level up is fully sustainable right now. */
  private nextLevelSustainable(signals: QualitySignals): boolean {
    const next = QUALITY_PROFILES[QUALITY_ORDER[this.currentIndex + 1]];
    if (!next) return false;
    if (
      signals.throughputKbps !== undefined &&
      signals.throughputKbps <
        (next.videoBitrateBps / 1000) * this.thresholds.stepUpThroughputHeadroom
    ) {
      return false;
    }
    if (signals.level !== 'green' || signals.memoryPressure >= this.thresholds.memoryLow) {
      return false;
    }
    if (signals.fps < next.frameRate - 5) return false;
    if (signals.queueBytes > this.thresholds.queueLowBytes) return false;
    if (signals.droppedChunksDelta > 0) return false;
    if (signals.droppedFrames > this.thresholds.droppedFramesLow) return false;
    if (
      signals.encoderFrameMs !== undefined &&
      signals.encoderFrameMs > 1000 / next.frameRate
    ) {
      return false;
    }
    return true;
  }

  private describe(signal: QualitySignal, signals: QualitySignals, target: QualityProfile): string {
    switch (signal) {
      case 'throughput':
        return `Upload ${Math.round(signals.throughputKbps ?? 0)} kbps cannot sustain ${this.current.label} (${Math.round(this.current.videoBitrateBps / 1000)} kbps)`;
      case 'encoder':
        return `Encoder over frame budget (${(signals.encoderFrameMs ?? 0).toFixed(1)} ms avg vs ${(1000 / this.current.frameRate).toFixed(1)} ms at ${this.current.frameRate} fps)`;
      case 'dropped-frames':
        return `${signals.droppedFrames} dropped frames in the last window`;
      case 'queue-depth':
        return signals.droppedChunksDelta > 0
          ? `${signals.droppedChunksDelta} chunk(s) dropped under socket backpressure`
          : `Socket queue at ${Math.round(signals.queueBytes / 1024 / 1024)} MB`;
      case 'device-pressure':
        return signals.level === 'red'
          ? 'Device under critical pressure (red)'
          : `Device under pressure (${signals.level}, memory ${(signals.memoryPressure * 100).toFixed(0)}%)`;
      case 'recovered':
        return `Conditions recovered — sustainable at ${target.label}`;
      case 'manual':
        return 'Director selected this quality';
    }
  }

  private applyChange(
    nextIndex: number,
    direction: QualityDirection,
    signal: QualitySignal,
    signals: QualitySignals,
  ): QualityChange {
    const previous = this.current;
    this.currentIndex = nextIndex;
    this.downStreak = 0;
    this.upStreak = 0;
    this.lastChangeAt = this.now();
    const change: QualityChange = {
      previous,
      profile: this.current,
      direction,
      signal,
      reason: this.describe(signal, signals, this.current),
      at: this.lastChangeAt,
    };
    this._lastChange = change;
    return change;
  }

  /**
   * Evaluate one tick of measured signals. Returns a change when the
   * hysteresis rules say to move, otherwise null. Step-downs move
   * straight to the demanded level after DOWN_CONFIRMATIONS bad ticks;
   * step-ups move one level at a time after UP_CONFIRMATIONS good ticks
   * plus the dwell.
   */
  evaluate(signals: QualitySignals): QualityChange | null {
    const { cap, signal: absSignal } = this.absoluteCap(signals);
    const relSignal = this.relativeStepDown(signals);
    // Floor at Emergency: already at the bottom, there is nowhere to step to.
    const demanded = Math.max(0, relSignal !== null ? Math.min(cap, this.currentIndex - 1) : cap);

    if (demanded < this.currentIndex) {
      this.upStreak = 0;
      this.downStreak++;
      if (this.downStreak >= this.thresholds.downConfirmations) {
        const signal = demanded < cap ? relSignal! : absSignal;
        return this.applyChange(demanded, 'down', signal, signals);
      }
      return null;
    }

    if (demanded > this.currentIndex) {
      this.downStreak = 0;
      if (!this.nextLevelSustainable(signals)) {
        this.upStreak = 0;
        return null;
      }
      this.upStreak++;
      const dwelled = this.now() - this.lastChangeAt >= this.thresholds.minDwellMs;
      if (this.upStreak >= this.thresholds.upConfirmations && dwelled) {
        return this.applyChange(this.currentIndex + 1, 'up', 'recovered', signals);
      }
      return null;
    }

    // Stable at this level.
    this.downStreak = 0;
    this.upStreak = 0;
    return null;
  }

  /**
   * Director override (manual resolution cycle). Applies immediately —
   * hysteresis gates automatic moves, not the director — and resets the
   * streaks so the next automatic evaluation starts clean.
   */
  setProfile(id: QualityProfileId, signals: QualitySignals): QualityChange | null {
    const index = QUALITY_ORDER.indexOf(id);
    if (index < 0 || index === this.currentIndex) return null;
    const direction: QualityDirection = 'manual';
    return this.applyChange(index, direction, 'manual', signals);
  }
}
