/**
 * AI broadcast producer — suggestion / observation engines
 * (Assembly Bible item 22).
 *
 * Rule/heuristic detectors wired to the real studio systems. Each
 * detector is a pure function over a snapshot of live state, so it is
 * testable without a browser and without a model. A model, when one is
 * configured, refines or replaces these findings through the provider
 * seam (providers.ts) — the detectors are the floor, not the ceiling.
 *
 * Thresholds are named constants so the director can reason about them;
 * they are heuristics, not measurements of a model.
 */
import type { Scene } from '../../types';
import type { AudioLevels } from '../../hooks/useAudioPipeline';
import type { AggregatedMessage } from '../unifiedChat';
import type { Rundown, RundownSnapshot, RundownSegmentType } from '../rundown';
import type { QualitySignals } from '../streamQuality';
import { validateRundown } from '../rundown';
import { searchLibraryItems, type LibraryItemMeta } from '../mediaLibrary';
import type { CoHostFeed } from './coHost';
import type { SuggestionSeverity } from './types';

export interface DetectorFinding {
  actionId: string;
  title: string;
  detail: string;
  confidence: number;
  severity: SuggestionSeverity;
  payload: Record<string, unknown>;
}

const finding = (
  actionId: string,
  title: string,
  detail: string,
  confidence: number,
  severity: SuggestionSeverity,
  payload: Record<string, unknown> = {},
): DetectorFinding => ({ actionId, title, detail, confidence, severity, payload });

// ── 1. AI director ────────────────────────────────────────────────────

/** Seconds of one speaker holding the floor before a cut is worth proposing. */
export const DIRECTOR_CUT_AFTER_SECONDS = 8;
/** Seconds with no active speaker before a BRB cut is proposed. */
export const DIRECTOR_IDLE_CUT_AFTER_SECONDS = 60;

export interface DirectorInput {
  scenes: Scene[];
  activeSceneId: string | null;
  /** Source ids currently speaking (guest cameras, host mic). */
  activeSpeakers: string[];
  secondsSinceCut: number;
  segmentType?: RundownSegmentType | null;
}

export const detectDirectorCut = (input: DirectorInput): DetectorFinding[] => {
  const { scenes, activeSceneId, activeSpeakers, secondsSinceCut } = input;
  const active = scenes.find((s) => s.id === activeSceneId);
  if (!active) return [];

  // A speaking guest whose camera is not in the on-air scene: cut to the
  // scene that shows them.
  if (secondsSinceCut >= DIRECTOR_CUT_AFTER_SECONDS && activeSpeakers.length > 0) {
    const speaker = activeSpeakers[0];
    const activeHasSpeaker = active.sources.some(
      (src) => src.deviceId === speaker || src.id === speaker,
    );
    if (!activeHasSpeaker) {
      const target = scenes.find((s) =>
        s.sources.some((src) => src.deviceId === speaker || src.id === speaker),
      );
      if (target) {
        // The suggestion IS the cut: approving it switches the scene, so
        // it is a sensitive action that goes through the approval queue.
        return [
          finding(
            'director.switch-scene',
            `Cut to ${target.name}`,
            `${speaker} is speaking but is not in the on-air scene.`,
            0.8,
            'info',
            { sceneId: target.id, speaker },
          ),
        ];
      }
    }
  }

  // Dead air on a camera-only scene: offer the BRB scene.
  if (
    secondsSinceCut >= DIRECTOR_IDLE_CUT_AFTER_SECONDS &&
    activeSpeakers.length === 0 &&
    input.segmentType !== 'commercial'
  ) {
    const brb = scenes.find((s) => s.id === 'brb');
    if (brb && activeSceneId !== 'brb') {
      return [
        finding(
          'director.switch-scene',
          'Cut to BRB',
          'No active speaker for over a minute on a live camera scene.',
          0.6,
          'info',
          { sceneId: 'brb', reason: 'idle' },
        ),
      ];
    }
  }

  return [];
};

