/**
 * Broadcast rundown / playlist engine (Phase 3, Assembly Bible item 11).
 *
 * A rundown is an ordered playlist of timed segments for one broadcast:
 * intros, live anchor blocks, video packages, commercials, remote
 * interviews and outros. It can run automatically (timed segments advance
 * on their own) or manually (the director advances live blocks), loop as a
 * repeatable playlist, hold a segment until a scheduled wall-clock time,
 * and be interrupted at any moment by an emergency cutaway — resuming
 * exactly where it left off.
 *
 * This is a different system from services/streamScheduler.ts, which
 * schedules whole *streams* (start/stop a broadcast at a wall-clock time).
 * The rundown runs *inside* a live broadcast. It reuses the stream
 * scheduler's concepts (scheduled times, auto start/stop, repeat) but owns
 * its own state and drives real scene switches through the injected
 * `onSceneChange` callback — normally `useScenes().switchScene`, so the
 * compositor canvas and the outgoing broadcast connection are never
 * recreated by a rundown switch (see hooks/useScenes.ts).
 *
 * The engine is framework-free and clock-injectable so tests can drive it
 * deterministically: pass `now` and `useRealTimer: false`, then call
 * `tick()` after moving the fake clock.
 */

export type RundownSegmentType =
  | 'opening'
  | 'intro'
  | 'live'
  | 'package'
  | 'commercial'
  | 'interview'
  | 'closing'
  | 'custom';

/** How the rundown leaves this segment. */
export type RundownAdvance = 'auto' | 'manual';

export interface RundownSegment {
  id: string;
  title: string;
  type: RundownSegmentType;
  /**
   * Length in seconds. Null means untimed: the segment runs until the
   * director advances it (manual segments are always untimed in practice,
   * but an auto segment with a null duration is invalid — see
   * validateRundown).
   */
  durationSeconds: number | null;
  advance: RundownAdvance;
  /** Scene switched to when this segment starts (optional). */
  sceneId?: string;
  /** Media (clip / package) this segment plays, when applicable. */
  mediaUrl?: string;
  /** Director notes / script cue for this segment. */
  notes?: string;
  /**
   * Wall-clock time this segment may not start before (ISO 8601). The
   * rundown holds on the segment until then; a director advance skips the
   * wait. Ignored once the segment has started.
   */
  scheduledStart?: string;
}

export interface Rundown {
  id: string;
  name: string;
  segments: RundownSegment[];
  /** Loop the playlist when it ends. */
  repeat: boolean;
  /**
   * How many times to play through. Null means loop forever while repeat
   * is on. Ignored when repeat is off.
   */
  repeatCount: number | null;
  createdAt: string;
  updatedAt: string;
}

export type RundownStatus = 'idle' | 'running' | 'paused' | 'interrupted' | 'finished';

export type RundownEventType =
  | 'rundown-start'
  | 'rundown-end'
  | 'rundown-paused'
  | 'rundown-resumed'
  | 'segment-start'
  | 'segment-end'
  | 'interrupt'
  | 'interrupt-resumed'
  | 'scene-change';

export interface RundownEvent {
  type: RundownEventType;
  rundownId: string | null;
  segmentIndex: number;
  segment: RundownSegment | null;
  atMs: number;
}

export interface RundownSnapshot {
  status: RundownStatus;
  rundown: Rundown | null;
  currentIndex: number;
  currentSegment: RundownSegment | null;
  /** Milliseconds left in the current timed segment, or null when untimed/waiting. */
  remainingMs: number | null;
  /** Milliseconds elapsed in the current segment (0 while waiting). */
  elapsedMs: number;
  /** True while the current segment is held for its scheduled start time. */
  waitingForSchedule: boolean;
  /** Milliseconds until the scheduled start, when waiting. */
  scheduledInMs: number | null;
  /** Completed loops of a repeating rundown. */
  loopsCompleted: number;
  /** Total elapsed milliseconds since the rundown started (across loops). */
  totalElapsedMs: number;
  /** Segment the emergency interrupt cut away from, if interrupted. */
  interruptedFrom: { segmentIndex: number; elapsedMs: number } | null;
  /** Sum of all timed segment durations in the rundown (seconds). */
  totalPlannedSeconds: number;
}

export interface RundownEngineOptions {
  /** Called whenever a segment start (or interrupt resume) needs a scene. Return false when the scene id is unknown. */
  onSceneChange?: (sceneId: string) => boolean | void;
  /** Scene to cut to on emergency interrupt when none is given to interrupt(). */
  defaultEmergencySceneId?: string;
  /** Clock source (injectable for tests). Defaults to Date.now. */
  now?: () => number;
  /** Drive the tick with a real interval. Pass false in tests and call tick() by hand. */
  useRealTimer?: boolean;
  /** Tick interval in milliseconds for the real timer. Defaults to 250. */
  tickIntervalMs?: number;
}

