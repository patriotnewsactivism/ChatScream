import { beforeEach, describe, expect, it } from 'vitest';
import {
  createDefaultNewsRundown,
  loadStoredRundowns,
  saveStoredRundowns,
  validateRundown,
  RundownEngine,
  type Rundown,
  type RundownSegment,
} from '../rundown';

const seg = (
  title: string,
  durationSeconds: number | null,
  advance: 'auto' | 'manual',
  sceneId = 'camera-only',
  extra: Partial<RundownSegment> = {},
): RundownSegment => ({
  id: `seg-${title.toLowerCase().replace(/\s+/g, '-')}`,
  title,
  type: 'custom',
  durationSeconds,
  advance,
  sceneId,
  ...extra,
});

const makeRundown = (segments: RundownSegment[], extra: Partial<Rundown> = {}): Rundown => ({
  id: 'rundown-test',
  name: 'Test Rundown',
  segments,
  repeat: false,
  repeatCount: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...extra,
});

describe('createDefaultNewsRundown', () => {
  it('matches the spec example rundown', () => {
    const rundown = createDefaultNewsRundown();
    expect(validateRundown(rundown)).toEqual([]);
    expect(rundown.segments.map((s) => [s.title, s.durationSeconds, s.advance])).toEqual([
      ['Opening', 15, 'auto'],
      ['Introduction', null, 'manual'],
      ['News report', 150, 'auto'],
      ['Commercial', 30, 'auto'],
      ['Interview', null, 'manual'],
      ['Closing', 15, 'auto'],
    ]);
  });
});

describe('validateRundown', () => {
  it('flags an auto segment with no duration and a bad repeat count', () => {
    const rundown = makeRundown([seg('No clock', null, 'auto')], {
      repeat: true,
      repeatCount: 0,
    });
    const problems = validateRundown(rundown);
    expect(problems).toContain('Segment 1 (No clock): auto-advance needs a duration.');
    expect(problems).toContain('Repeat count must be at least 1.');
  });

  it('flags an empty rundown and an invalid scheduled start', () => {
    const rundown = makeRundown([seg('Bad time', 10, 'auto', 'camera-only', { scheduledStart: 'not-a-date' })]);
    expect(validateRundown(rundown)).toContain('Segment 1 (Bad time): scheduled start is not a valid date.');
    expect(validateRundown(makeRundown([]))).toContain('Rundown needs at least one segment.');
  });
});