// ── 2. AI audio engineer ──────────────────────────────────────────────

/** Master level at or above this is clipping (levels are 0..1 RMS). */
export const AUDIO_CLIP_LEVEL = 0.98;
/** Master level at or below this while live is effectively silence. */
export const AUDIO_SILENCE_LEVEL = 0.01;
/** Level gap between two live channels that counts as imbalance. */
export const AUDIO_IMBALANCE_GAP = 0.5;

export interface AudioInput {
  levels: AudioLevels;
  isLive: boolean;
}

export const detectAudioIssues = (input: AudioInput): DetectorFinding[] => {
  const { levels, isLive } = input;
  const out: DetectorFinding[] = [];

  if (levels.master >= AUDIO_CLIP_LEVEL) {
    out.push(
      finding(
        'audio.flag-clipping',
        'Master bus is clipping',
        `Master level ${levels.master.toFixed(2)} is at the clip threshold. Lower the master gain.`,
        0.9,
        'critical',
        { level: levels.master },
      ),
      // The remedy is a separate, sensitive action: it is queued for
      // manual approval and never runs on its own.
      finding(
        'audio.lower-master',
        'Lower master gain to stop clipping',
        `Reduce the master gain from ${levels.master.toFixed(2)} to 0.70.`,
        0.85,
        'critical',
        { level: levels.master, targetGain: 0.7 },
      ),
    );
  }

  if (isLive && levels.master <= AUDIO_SILENCE_LEVEL && levels.mic <= AUDIO_SILENCE_LEVEL) {
    out.push(
      finding(
        'audio.flag-silence',
        'Program audio is silent',
        'The stream is live but the master mix and mic are both silent.',
        0.85,
        'critical',
        { level: levels.master },
      ),
    );
  }

  const liveChannels = (Object.entries(levels) as [string, number][]).filter(
    ([key, level]) => key !== 'master' && level > 0.05,
  );
  if (liveChannels.length >= 2) {
    const sorted = [...liveChannels].sort((a, b) => b[1] - a[1]);
    const gap = sorted[0][1] - sorted[sorted.length - 1][1];
    if (gap >= AUDIO_IMBALANCE_GAP) {
      out.push(
        finding(
          'audio.flag-imbalance',
          `Volume imbalance: ${sorted[0][0]} vs ${sorted[sorted.length - 1][0]}`,
          `${sorted[0][0]} is at ${sorted[0][1].toFixed(2)} while ${sorted[sorted.length - 1][0]} is at ${sorted[sorted.length - 1][1].toFixed(2)}.`,
          0.7,
          'warning',
          { loud: sorted[0][0], quiet: sorted[sorted.length - 1][0], gap },
        ),
      );
    }
  }

  return out;
};

// ── 3. AI moderator ───────────────────────────────────────────────────

/**
 * Abuse / danger patterns. Deliberately narrow: this flags for a human,
 * it never auto-blocks. Spam is item 19's unified-chat filter, not this.
 */
const ABUSE_PATTERNS: { pattern: RegExp; category: string }[] = [
  { pattern: /\b(kys|kill yourself|k1ll yourself)\b/i, category: 'self-harm encouragement' },
  { pattern: /\b(i will|i'll|i'm gonna|im gonna)\s+(kill|murder|shoot|stab)\s+you\b/i, category: 'threat of violence' },
  { pattern: /\byou should (die|kill yourself)\b/i, category: 'threat' },
  { pattern: /\b\d{3}[- ]\d{3}[- ]\d{4}\b/, category: 'possible phone number (doxxing)' },
  { pattern: /\b\d{1,5}\s+[A-Za-z]+\s+(st|street|ave|avenue|rd|road|blvd)\b/i, category: 'possible home address (doxxing)' },
];

