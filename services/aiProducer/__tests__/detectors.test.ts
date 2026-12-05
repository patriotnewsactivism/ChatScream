import { describe, it, expect } from 'vitest';
import {
  detectAbusiveChat,
  detectAudioIssues,
  detectCaptionIssues,
  detectCoHostOpportunities,
  detectDirectorCut,
  detectHighlightMoments,
  detectMediaMatches,
  detectQualityIssues,
  detectRundownIssues,
  detectTranslationNeeds,
} from '../detectors';
import { createDefaultNewsRundown } from '../../rundown';
import type { RundownSnapshot } from '../../rundown';
import type { Scene } from '../../../types';
import type { AggregatedMessage } from '../../unifiedChat';
import type { LibraryItemMeta } from '../../mediaLibrary';
import type { CoHostFeed } from '../coHost';

const scene = (id: string, name: string, deviceIds: string[] = []): Scene =>
  ({
    id,
    name,
    transition: { type: 'cut', duration: 0, easing: 'linear' },
    sources: deviceIds.map((deviceId, i) => ({
      id: `src-${id}-${i}`,
      type: 'camera',
      deviceId,
      x: 0,
      y: 0,
      width: 1280,
      height: 720,
      zIndex: 1,
      opacity: 1,
      isVisible: true,
    })),
    createdAt: '',
    updatedAt: '',
  }) as Scene;

const message = (id: string, content: string, displayName = 'viewer'): AggregatedMessage =>
  ({
    id,
    platform: 'youtube',
    displayName,
    content,
    createdAt: new Date(),
  }) as AggregatedMessage;

const meta = (overrides: Partial<LibraryItemMeta> = {}): LibraryItemMeta =>
  ({
    id: 'lib_1',
    name: 'intro-package.mp4',
    type: 'video/mp4',
    size: 1000,
    createdAt: '',
    updatedAt: '',
    folderId: null,
    hash: null,
    duration: 30,
    width: 1280,
    height: 720,
    thumbnail: null,
    trimStart: 0,
    trimEnd: null,
    loop: false,
    playbackRate: 1,
    hasProxy: false,
    proxyType: null,
    tags: ['intro'],
    productions: [],
    cloudUrl: null,
    source: 'local',
    ...overrides,
  }) as LibraryItemMeta;

const feed = (overrides: Partial<CoHostFeed> = {}): CoHostFeed =>
  ({
    id: 'feed-marcus',
    name: 'Marcus',
    kind: 'avatar',
    authorized: true,
    status: 'standby',
    bringIn: () => true,
    remove: () => undefined,
    ...overrides,
  }) as CoHostFeed;

describe('detectors — director', () => {
  const scenes = [
    scene('camera-only', 'Camera Only', ['host-mic']),
    scene('guest-cam', 'Guest Cam', ['guest-1']),
    scene('brb', 'BRB'),
  ];

  it('suggests a cut to the scene holding the active speaker', () => {
    const findings = detectDirectorCut({
      scenes,
      activeSceneId: 'camera-only',
      activeSpeakers: ['guest-1'],
      secondsSinceCut: 10,
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].actionId).toBe('director.switch-scene');
    expect(findings[0].payload.sceneId).toBe('guest-cam');
  });

  it('stays quiet before the cut threshold and when the speaker is already on air', () => {
    expect(
      detectDirectorCut({
        scenes,
        activeSceneId: 'camera-only',
        activeSpeakers: ['guest-1'],
        secondsSinceCut: 3,
      }),
    ).toHaveLength(0);
    expect(
      detectDirectorCut({
        scenes,
        activeSceneId: 'guest-cam',
        activeSpeakers: ['guest-1'],
        secondsSinceCut: 30,
      }),
    ).toHaveLength(0);
  });

  it('suggests BRB after a minute of dead air', () => {
    const findings = detectDirectorCut({
      scenes,
      activeSceneId: 'camera-only',
      activeSpeakers: [],
      secondsSinceCut: 90,
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].payload.sceneId).toBe('brb');
  });
});

describe('detectors — audio engineer', () => {
  const levels = (overrides = {}) => ({
    mic: 0.5,
    screen: 0,
    music: 0.4,
    video: 0,
    master: 0.6,
    ...overrides,
  });

  it('flags clipping at the threshold', () => {
    const findings = detectAudioIssues({ levels: levels({ master: 0.99 }), isLive: true });
    expect(findings.map((f) => f.actionId)).toContain('audio.flag-clipping');
    expect(findings.find((f) => f.actionId === 'audio.flag-clipping')?.severity).toBe('critical');
  });

  it('flags silence while live', () => {
    const findings = detectAudioIssues({
      levels: levels({ master: 0, mic: 0 }),
      isLive: true,
    });
    expect(findings.map((f) => f.actionId)).toContain('audio.flag-silence');
  });

  it('does not flag silence when not live', () => {
    const findings = detectAudioIssues({
      levels: levels({ master: 0, mic: 0 }),
      isLive: false,
    });
    expect(findings.map((f) => f.actionId)).not.toContain('audio.flag-silence');
  });

  it('flags a large gap between two live channels', () => {
    const findings = detectAudioIssues({
      levels: levels({ mic: 0.9, music: 0.1, master: 0.6 }),
      isLive: true,
    });
    expect(findings.map((f) => f.actionId)).toContain('audio.flag-imbalance');
  });
});

