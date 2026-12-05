import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ACTIVE_RUNDOWN_STORAGE_KEY,
  DEFAULT_EMERGENCY_SCENE_ID,
  RundownEngine,
  createDefaultNewsRundown,
  loadStoredRundowns,
  newRundownId,
  newSegmentId,
  saveStoredRundowns,
  validateRundown,
  type Rundown,
  type RundownSegment,
  type RundownSegmentType,
  type RundownSnapshot,
  type RundownStatus,
} from '../services/rundown';

export interface UseRundownResult {
  /** Saved rundown library (persisted to localStorage). */
  rundowns: Rundown[];
  /** The rundown currently loaded in the engine, if any. */
  rundown: Rundown | null;
  snapshot: RundownSnapshot;
  status: RundownStatus;
  /** Validation problems for the loaded rundown (empty = runnable). */
  problems: string[];
  loadRundown: (id: string) => boolean;
  createRundown: (name?: string) => Rundown;
  duplicateRundown: (id: string) => Rundown | null;
  renameRundown: (id: string, name: string) => void;
  deleteRundown: (id: string) => void;
  loadDefaultRundown: () => Rundown;
  addSegment: (segment: Omit<RundownSegment, 'id'>) => RundownSegment | null;
  updateSegment: (segmentId: string, updates: Partial<RundownSegment>) => void;
  removeSegment: (segmentId: string) => void;
  moveSegment: (segmentId: string, direction: -1 | 1) => void;
  setRepeat: (repeat: boolean, repeatCount?: number | null) => void;
  start: () => boolean;
  startAt: (index: number) => boolean;
  pause: () => boolean;
  resume: () => boolean;
  stop: () => void;
  next: () => boolean;
  previous: () => boolean;
  goTo: (index: number) => boolean;
  skipWait: () => boolean;
  interrupt: (emergencySceneId?: string) => boolean;
  resumeFromInterrupt: () => boolean;
}

const nowIso = () => new Date().toISOString();

const SEGMENT_TYPE_LABELS: Record<RundownSegmentType, string> = {
  opening: 'Opening',
  intro: 'Intro video',
  live: 'Live anchor',
  package: 'Video package',
  commercial: 'Commercial',
  interview: 'Interview',
  closing: 'Closing',
  custom: 'Custom',
};

export const segmentTypeLabel = (type: RundownSegmentType): string =>
  SEGMENT_TYPE_LABELS[type];

/** "2:30" / "0:15" / "—" for a segment duration. */
export const formatDuration = (seconds: number | null): string => {
  if (seconds === null) return '—';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
};

/** "1:23" remaining, or "—" for untimed segments. */
export const formatRemaining = (remainingMs: number | null): string => {
  if (remainingMs === null) return '—';
  const totalSeconds = Math.ceil(remainingMs / 1000);
  return formatDuration(totalSeconds);
};

/**
 * React binding for the rundown engine.
 *
 * `switchScene` is the scene system's switch (useScenes().switchScene):
 * the engine calls it whenever a segment starts, an interrupt cuts away,
 * or an interrupt resumes — so the rundown drives real scene switches and
 * the director can override it at any time from the scene grid, which the
 * engine never fights: it only switches scenes on segment boundaries and
 * interrupt transitions.
 *
 * The snapshot refreshes on a 250ms interval while the rundown is running,
 * paused or interrupted, so countdowns stay live without re-rendering the
 * whole studio on every engine tick.
 */