export const RUNDOWNS_STORAGE_KEY = 'chatscream.rundowns.v1';
export const ACTIVE_RUNDOWN_STORAGE_KEY = 'chatscream.rundowns.active.v1';
/** Default emergency cutaway scene (a shipped scene id from hooks/useScenes.ts). */
export const DEFAULT_EMERGENCY_SCENE_ID = 'brb';

const TICK_MS_DEFAULT = 250;

const nowIso = () => new Date().toISOString();

const newId = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

export const newSegmentId = () => newId('seg');
export const newRundownId = () => newId('rundown');

/**
 * The spec's example rundown (Assembly Bible item 11), wired to the
 * shipped default scenes from hooks/useScenes.ts:
 * Opening (intro video, 15s, auto) → Introduction (live anchor, manual) →
 * News report (video package, 2:30, auto) → Commercial (prerecorded clip,
 * 30s, auto) → Interview (remote guest, manual) → Closing (outro, 15s, end).
 */
export const createDefaultNewsRundown = (): Rundown => {
  const stamp = nowIso();
  const seg = (
    title: string,
    type: RundownSegmentType,
    durationSeconds: number | null,
    advance: RundownAdvance,
    sceneId: string,
    extra: Partial<RundownSegment> = {},
  ): RundownSegment => ({
    id: newSegmentId(),
    title,
    type,
    durationSeconds,
    advance,
    sceneId,
    ...extra,
  });
  return {
    id: newRundownId(),
    name: 'Evening News Rundown',
    repeat: false,
    repeatCount: null,
    createdAt: stamp,
    updatedAt: stamp,
    segments: [
      seg('Opening', 'opening', 15, 'auto', 'starting-soon', {
        notes: 'Intro video / cold open',
      }),
      seg('Introduction', 'live', null, 'manual', 'camera-only', {
        notes: 'Live anchor — director advances when ready',
      }),
      seg('News report', 'package', 150, 'auto', 'screen-cam-pip', {
        notes: 'Video package — 2:30',
      }),
      seg('Commercial', 'commercial', 30, 'auto', 'just-chatting', {
        notes: 'Prerecorded clip — 30 sec',
      }),
      seg('Interview', 'interview', null, 'manual', 'camera-only', {
        notes: 'Remote guest — director advances when the interview ends',
      }),
      seg('Closing', 'closing', 15, 'auto', 'brb', {
        notes: 'Outro video — ends the stream',
      }),
    ],
  };
};

/** Structural validation. Returns human-readable problems (empty = valid). */
export const validateRundown = (rundown: Rundown): string[] => {
  const problems: string[] = [];
  if (!rundown.name.trim()) problems.push('Rundown needs a name.');
  if (!rundown.segments.length) problems.push('Rundown needs at least one segment.');
  const ids = new Set<string>();
  for (const [i, seg] of rundown.segments.entries()) {
    const label = `Segment ${i + 1} (${seg.title || 'untitled'})`;
    if (!seg.title.trim()) problems.push(`${label}: needs a title.`);
    if (ids.has(seg.id)) problems.push(`${label}: duplicate segment id ${seg.id}.`);
    ids.add(seg.id);
    if (seg.durationSeconds !== null && seg.durationSeconds < 0) {
      problems.push(`${label}: duration cannot be negative.`);
    }
    if (seg.advance === 'auto' && seg.durationSeconds === null) {
      problems.push(`${label}: auto-advance needs a duration.`);
    }
    if (seg.scheduledStart && Number.isNaN(Date.parse(seg.scheduledStart))) {
      problems.push(`${label}: scheduled start is not a valid date.`);
    }
  }
  if (rundown.repeat && rundown.repeatCount !== null && rundown.repeatCount < 1) {
    problems.push('Repeat count must be at least 1.');
  }
  return problems;
};

// ── persistence (localStorage library, same pattern as sourceRegistry) ──

const isSegment = (v: unknown): v is RundownSegment => {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<RundownSegment>;
  return (
    typeof s.id === 'string' &&
    typeof s.title === 'string' &&
    typeof s.type === 'string' &&
    (s.durationSeconds === null || typeof s.durationSeconds === 'number') &&
    (s.advance === 'auto' || s.advance === 'manual')
  );
};