export const detectAbusiveChat = (messages: AggregatedMessage[]): DetectorFinding[] => {
  const out: DetectorFinding[] = [];
  for (const message of messages) {
    const content = message.content || '';
    for (const { pattern, category } of ABUSE_PATTERNS) {
      if (pattern.test(content)) {
        const base = {
          messageId: message.id,
          platform: message.platform,
          displayName: message.displayName,
          category,
        };
        out.push(
          finding(
            'moderator.flag-abusive',
            `Abusive chat from ${message.displayName}`,
            `Matched ${category} on ${message.platform}: "${content.slice(0, 80)}"`,
            0.85,
            'critical',
            base,
          ),
          // Hiding is local-only (studio feed) and non-sensitive; blocking
          // a viewer is on-air and is proposed only for threats.
          finding(
            'moderator.hide-message',
            `Hide abusive message from ${message.displayName}`,
            `Remove the flagged message from the studio feed (history is kept).`,
            0.8,
            'critical',
            base,
          ),
        );
        if (category === 'threat of violence' || category === 'threat') {
          out.push(
            finding(
              'moderator.block-user',
              `Block ${message.displayName}`,
              `Threat matched (${category}) — block the viewer from unified chat.`,
              0.8,
              'critical',
              base,
            ),
          );
        }
        break;
      }
    }
  }
  return out;
};

// ── 4. AI assistant ───────────────────────────────────────────────────

export interface AssistantInput {
  libraryItems: LibraryItemMeta[];
  /** Free-text cue from the rundown or the director (segment title, topic). */
  query: string;
  activeSceneId: string | null;
}

export const detectMediaMatches = (input: AssistantInput): DetectorFinding[] => {
  const query = input.query.trim();
  if (!query) return [];
  const matches = searchLibraryItems(input.libraryItems, { query });
  if (matches.length === 0) return [];
  const top = matches[0];
  return [
    finding(
      'assistant.locate-media',
      `Found media for "${query}"`,
      `${matches.length} match${matches.length === 1 ? '' : 'es'} in the library; closest is "${top.name}".`,
      0.75,
      'info',
      { query, matchIds: matches.slice(0, 5).map((m) => m.id), topMatchId: top.id },
    ),
  ];
};

// ── 5. AI news producer ───────────────────────────────────────────────

/** Current segment past 125% of its planned length counts as an overrun. */
export const RUNDOWN_OVERRUN_RATIO = 1.25;

export const detectRundownIssues = (
  rundown: Rundown | null,
  snapshot: RundownSnapshot | null,
): DetectorFinding[] => {
  if (!rundown || !snapshot) return [];
  const out: DetectorFinding[] = [];

  for (const problem of validateRundown(rundown)) {
    out.push(
      finding(
        'news.flag-rundown-issue',
        'Rundown problem',
        problem,
        0.9,
        'warning',
        { rundownId: rundown.id, problem },
      ),
    );
  }

  const current = snapshot.currentSegment;
  if (
    current &&
    current.durationSeconds !== null &&
    snapshot.status === 'running' &&
    snapshot.elapsedMs > current.durationSeconds * 1000 * RUNDOWN_OVERRUN_RATIO
  ) {
    const overrunPayload = {
      rundownId: rundown.id,
      segmentId: current.id,
      elapsedMs: snapshot.elapsedMs,
      plannedSeconds: current.durationSeconds,
    };
    out.push(
      finding(
        'news.flag-rundown-issue',
        `Segment overrun: ${current.title}`,
        `"${current.title}" is ${Math.round(snapshot.elapsedMs / 1000)}s into a ${current.durationSeconds}s slot.`,
        0.85,
        'warning',
        overrunPayload,
      ),
      // The remedy — advancing the live rundown — is sensitive.
      finding(
        'news.advance-segment',
        `Advance past overrun segment: ${current.title}`,
        `Move the live rundown to the next segment.`,
        0.8,
        'warning',
        overrunPayload,
      ),
    );
  }

  return out;
};

// ── 6. AI captioning ──────────────────────────────────────────────────

/** Seconds without a new caption while captions are on before it is stale. */
export const CAPTION_STALE_SECONDS = 30;