export const useRundown = (
  switchScene: (sceneId: string) => boolean,
): UseRundownResult => {
  const switchSceneRef = useRef(switchScene);
  switchSceneRef.current = switchScene;

  const engineRef = useRef<RundownEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new RundownEngine({
      onSceneChange: (sceneId) => switchSceneRef.current(sceneId),
      defaultEmergencySceneId: DEFAULT_EMERGENCY_SCENE_ID,
    });
  }

  const [initial] = useState(() => {
    const stored = loadStoredRundowns();
    const seeded = stored.length ? stored : [createDefaultNewsRundown()];
    if (!stored.length) saveStoredRundowns(seeded);
    let activeId: string | null = null;
    try {
      activeId = localStorage.getItem(ACTIVE_RUNDOWN_STORAGE_KEY);
    } catch {
      activeId = null;
    }
    const active = seeded.find((r) => r.id === activeId) ?? seeded[0];
    return { rundowns: seeded, active };
  });

  const [rundowns, setRundowns] = useState<Rundown[]>(initial.rundowns);
  const [snapshot, setSnapshot] = useState<RundownSnapshot>(() =>
    engineRef.current!.getSnapshot(),
  );
  const rundownsRef = useRef(rundowns);
  rundownsRef.current = rundowns;

  // Load the active rundown into the engine once, on mount.
  useEffect(() => {
    const engine = engineRef.current!;
    engine.load(initial.active);
    setSnapshot(engine.getSnapshot());
    return () => {
      engine.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist the library and the active rundown id.
  useEffect(() => {
    saveStoredRundowns(rundowns);
  }, [rundowns]);

  useEffect(() => {
    try {
      if (snapshot.rundown) {
        localStorage.setItem(ACTIVE_RUNDOWN_STORAGE_KEY, snapshot.rundown.id);
      }
    } catch {
      // Persistence is best-effort.
    }
  }, [snapshot.rundown]);

  // Live snapshot refresh while the rundown is doing anything.
  useEffect(() => {
    if (
      snapshot.status !== 'running' &&
      snapshot.status !== 'paused' &&
      snapshot.status !== 'interrupted'
    ) {
      return;
    }
    const id = window.setInterval(() => {
      setSnapshot(engineRef.current!.getSnapshot());
    }, 250);
    return () => window.clearInterval(id);
  }, [snapshot.status]);

  const refresh = useCallback(() => {
    setSnapshot(engineRef.current!.getSnapshot());
  }, []);

  const updateLibrary = useCallback(
    (next: Rundown[], activeId?: string) => {
      setRundowns(next);
      if (activeId) {
        const active = next.find((r) => r.id === activeId);
        if (active) {
          engineRef.current!.load(active);
          refresh();
        }
      } else {
        refresh();
      }
    },
    [refresh],
  );

  const loadRundown = useCallback(
    (id: string): boolean => {
      const target = rundownsRef.current.find((r) => r.id === id);
      if (!target) return false;
      engineRef.current!.load(target);
      refresh();
      return true;
    },
    [refresh],
  );

  const createRundown = useCallback(
    (name?: string): Rundown => {
      const stamp = nowIso();
      const rundown: Rundown = {
        id: newRundownId(),
        name: name?.trim() || 'New Rundown',
        segments: [],
        repeat: false,
        repeatCount: null,
        createdAt: stamp,
        updatedAt: stamp,
      };
      const next = [...rundownsRef.current, rundown];
      updateLibrary(next, rundown.id);
      return rundown;
    },
    [updateLibrary],
  );

  const duplicateRundown = useCallback(
    (id: string): Rundown | null => {
      const source = rundownsRef.current.find((r) => r.id === id);
      if (!source) return null;
      const stamp = nowIso();
      const copy: Rundown = {
        ...source,
        id: newRundownId(),
        name: `${source.name} copy`,
        segments: source.segments.map((s) => ({ ...s, id: newSegmentId() })),
        createdAt: stamp,
        updatedAt: stamp,
      };
      const at = rundownsRef.current.findIndex((r) => r.id === id);
      const next = [...rundownsRef.current];
      next.splice(at + 1, 0, copy);
      updateLibrary(next, copy.id);
      return copy;
    },
    [updateLibrary],
  );

  const renameRundown = useCallback(
    (id: string, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const next = rundownsRef.current.map((r) =>
        r.id === id ? { ...r, name: trimmed, updatedAt: nowIso() } : r,
      );
      updateLibrary(next);
      if (engineRef.current!.getRundown()?.id === id) {
        engineRef.current!.load(next.find((r) => r.id === id)!);
        refresh();
      }
    },
    [refresh, updateLibrary],
  );

  const deleteRundown = useCallback(
    (id: string) => {
      const next = rundownsRef.current.filter((r) => r.id !== id);
      if (next.length === rundownsRef.current.length) return;
      if (engineRef.current!.getRundown()?.id === id) {
        engineRef.current!.stop();
        if (next.length) engineRef.current!.load(next[0]);
      }
      setRundowns(next);
      refresh();
    },
    [refresh],
  );

  const loadDefaultRundown = useCallback((): Rundown => {
    const rundown = createDefaultNewsRundown();
    const next = [...rundownsRef.current, rundown];
    updateLibrary(next, rundown.id);
    return rundown;
  }, [updateLibrary]);

  const mutateLoaded = useCallback(
    (mutate: (rundown: Rundown) => Rundown): Rundown | null => {
      const loaded = engineRef.current!.getRundown();
      if (!loaded) return null;
      const updated = { ...mutate(loaded), updatedAt: nowIso() };
      const next = rundownsRef.current.map((r) => (r.id === updated.id ? updated : r));
      setRundowns(next);
      // Reloading resets the engine clock, so only reload when idle or
      // finished; mid-show edits apply to the library and take effect on
      // the next start.
      const status = engineRef.current!.getStatus();
      if (status === 'idle' || status === 'finished') {
        engineRef.current!.load(updated);
      }
      refresh();
      return updated;
    },
    [refresh],
  );

  const addSegment = useCallback(
    (segment: Omit<RundownSegment, 'id'>): RundownSegment | null => {
      const added: RundownSegment = { ...segment, id: newSegmentId() };
      const updated = mutateLoaded((r) => ({ ...r, segments: [...r.segments, added] }));
      return updated ? added : null;
    },
    [mutateLoaded],
  );

  const updateSegment = useCallback(
    (segmentId: string, updates: Partial<RundownSegment>) => {
      mutateLoaded((r) => ({
        ...r,
        segments: r.segments.map((s) =>
          s.id === segmentId ? { ...s, ...updates, id: s.id } : s,
        ),
      }));
    },
    [mutateLoaded],
  );

  const removeSegment = useCallback(
    (segmentId: string) => {
      mutateLoaded((r) => ({ ...r, segments: r.segments.filter((s) => s.id !== segmentId) }));
    },
    [mutateLoaded],
  );

  const moveSegment = useCallback(
    (segmentId: string, direction: -1 | 1) => {
      mutateLoaded((r) => {
        const at = r.segments.findIndex((s) => s.id === segmentId);
        const to = at + direction;
        if (at < 0 || to < 0 || to >= r.segments.length) return r;
        const next = [...r.segments];
        [next[at], next[to]] = [next[to], next[at]];
        return { ...r, segments: next };
      });
    },
    [mutateLoaded],
  );

  const setRepeat = useCallback(
    (repeat: boolean, repeatCount: number | null = null) => {
      mutateLoaded((r) => ({ ...r, repeat, repeatCount }));
    },
    [mutateLoaded],
  );

  const wrapAction = useCallback(
    (fn: (engine: RundownEngine) => boolean | void): boolean => {
      const result = fn(engineRef.current!);
      refresh();
      return result !== false;
    },
    [refresh],
  );

  const start = useCallback(() => wrapAction((e) => e.start()), [wrapAction]);
  const startAt = useCallback((index: number) => wrapAction((e) => e.startAt(index)), [wrapAction]);
  const pause = useCallback(() => wrapAction((e) => e.pause()), [wrapAction]);
  const resume = useCallback(() => wrapAction((e) => e.resume()), [wrapAction]);
  const stop = useCallback(() => wrapAction((e) => e.stop()), [wrapAction]);
  const next = useCallback(() => wrapAction((e) => e.next()), [wrapAction]);
  const previous = useCallback(() => wrapAction((e) => e.previous()), [wrapAction]);
  const goTo = useCallback((index: number) => wrapAction((e) => e.goTo(index)), [wrapAction]);
  const skipWait = useCallback(() => wrapAction((e) => e.skipWait()), [wrapAction]);
  const interrupt = useCallback(
    (emergencySceneId?: string) => wrapAction((e) => e.interrupt(emergencySceneId)),
    [wrapAction],
  );
  const resumeFromInterrupt = useCallback(
    () => wrapAction((e) => e.resumeFromInterrupt()),
    [wrapAction],
  );

  const problems = useMemo(
    () => (snapshot.rundown ? validateRundown(snapshot.rundown) : []),
    [snapshot.rundown],
  );

  return useMemo(
    () => ({
      rundowns,
      rundown: snapshot.rundown,
      snapshot,
      status: snapshot.status,
      problems,
      loadRundown,
      createRundown,
      duplicateRundown,
      renameRundown,
      deleteRundown,
      loadDefaultRundown,
      addSegment,
      updateSegment,
      removeSegment,
      moveSegment,
      setRepeat,
      start,
      startAt,
      pause,
      resume,
      stop,
      next,
      previous,
      goTo,
      skipWait,
      interrupt,
      resumeFromInterrupt,
    }),
    [
      rundowns,
      snapshot,
      problems,
      loadRundown,
      createRundown,
      duplicateRundown,
      renameRundown,
      deleteRundown,
      loadDefaultRundown,
      addSegment,
      updateSegment,
      removeSegment,
      moveSegment,
      setRepeat,
      start,
      startAt,
      pause,
      resume,
      stop,
      next,
      previous,
      goTo,
      skipWait,
      interrupt,
      resumeFromInterrupt,
    ],
  );
};