const isRundown = (v: unknown): v is Rundown => {
  if (!v || typeof v !== 'object') return false;
  const r = v as Partial<Rundown>;
  return (
    typeof r.id === 'string' &&
    typeof r.name === 'string' &&
    Array.isArray(r.segments) &&
    r.segments.every(isSegment) &&
    typeof r.repeat === 'boolean'
  );
};

export const loadStoredRundowns = (): Rundown[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(RUNDOWNS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isRundown);
  } catch {
    return [];
  }
};

export const saveStoredRundowns = (rundowns: Rundown[]): void => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(RUNDOWNS_STORAGE_KEY, JSON.stringify(rundowns));
  } catch {
    // A full or blocked quota costs persistence, not the session.
  }
};

// ── engine ───────────────────────────────────────────────────────────────

export class RundownEngine {
  private onSceneChange?: (sceneId: string) => boolean | void;
  private defaultEmergencySceneId: string;
  private now: () => number;
  private useRealTimer: boolean;
  private tickIntervalMs: number;
  private intervalId: number | null = null;
  private listeners = new Set<(event: RundownEvent) => void>();

  private rundown: Rundown | null = null;
  private status: RundownStatus = 'idle';
  private currentIndex = -1;
  /** Wall-clock ms the current segment started (null while waiting for schedule). */
  private segmentStartedAtMs: number | null = null;
  /** Elapsed ms frozen when paused / interrupted, so resume is exact. */
  private frozenElapsedMs = 0;
  private loopsCompleted = 0;
  private rundownStartedAtMs: number | null = null;
  private interruptedFrom: { segmentIndex: number; elapsedMs: number } | null = null;
  /** Status to return to when an interrupt is resumed (running or paused). */
  private statusBeforeInterrupt: RundownStatus = 'running';

  constructor(options: RundownEngineOptions = {}) {
    this.onSceneChange = options.onSceneChange;
    this.defaultEmergencySceneId =
      options.defaultEmergencySceneId ?? DEFAULT_EMERGENCY_SCENE_ID;
    this.now = options.now ?? (() => Date.now());
    this.useRealTimer = options.useRealTimer ?? true;
    this.tickIntervalMs = options.tickIntervalMs ?? TICK_MS_DEFAULT;
  }

  // ── listeners ──

  addListener(fn: (event: RundownEvent) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(type: RundownEventType): void {
    const event: RundownEvent = {
      type,
      rundownId: this.rundown?.id ?? null,
      segmentIndex: this.currentIndex,
      segment: this.currentSegment(),
      atMs: this.now(),
    };
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch (error) {
        console.error('[rundown] listener threw:', error);
      }
    }
  }

  // ── setup ──

  load(rundown: Rundown): void {
    this.stopTimer();
    this.rundown = rundown;
    this.status = 'idle';
    this.currentIndex = -1;
    this.segmentStartedAtMs = null;
    this.frozenElapsedMs = 0;
    this.loopsCompleted = 0;
    this.rundownStartedAtMs = null;
    this.interruptedFrom = null;
  }

  getRundown(): Rundown | null {
    return this.rundown;
  }

  getStatus(): RundownStatus {
    return this.status;
  }

  // ── transport ──

  /** Start from the first segment. Returns false when nothing is loaded or the rundown is invalid. */
  start(): boolean {
    return this.startAt(0);
  }

  /** Start at a segment index. Returns false when the index or rundown is invalid. */
  startAt(index: number): boolean {
    if (!this.rundown || this.rundown.segments.length === 0) return false;
    if (index < 0 || index >= this.rundown.segments.length) return false;
    if (validateRundown(this.rundown).length > 0) return false;
    this.stopTimer();
    this.currentIndex = index;
    this.loopsCompleted = 0;
    this.rundownStartedAtMs = this.now();
    this.interruptedFrom = null;
    this.status = 'running';
    this.beginSegment();
    this.emit('rundown-start');
    this.startTimer();
    return true;
  }

  pause(): boolean {
    if (this.status !== 'running') return false;
    this.frozenElapsedMs = this.elapsedMs();
    this.status = 'paused';
    this.stopTimer();
    this.emit('rundown-paused');
    return true;
  }

  resume(): boolean {
    if (this.status !== 'paused') return false;
    if (this.segmentStartedAtMs !== null) {
      this.segmentStartedAtMs = this.now() - this.frozenElapsedMs;
    }
    this.frozenElapsedMs = 0;
    this.status = 'running';
    this.emit('rundown-resumed');
    this.startTimer();
    return true;
  }

  /** Stop and reset to idle. The loaded rundown stays loaded. */
  stop(): void {
    this.stopTimer();
    this.status = 'idle';
    this.currentIndex = -1;
    this.segmentStartedAtMs = null;
    this.frozenElapsedMs = 0;
    this.loopsCompleted = 0;
    this.rundownStartedAtMs = null;
    this.interruptedFrom = null;
  }