export interface CaptionInput {
  captionActive: boolean;
  captionText: string;
  secondsSinceCaption: number;
  isLive: boolean;
}

export const detectCaptionIssues = (input: CaptionInput): DetectorFinding[] => {
  if (!input.isLive) return [];
  if (!input.captionActive) {
    return [
      finding(
        'captioning.suggest-enable',
        'Live captions are off',
        'The stream is live with no caption track running.',
        0.7,
        'info',
        {},
      ),
      finding(
        'captioning.enable-captions',
        'Enable live captions',
        'Start the live caption overlay on the program feed.',
        0.7,
        'info',
        {},
      ),
    ];
  }
  if (input.captionText.trim().length === 0 && input.secondsSinceCaption >= CAPTION_STALE_SECONDS) {
    return [
      finding(
        'captioning.suggest-enable',
        'Captions have gone stale',
        `No caption text for ${input.secondsSinceCaption}s while captions are on.`,
        0.6,
        'warning',
        {},
      ),
    ];
  }
  return [];
};

// ── 7. AI clip editor ─────────────────────────────────────────────────

/** Chat rate above this multiple of baseline marks a highlight moment. */
export const CLIP_CHAT_SPIKE_RATIO = 3;

export interface ClipInput {
  chatRatePerMin: number;
  chatBaselineRatePerMin: number;
  recentScreamCount: number;
  streamElapsedSeconds: number;
  /** Rolling buffer window the clip can be cut from (seconds). */
  bufferSeconds: number;
}

export const detectHighlightMoments = (input: ClipInput): DetectorFinding[] => {
  const out: DetectorFinding[] = [];
  const end = Math.min(input.streamElapsedSeconds, input.bufferSeconds);
  if (end < 5) return out;

  if (
    input.chatBaselineRatePerMin > 0 &&
    input.chatRatePerMin >= input.chatBaselineRatePerMin * CLIP_CHAT_SPIKE_RATIO
  ) {
    const clipPayload = {
      startSeconds: Math.max(0, end - 30),
      endSeconds: end,
      reason: 'chat-spike',
    };
    out.push(
      finding(
        'clips.suggest-highlight',
        'Chat spike — highlight moment',
        `Chat is running at ${input.chatRatePerMin}/min vs a ${input.chatBaselineRatePerMin}/min baseline.`,
        0.75,
        'info',
        clipPayload,
      ),
      finding(
        'clips.export-highlight',
        'Export chat-spike highlight',
        `Export the last 30s from the recording buffer as a clip.`,
        0.75,
        'info',
        clipPayload,
      ),
    );
  }

  if (input.recentScreamCount > 0) {
    const clipPayload = {
      startSeconds: Math.max(0, end - 30),
      endSeconds: end,
      reason: 'scream-surge',
    };
    out.push(
      finding(
        'clips.suggest-highlight',
        'Scream surge — highlight moment',
        `${input.recentScreamCount} scream${input.recentScreamCount === 1 ? '' : 's'} in the last minute.`,
        0.8,
        'info',
        clipPayload,
      ),
      finding(
        'clips.export-highlight',
        'Export scream-surge highlight',
        `Export the last 30s from the recording buffer as a clip.`,
        0.8,
        'info',
        clipPayload,
      ),
    );
  }

  return out;
};

// ── 8. AI quality monitor ─────────────────────────────────────────────

/** fps below this looks like a frozen frame. */
export const QUALITY_FROZEN_FPS = 20;
/** Dropped frames in one guard window above this looks like a freeze. */
export const QUALITY_DROPPED_FRAMES_HIGH = 10;
/** Encoder draw time above this (ms) is overload. */
export const QUALITY_ENCODER_OVERLOAD_MS = 50;

export interface QualityInput {
  signals: QualitySignals | null;
  masterLevel: number;
  isLive: boolean;
}