describe('RundownEngine', () => {
  let nowMs: number;
  let sceneChanges: string[];
  let engine: RundownEngine;

  const advanceClock = (ms: number) => {
    nowMs += ms;
    engine.tick();
  };

  beforeEach(() => {
    localStorage.clear();
    nowMs = Date.parse('2026-12-04T18:00:00Z');
    sceneChanges = [];
    engine = new RundownEngine({
      now: () => nowMs,
      useRealTimer: false,
      onSceneChange: (sceneId) => {
        sceneChanges.push(sceneId);
        return true;
      },
    });
  });

  it('auto-advances timed segments and switches their scenes', () => {
    const rundown = makeRundown([
      seg('Opening', 15, 'auto', 'starting-soon'),
      seg('Report', 150, 'auto', 'screen-cam-pip'),
      seg('Closing', 15, 'auto', 'brb'),
    ]);
    engine.load(rundown);
    expect(engine.start()).toBe(true);
    expect(engine.getSnapshot().currentSegment?.title).toBe('Opening');
    expect(sceneChanges).toEqual(['starting-soon']);

    advanceClock(14_000);
    expect(engine.getSnapshot().currentSegment?.title).toBe('Opening');
    expect(engine.getSnapshot().remainingMs).toBe(1000);

    advanceClock(1000);
    expect(engine.getSnapshot().currentSegment?.title).toBe('Report');
    expect(sceneChanges).toEqual(['starting-soon', 'screen-cam-pip']);
  });

  it('holds on manual segments until the director advances', () => {
    const rundown = makeRundown([
      seg('Opening', 15, 'auto'),
      seg('Live anchor', null, 'manual'),
      seg('Closing', 15, 'auto'),
    ]);
    engine.load(rundown);
    engine.start();
    advanceClock(15_000);
    expect(engine.getSnapshot().currentSegment?.title).toBe('Live anchor');
    expect(engine.getSnapshot().remainingMs).toBeNull();

    // Ten minutes pass with no auto-advance on a manual segment.
    advanceClock(600_000);
    expect(engine.getSnapshot().currentSegment?.title).toBe('Live anchor');

    expect(engine.next()).toBe(true);
    expect(engine.getSnapshot().currentSegment?.title).toBe('Closing');
  });

  it('finishes at the last segment and reports finished status', () => {
    const events: string[] = [];
    engine.addListener((e) => events.push(e.type));
    engine.load(makeRundown([seg('Only', 5, 'auto')]));
    engine.start();
    advanceClock(5000);
    const snap = engine.getSnapshot();
    expect(snap.status).toBe('finished');
    expect(events).toContain('rundown-end');
  });

  it('loops a repeating playlist and counts loops', () => {
    engine.load(
      makeRundown([seg('A', 5, 'auto'), seg('B', 5, 'auto')], {
        repeat: true,
        repeatCount: 2,
      }),
    );
    engine.start();
    advanceClock(5000);
    expect(engine.getSnapshot().currentSegment?.title).toBe('B');
    advanceClock(5000);
    const snap = engine.getSnapshot();
    expect(snap.currentSegment?.title).toBe('A');
    expect(snap.loopsCompleted).toBe(1);
    expect(snap.status).toBe('running');
    // Second play-through: A then B, each consuming its full duration
    // from the tick that starts it.
    advanceClock(5000);
    expect(engine.getSnapshot().currentSegment?.title).toBe('B');
    advanceClock(5000);
    expect(engine.getSnapshot().status).toBe('finished');
    expect(engine.getSnapshot().loopsCompleted).toBe(1);
  });

  it('pauses the countdown and resumes with remaining time intact', () => {
    engine.load(makeRundown([seg('Report', 60, 'auto')]));
    engine.start();
    advanceClock(10_000);
    expect(engine.pause()).toBe(true);
    advanceClock(30_000);
    expect(engine.getSnapshot().remainingMs).toBe(50_000);
    expect(engine.resume()).toBe(true);
    advanceClock(50_000);
    expect(engine.getSnapshot().status).toBe('finished');
  });

  it('holds a scheduled segment until its start time, and skipWait begins it now', () => {
    const startAt = new Date(nowMs + 60_000).toISOString();
    engine.load(
      makeRundown([
        seg('Held', 10, 'auto', 'camera-only', { scheduledStart: startAt }),
        seg('After', 10, 'auto'),
      ]),
    );
    engine.start();
    const snap = engine.getSnapshot();
    expect(snap.waitingForSchedule).toBe(true);
    expect(snap.scheduledInMs).toBe(60_000);
    expect(snap.remainingMs).toBe(10_000);
    expect(sceneChanges).toEqual([]);

    advanceClock(30_000);
    expect(engine.getSnapshot().waitingForSchedule).toBe(true);
    expect(engine.skipWait()).toBe(true);
    expect(engine.getSnapshot().waitingForSchedule).toBe(false);
    expect(sceneChanges).toEqual(['camera-only']);
  });

  it('starts a scheduled segment on time without director input', () => {
    const startAt = new Date(nowMs + 30_000).toISOString();
    engine.load(
      makeRundown([seg('Held', 10, 'auto', 'camera-only', { scheduledStart: startAt })]),
    );
    engine.start();
    advanceClock(29_000);
    expect(engine.getSnapshot().waitingForSchedule).toBe(true);
    advanceClock(1000);
    expect(engine.getSnapshot().waitingForSchedule).toBe(false);
    expect(sceneChanges).toEqual(['camera-only']);
  });

  it('emergency interrupt cuts to the emergency scene and resumes where it left off', () => {
    engine.load(
      makeRundown([
        seg('Report', 60, 'auto', 'screen-cam-pip'),
        seg('Closing', 15, 'auto'),
      ]),
    );
    engine.start();
    advanceClock(20_000);
    expect(engine.interrupt()).toBe(true);
    expect(engine.getSnapshot().status).toBe('interrupted');
    expect(sceneChanges).toEqual(['screen-cam-pip', 'brb']);
    expect(engine.getSnapshot().interruptedFrom).toEqual({ segmentIndex: 0, elapsedMs: 20_000 });

    // The clock does not run while interrupted.
    advanceClock(120_000);
    expect(engine.getSnapshot().status).toBe('interrupted');

    expect(engine.resumeFromInterrupt()).toBe(true);
    const snap = engine.getSnapshot();
    expect(snap.status).toBe('running');
    expect(snap.currentSegment?.title).toBe('Report');
    expect(snap.remainingMs).toBe(40_000);
    expect(sceneChanges).toEqual(['screen-cam-pip', 'brb', 'screen-cam-pip']);
    advanceClock(40_000);
    expect(engine.getSnapshot().currentSegment?.title).toBe('Closing');
  });

  it('interrupt honours a custom emergency scene and refuses a second interrupt', () => {
    engine.load(makeRundown([seg('Report', 60, 'auto')]));
    engine.start();
    expect(engine.interrupt('just-chatting')).toBe(true);
    expect(engine.interrupt()).toBe(false);
    expect(sceneChanges).toEqual(['camera-only', 'just-chatting']);
  });

  it('director override jumps to any segment at any time', () => {
    engine.load(
      makeRundown([
        seg('A', 60, 'auto', 'camera-only'),
        seg('B', 60, 'auto', 'screen-cam-pip'),
        seg('C', 60, 'auto', 'brb'),
      ]),
    );
    engine.start();
    expect(engine.goTo(2)).toBe(true);
    expect(engine.getSnapshot().currentSegment?.title).toBe('C');
    expect(engine.previous()).toBe(true);
    expect(engine.getSnapshot().currentSegment?.title).toBe('B');
    expect(engine.goTo(99)).toBe(false);
    expect(engine.getSnapshot().currentSegment?.title).toBe('B');
  });

  it('refuses to start an invalid rundown', () => {
    engine.load(makeRundown([seg('No clock', null, 'auto')]));
    expect(engine.start()).toBe(false);
    expect(engine.getSnapshot().status).toBe('idle');
  });

  it('stop resets to idle and the rundown can start again', () => {
    engine.load(makeRundown([seg('A', 5, 'auto')]));
    engine.start();
    engine.stop();
    expect(engine.getSnapshot().status).toBe('idle');
    expect(engine.getSnapshot().currentIndex).toBe(-1);
    expect(engine.start()).toBe(true);
  });

  it('persists the rundown library to localStorage', () => {
    const rundown = createDefaultNewsRundown();
    saveStoredRundowns([rundown]);
    const loaded = loadStoredRundowns();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].name).toBe('Evening News Rundown');
    expect(loaded[0].segments).toHaveLength(6);
  });

  it('ignores corrupt stored rundowns instead of throwing', () => {
    localStorage.setItem('chatscream.rundowns.v1', 'not json{');
    expect(loadStoredRundowns()).toEqual([]);
    localStorage.setItem('chatscream.rundowns.v1', JSON.stringify([{ nope: true }]));
    expect(loadStoredRundowns()).toEqual([]);
  });
});

describe('RundownEngine events', () => {
  it('emits segment-start, segment-end and scene-change in order', () => {
    const nowMs = Date.now();
    const seen: string[] = [];
    const engine = new RundownEngine({
      now: () => nowMs,
      useRealTimer: false,
      onSceneChange: () => true,
    });
    engine.addListener((e) => seen.push(`${e.type}:${e.segment?.title ?? ''}`));
    engine.load(makeRundown([seg('A', 1, 'auto'), seg('B', 1, 'auto')]));
    engine.start();
    expect(seen).toContain('segment-start:A');
    expect(seen).toContain('scene-change:A');
    engine.next();
    expect(seen).toContain('segment-end:A');
    expect(seen).toContain('segment-start:B');
  });
});