  // ── director override: works while running or paused ──

  /** Advance to the next segment now, whatever the timer says. */
  next(): boolean {
    if (!this.rundown || (this.status !== 'running' && this.status !== 'paused')) return false;
    return this.advanceTo(this.currentIndex + 1, true);
  }

  previous(): boolean {
    if (!this.rundown || (this.status !== 'running' && this.status !== 'paused')) return false;
    if (this.currentIndex <= 0) return false;
    return this.advanceTo(this.currentIndex - 1, true);
  }

  /** Jump to any segment. Returns false when the index is out of range. */
  goTo(index: number): boolean {
    if (!this.rundown || (this.status !== 'running' && this.status !== 'paused')) return false;
    if (index < 0 || index >= this.rundown.segments.length) return false;
    if (index === this.currentIndex) return true;
    return this.advanceTo(index, true);
  }

  /** Skip the wait for a scheduled segment start and begin it now. */
  skipWait(): boolean {
    if (this.status !== 'running' || this.segmentStartedAtMs !== null) return false;
    this.beginSegment(true);
    return true;
  }

  // ── emergency interruption ──

  /**
   * Cut away immediately to an emergency scene (default: the BRB scene)
   * and freeze the rundown. The interrupted segment and its exact elapsed
   * time are remembered; resumeFromInterrupt() puts the show back where it
   * was. Works from running or paused; a second interrupt while already
   * interrupted is a no-op.
   */
  interrupt(emergencySceneId?: string): boolean {
    if (this.status !== 'running' && this.status !== 'paused') return false;
    this.statusBeforeInterrupt = this.status;
    this.interruptedFrom = {
      segmentIndex: this.currentIndex,
      elapsedMs: this.elapsedMs(),
    };
    this.frozenElapsedMs = this.interruptedFrom.elapsedMs;
    this.status = 'interrupted';
    this.stopTimer();
    this.switchScene(emergencySceneId ?? this.defaultEmergencySceneId);
    this.emit('interrupt');
    return true;
  }

  /**
   * Return from an emergency cutaway to the interrupted segment, with its
   * remaining time intact, and switch its scene back on air.
   */
  resumeFromInterrupt(): boolean {
    if (this.status !== 'interrupted' || !this.interruptedFrom) return false;
    const { segmentIndex, elapsedMs } = this.interruptedFrom;
    this.currentIndex = segmentIndex;
    this.interruptedFrom = null;
    // Restore the segment clock: if it was waiting for a schedule, stay waiting.
    if (this.segmentStartedAtMs !== null) {
      this.segmentStartedAtMs = this.now() - elapsedMs;
    }
    this.frozenElapsedMs = 0;
    const segment = this.currentSegment();
    if (segment?.sceneId) this.switchScene(segment.sceneId);
    this.status = this.statusBeforeInterrupt;
    if (this.status === 'running') this.startTimer();
    this.emit('interrupt-resumed');
    return true;
  }

  /** Release resources (stops the tick interval). */
  destroy(): void {
    this.stopTimer();
    this.listeners.clear();
  }

  // ── clock / tick ──

  /**
   * One tick: start a segment whose scheduled time arrived, or auto-advance
   * timed segments whose durations elapsed. A long gap between ticks (a
   * throttled tab, a big clock jump) drains every overdue segment in turn
   * instead of advancing just one, so the rundown never falls behind the
   * clock. The iteration cap only guards against a pathological rundown
   * (e.g. zero-length segments looping forever).
   */
  tick(): void {
    if (this.status !== 'running' || !this.rundown) return;
    for (let i = 0; i < 1000; i++) {
      if (this.status !== 'running' || !this.rundown) return;
      const now = this.now();
      const segment = this.currentSegment();
      if (!segment) return;

      // Held for a scheduled start time (or unstarted with no schedule —
      // defensive: begin it rather than stalling forever).
      if (this.segmentStartedAtMs === null) {
        if (!segment.scheduledStart || now >= Date.parse(segment.scheduledStart)) {
          this.beginSegment();
        }
        return;
      }

      if (segment.advance !== 'auto' || segment.durationSeconds === null) return;
      if (now - this.segmentStartedAtMs < segment.durationSeconds * 1000) return;
      this.advanceTo(this.currentIndex + 1, false);
    }
  }

  // ── snapshot ──