export const detectQualityIssues = (input: QualityInput): DetectorFinding[] => {
  const { signals, masterLevel, isLive } = input;
  const out: DetectorFinding[] = [];

  if (isLive && masterLevel <= AUDIO_SILENCE_LEVEL) {
    out.push(
      finding(
        'quality.flag-missing-audio',
        'Missing audio on the program feed',
        'The stream is live but the program mix is silent.',
        0.8,
        'critical',
        {},
      ),
    );
  }

  if (!signals) return out;

  if (signals.fps < QUALITY_FROZEN_FPS || signals.droppedFrames > QUALITY_DROPPED_FRAMES_HIGH) {
    const frozenPayload = {
      fps: signals.fps,
      droppedFrames: signals.droppedFrames,
    };
    out.push(
      finding(
        'quality.flag-frozen-frame',
        'Possible frozen frame',
        `fps ${signals.fps}, ${signals.droppedFrames} dropped frames in the last window.`,
        0.75,
        'critical',
        frozenPayload,
      ),
      // The remedy — stepping the profile down — is sensitive.
      finding(
        'quality.step-down-profile',
        'Step down quality profile',
        `Drop one quality level to recover the struggling encoder.`,
        0.7,
        'critical',
        frozenPayload,
      ),
    );
  } else if (
    signals.encoderFrameMs !== undefined &&
    signals.encoderFrameMs > QUALITY_ENCODER_OVERLOAD_MS
  ) {
    out.push(
      finding(
        'quality.flag-frozen-frame',
        'Encoder overload',
        `Encoder draw time ${signals.encoderFrameMs.toFixed(1)}ms risks a frozen frame.`,
        0.65,
        'warning',
        { encoderFrameMs: signals.encoderFrameMs },
      ),
    );
  }

  return out;
};

// ── 9. AI translator ──────────────────────────────────────────────────

export interface TranslatorInput {
  captionText: string;
  targetLanguages: string[];
  activeTracks: string[];
  isLive: boolean;
}

export const detectTranslationNeeds = (input: TranslatorInput): DetectorFinding[] => {
  if (!input.isLive || !input.captionText.trim()) return [];
  const missing = input.targetLanguages.filter((lang) => !input.activeTracks.includes(lang));
  return missing.flatMap((lang) => [
    finding(
      'translator.suggest-track',
      `Translation track missing: ${lang}`,
      `Live captions are running but no ${lang} translation track is active.`,
      0.7,
      'info',
      { language: lang },
    ),
    finding(
      'translator.enable-track',
      `Enable ${lang} translation track`,
      `Start a translated caption track for ${lang}.`,
      0.7,
      'info',
      { language: lang },
    ),
  ]);
};

// ── 10. AI co-host ────────────────────────────────────────────────────

export interface CoHostInput {
  segmentType?: RundownSegmentType | null;
  feeds: CoHostFeed[];
  activeFeedIds: string[];
  isLive: boolean;
}

export const detectCoHostOpportunities = (input: CoHostInput): DetectorFinding[] => {
  if (!input.isLive) return [];
  const standby = input.feeds.filter(
    (f) => f.authorized && f.status === 'standby' && !input.activeFeedIds.includes(f.id),
  );
  if (standby.length === 0) return [];
  // Interviews are the natural co-host slot; other segments only propose
  // when nothing else is live yet.
  if (input.segmentType !== 'interview' && input.activeFeedIds.length > 0) return [];
  const feed = standby[0];
  const coHostPayload = { feedId: feed.id, feedName: feed.name };
  return [
    finding(
      'cohost.suggest-bring-in',
      `Bring in co-host ${feed.name}`,
      input.segmentType === 'interview'
        ? `Interview segment with authorised co-host ${feed.name} on standby.`
        : `Authorised co-host ${feed.name} is on standby.`,
      0.65,
      'info',
      coHostPayload,
    ),
    finding(
      'cohost.bring-in',
      `Bring ${feed.name} on air`,
      `Add the authorised ${feed.kind} feed to the program scene.`,
      0.65,
      'info',
      coHostPayload,
    ),
  ];
};