describe('detectors — moderator', () => {
  it('flags threats and self-harm encouragement', () => {
    const findings = detectAbusiveChat([
      message('m1', 'i will kill you tonight'),
      message('m2', 'kys please'),
      message('m3', 'great show, love this!'),
    ]);
    // m1 (threat): flag + hide + block; m2 (self-harm): flag + hide.
    expect(findings).toHaveLength(5);
    const byAction = (id: string) => findings.filter((f) => f.actionId === id);
    expect(byAction('moderator.flag-abusive')).toHaveLength(2);
    expect(byAction('moderator.hide-message')).toHaveLength(2);
    expect(byAction('moderator.block-user')).toHaveLength(1);
    expect(byAction('moderator.block-user')[0].payload.messageId).toBe('m1');
  });

  it('flags a posted phone number as possible doxxing', () => {
    const findings = detectAbusiveChat([message('m1', 'call me at 555-123-4567')]);
    expect(findings).toHaveLength(2); // flag + hide (doxxing is not a threat, so no block)
    expect(findings[0].payload.category).toMatch(/doxxing/);
  });

  it('leaves ordinary chat alone', () => {
    expect(detectAbusiveChat([message('m1', 'hello from Ohio')])).toHaveLength(0);
  });
});

describe('detectors — assistant', () => {
  it('locates library media matching the rundown cue', () => {
    const findings = detectMediaMatches({
      libraryItems: [meta({ name: 'intro-package.mp4', tags: ['intro'] })],
      query: 'intro',
      activeSceneId: 'camera-only',
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].actionId).toBe('assistant.locate-media');
    expect(findings[0].payload.topMatchId).toBe('lib_1');
  });

  it('stays quiet with no query or no match', () => {
    expect(
      detectMediaMatches({ libraryItems: [meta()], query: '', activeSceneId: null }),
    ).toHaveLength(0);
    expect(
      detectMediaMatches({ libraryItems: [meta()], query: 'zzz-no-match', activeSceneId: null }),
    ).toHaveLength(0);
  });
});

describe('detectors — news producer', () => {
  it('flags a segment running past 125% of its planned length', () => {
    const rundown = createDefaultNewsRundown();
    const segment = rundown.segments[0]; // Opening, 15s auto
    const snapshot = {
      status: 'running',
      rundown,
      currentIndex: 0,
      currentSegment: segment,
      remainingMs: null,
      elapsedMs: 20_000,
      waitingForSchedule: false,
      scheduledInMs: null,
      loopsCompleted: 0,
      totalElapsedMs: 20_000,
      interruptedFrom: null,
      totalPlannedSeconds: 225,
    } as RundownSnapshot;
    const findings = detectRundownIssues(rundown, snapshot);
    expect(findings.map((f) => f.actionId)).toContain('news.flag-rundown-issue');
    expect(findings.some((f) => f.title.includes('overrun'))).toBe(true);
  });

  it('flags a structurally invalid rundown', () => {
    const rundown = createDefaultNewsRundown();
    rundown.segments.push({
      id: 'seg_bad',
      title: 'Broken',
      type: 'live',
      durationSeconds: null,
      advance: 'auto',
    });
    const snapshot = {
      status: 'idle',
      rundown,
      currentIndex: -1,
      currentSegment: null,
      remainingMs: null,
      elapsedMs: 0,
      waitingForSchedule: false,
      scheduledInMs: null,
      loopsCompleted: 0,
      totalElapsedMs: 0,
      interruptedFrom: null,
      totalPlannedSeconds: 0,
    } as RundownSnapshot;
    const findings = detectRundownIssues(rundown, snapshot);
    expect(findings.some((f) => f.detail.includes('auto-advance needs a duration'))).toBe(true);
  });
});