  getSnapshot(): RundownSnapshot {
    const segment = this.currentSegment();
    const waiting =
      this.status === 'running' && segment !== null && this.segmentStartedAtMs === null;
    const scheduledIn =
      waiting && segment?.scheduledStart
        ? Math.max(0, Date.parse(segment.scheduledStart) - this.now())
        : null;
    const totalPlannedSeconds = (this.rundown?.segments ?? []).reduce(
      (sum, s) => sum + (s.durationSeconds ?? 0),
      0,
    );
    return {
      status: this.status,
      rundown: this.rundown,
      currentIndex: this.currentIndex,
      currentSegment: segment,
      remainingMs: this.remainingMs(),
      elapsedMs: this.elapsedMs(),
      waitingForSchedule: waiting,
      scheduledInMs: scheduledIn,
      loopsCompleted: this.loopsCompleted,
      totalElapsedMs:
        this.rundownStartedAtMs === null ? 0 : this.now() - this.rundownStartedAtMs,
      interruptedFrom: this.interruptedFrom,
      totalPlannedSeconds,
    };
  }

  // ── internals ──

  private currentSegment(): RundownSegment | null {
    if (!this.rundown) return null;
    return this.rundown.segments[this.currentIndex] ?? null;
  }

  private elapsedMs(): number {
    if (this.status === 'paused' || this.status === 'interrupted') return this.frozenElapsedMs;
    if (this.segmentStartedAtMs === null) return 0;
    return this.now() - this.segmentStartedAtMs;
  }

  private remainingMs(): number | null {
    const segment = this.currentSegment();
    if (!segment || segment.durationSeconds === null) return null;
    if (this.segmentStartedAtMs === null) return segment.durationSeconds * 1000;
    return Math.max(0, segment.durationSeconds * 1000 - this.elapsedMs());
  }

  /**
   * Begin the current segment: honour a future scheduled start by waiting,
   * unless `force` (a director advance or skipWait) skips the wait.
   * Otherwise start the clock, switch its scene, and announce it.
   */
  private beginSegment(force = false): void {
    const segment = this.currentSegment();
    if (!segment) return;
    if (!force && segment.scheduledStart) {
      const startAt = Date.parse(segment.scheduledStart);
      if (this.now() < startAt) {
        // Waiting: no clock yet, no scene switch yet.
        this.segmentStartedAtMs = null;
        this.frozenElapsedMs = 0;
        return;
      }
    }
    this.segmentStartedAtMs = this.now();
    this.frozenElapsedMs = 0;
    if (segment.sceneId) this.switchScene(segment.sceneId);
    this.emit('segment-start');
  }

  /**
   * Move to `index`. When the end is reached, loop if the rundown repeats
   * and loops remain, otherwise finish. Returns false when the move was
   * refused (only when there is no rundown).
   */
  private advanceTo(index: number, directorInitiated: boolean): boolean {
    if (!this.rundown) return false;
    const previous = this.currentSegment();
    if (previous) this.emit('segment-end');
    if (index >= this.rundown.segments.length) {
      const canLoop =
        this.rundown.repeat &&
        (this.rundown.repeatCount === null || this.loopsCompleted + 1 < this.rundown.repeatCount);
      if (canLoop) {
        this.loopsCompleted += 1;
        this.currentIndex = 0;
        this.beginSegment(directorInitiated);
        return true;
      }
      this.stopTimer();
      this.status = 'finished';
      this.currentIndex = this.rundown.segments.length - 1;
      this.emit('rundown-end');
      return true;
    }
    this.currentIndex = index;
    // A director jump while paused stays paused: the new segment's clock
    // is anchored at the jump (frozen at 0 until resume), unless the new
    // segment is held for a future scheduled start.
    if (this.status === 'paused') {
      this.frozenElapsedMs = 0;
      const segment = this.currentSegment();
      const waiting =
        !directorInitiated &&
        !!segment?.scheduledStart &&
        this.now() < Date.parse(segment.scheduledStart);
      this.segmentStartedAtMs = waiting ? null : this.now();
      if (segment?.sceneId && directorInitiated) this.switchScene(segment.sceneId);
      if (!waiting) this.emit('segment-start');
      return true;
    }
    this.beginSegment(directorInitiated);
    return true;
  }

  private switchScene(sceneId: string): void {
    if (!this.onSceneChange) return;
    try {
      const ok = this.onSceneChange(sceneId);
      if (ok !== false) this.emit('scene-change');
    } catch (error) {
      console.error('[rundown] scene switch failed:', error);
    }
  }

  private startTimer(): void {
    if (!this.useRealTimer || this.intervalId !== null) return;
    this.intervalId = window.setInterval(() => this.tick(), this.tickIntervalMs);
  }

  private stopTimer(): void {
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }
}