describe('detectors — captioning', () => {
  it('suggests enabling captions when live and off', () => {
    const findings = detectCaptionIssues({
      captionActive: false,
      captionText: '',
      secondsSinceCaption: 0,
      isLive: true,
    });
    // Observation plus the sensitive remedy (enable captions).
    expect(findings.map((f) => f.actionId)).toEqual([
      'captioning.suggest-enable',
      'captioning.enable-captions',
    ]);
  });

  it('flags stale captions', () => {
    const findings = detectCaptionIssues({
      captionActive: true,
      captionText: '',
      secondsSinceCaption: 45,
      isLive: true,
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toMatch(/stale/);
  });

  it('stays quiet when captions are flowing or the stream is not live', () => {
    expect(
      detectCaptionIssues({
        captionActive: true,
        captionText: 'hello world',
        secondsSinceCaption: 1,
        isLive: true,
      }),
    ).toHaveLength(0);
    expect(
      detectCaptionIssues({
        captionActive: false,
        captionText: '',
        secondsSinceCaption: 0,
        isLive: false,
      }),
    ).toHaveLength(0);
  });
});

describe('detectors — clip editor', () => {
  it('marks a chat spike as a highlight', () => {
    const findings = detectHighlightMoments({
      chatRatePerMin: 90,
      chatBaselineRatePerMin: 20,
      recentScreamCount: 0,
      streamElapsedSeconds: 600,
      bufferSeconds: 30,
    });
    expect(findings.map((f) => f.actionId)).toEqual([
      'clips.suggest-highlight',
      'clips.export-highlight',
    ]);
    expect(findings[0].payload.reason).toBe('chat-spike');
  });

  it('marks a scream surge as a highlight', () => {
    const findings = detectHighlightMoments({
      chatRatePerMin: 5,
      chatBaselineRatePerMin: 20,
      recentScreamCount: 3,
      streamElapsedSeconds: 600,
      bufferSeconds: 30,
    });
    expect(findings).toHaveLength(2); // suggest + export
    expect(findings[0].payload.reason).toBe('scream-surge');
  });

  it('stays quiet without a spike and with no buffer to cut from', () => {
    expect(
      detectHighlightMoments({
        chatRatePerMin: 90,
        chatBaselineRatePerMin: 20,
        recentScreamCount: 0,
        streamElapsedSeconds: 2,
        bufferSeconds: 30,
      }),
    ).toHaveLength(0);
  });
});

describe('detectors — quality monitor', () => {
  it('flags a frozen frame from low fps and dropped frames', () => {
    const findings = detectQualityIssues({
      signals: {
        droppedFrames: 15,
        queueBytes: 0,
        droppedChunksDelta: 0,
        memoryPressure: 0.2,
        level: 'green',
        fps: 12,
      },
      masterLevel: 0.5,
      isLive: true,
    });
    expect(findings.map((f) => f.actionId)).toEqual([
      'quality.flag-frozen-frame',
      'quality.step-down-profile',
    ]);
  });

  it('flags missing audio on a live feed', () => {
    const findings = detectQualityIssues({
      signals: null,
      masterLevel: 0,
      isLive: true,
    });
    expect(findings.map((f) => f.actionId)).toContain('quality.flag-missing-audio');
  });

  it('stays quiet on a healthy feed', () => {
    const findings = detectQualityIssues({
      signals: {
        droppedFrames: 0,
        queueBytes: 0,
        droppedChunksDelta: 0,
        memoryPressure: 0.2,
        level: 'green',
        fps: 30,
        encoderFrameMs: 8,
      },
      masterLevel: 0.5,
      isLive: true,
    });
    expect(findings).toHaveLength(0);
  });
});

describe('detectors — translator', () => {
  it('suggests a missing translation track while captions run', () => {
    const findings = detectTranslationNeeds({
      captionText: 'Hello everyone',
      targetLanguages: ['es', 'fr'],
      activeTracks: ['es'],
      isLive: true,
    });
    expect(findings).toHaveLength(2); // suggest + enable for the missing fr track
    expect(findings[0].payload.language).toBe('fr');
    expect(findings.map((f) => f.actionId)).toEqual([
      'translator.suggest-track',
      'translator.enable-track',
    ]);
  });

  it('stays quiet with no captions or no requested languages', () => {
    expect(
      detectTranslationNeeds({
        captionText: '',
        targetLanguages: ['es'],
        activeTracks: [],
        isLive: true,
      }),
    ).toHaveLength(0);
  });
});

describe('detectors — co-host', () => {
  it('proposes an authorised standby feed during an interview', () => {
    const findings = detectCoHostOpportunities({
      segmentType: 'interview',
      feeds: [feed()],
      activeFeedIds: [],
      isLive: true,
    });
    expect(findings).toHaveLength(2); // suggest + bring-in remedy
    expect(findings[0].actionId).toBe('cohost.suggest-bring-in');
    expect(findings[0].payload.feedId).toBe('feed-marcus');
    expect(findings[1].actionId).toBe('cohost.bring-in');
  });

  it('never proposes an unauthorised feed', () => {
    const findings = detectCoHostOpportunities({
      segmentType: 'interview',
      feeds: [feed({ authorized: false })],
      activeFeedIds: [],
      isLive: true,
    });
    expect(findings).toHaveLength(0);
  });

  it('does not propose a feed that is already live', () => {
    const findings = detectCoHostOpportunities({
      segmentType: 'interview',
      feeds: [feed({ status: 'live' })],
      activeFeedIds: ['feed-marcus'],
      isLive: true,
    });
    expect(findings).toHaveLength(0);
  });
});
