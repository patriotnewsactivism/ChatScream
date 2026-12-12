import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Scene, SceneSource, SceneTransition } from '../types';
import { loadSceneSnapshot, saveSceneSnapshot } from '../services/sceneAutosave';

/**
 * The one authoritative scene-management system.
 *
 * Owns the scene library, the active (on-air) scene, per-scene transitions,
 * undo/redo and persistence. The dead services/sceneManager.ts (imported by
 * nothing, divergent types, its own storage keys) was removed; its capture
 * capabilities live in services/sourceRegistry.ts and its transition /
 * active-scene tracking were ported here onto these types.
 *
 * Persistence contract (do not break):
 * - Scenes live in localStorage under `chatscream.scenes.v1` — the
 *   synchronously-read authoritative store.
 * - The active scene id lives in the companion key
 *   `chatscream.scenes.active.v1` (the scenes key holds a Scene[] array, so
 *   the active id cannot live inside it without changing its shape).
 * - Every save is mirrored to IndexedDB (services/sceneAutosave.ts). If
 *   localStorage is empty or corrupt on startup, the IndexedDB snapshot is
 *   used to restore the setup after a crash. localStorage always wins when
 *   it has usable data.
 * - Switching scenes only changes which scene id is active. The compositor
 *   canvas and its captureStream — the outgoing broadcast connection — are
 *   never recreated by a switch.
 */
export const SCENES_STORAGE_KEY = 'chatscream.scenes.v1';
export const ACTIVE_SCENE_STORAGE_KEY = 'chatscream.scenes.active.v1';

const CANVAS_W = 1280;
const CANVAS_H = 720;

export const DEFAULT_SCENE_TRANSITION: SceneTransition = {
  type: 'fade',
  duration: 400,
  easing: 'ease-in-out',
};

const HISTORY_LIMIT = 50;

const nowIso = () => new Date().toISOString();

const full = (
  id: string,
  type: SceneSource['type'],
  extra: Partial<SceneSource> = {},
): SceneSource => ({
  id,
  type,
  x: 0,
  y: 0,
  width: CANVAS_W,
  height: CANVAS_H,
  zIndex: 1,
  opacity: 1,
  isVisible: true,
  ...extra,
});

/**
 * Shipped starting set. These are seeded into the user's editable collection on
 * first run rather than rendered from a frozen constant, so renaming or
 * reordering them behaves the same as for a scene the user made themselves.
 */
const cameraScene: Scene = {
  id: 'camera-only',
  name: 'Camera',
  transition: { ...DEFAULT_SCENE_TRANSITION },
  sources: [full('cam-1', 'camera')],
};

const screenScene: Scene = {
  id: 'screen-cam-pip',
  name: 'Screen + camera',
  transition: { ...DEFAULT_SCENE_TRANSITION },
  sources: [
    full('screen-1', 'screen'),
    full('cam-1', 'camera', { x: 928, y: 504, width: 320, height: 180, zIndex: 2 }),
  ],
};

const slate = (id: string, name: string): Scene => ({
  id,
  name,
  transition: { ...DEFAULT_SCENE_TRANSITION },
  sources: [
    full('slate-title', 'text', { name, x: 496, y: 331, width: 400, height: 48 }),
  ],
});

export const DEFAULT_SCENES: Scene[] = [
  cameraScene,
  screenScene,
  slate('brb', 'Be right back'),
];

// Match the original saved presets so existing installations get the clean
// layouts while renamed, duplicated, and edited scenes keep their content.
const legacyImage = (photo: string) =>
  full('bg-1', 'image', { url: `https://images.unsplash.com/photo-${photo}` });

const legacyPresets: { previous: Scene; replacement: Scene }[] = [
  { previous: { ...cameraScene, name: 'Camera Only' }, replacement: cameraScene },
  {
    previous: {
      ...screenScene,
      name: 'Screen + Cam PIP',
      sources: [
        full('screen-1', 'screen'),
        full('cam-1', 'camera', { x: 960, y: 540, width: 320, height: 180, zIndex: 2 }),
      ],
    },
    replacement: screenScene,
  },
  {
    previous: {
      ...slate('starting-soon', 'Starting Soon'),
      sources: [
        legacyImage('1557683316-973673baf926'),
        full('text-1', 'text', { x: 440, y: 300, width: 400, height: 100, zIndex: 2 }),
      ],
    },
    replacement: slate('starting-soon', 'Starting soon'),
  },
  {
    previous: {
      ...slate('brb', 'BRB'),
      sources: [
        legacyImage('1557682250-33bd709cbe85'),
        full('text-brb', 'text', { x: 500, y: 300, width: 280, height: 80, zIndex: 2 }),
      ],
    },
    replacement: DEFAULT_SCENES[2],
  },
  {
    previous: {
      ...cameraScene,
      id: 'just-chatting',
      name: 'Just Chatting',
      sources: [
        legacyImage('1557682224-5b8590cd9ec5'),
        full('cam-1', 'camera', { x: 50, y: 50, width: 800, height: 450, zIndex: 2 }),
      ],
    },
    replacement: { ...cameraScene, id: 'just-chatting', name: 'Just chatting' },
  },
];

const refreshDefaultScene = (scene: Scene): Scene =>
  legacyPresets.find(({ previous }) =>
    scene.id === previous.id &&
    scene.name === previous.name &&
    !scene.createdAt &&
    !scene.updatedAt &&
    JSON.stringify(scene.sources) === JSON.stringify(previous.sources) &&
    JSON.stringify(scene.transition) === JSON.stringify(previous.transition),
  )?.replacement ?? scene;

const isScene = (v: unknown): v is Scene => {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<Scene>;
  return typeof s.id === 'string' && typeof s.name === 'string' && Array.isArray(s.sources);
};

const readStored = (): Scene[] | null => {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SCENES_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const scenes = parsed.filter(isScene).map(refreshDefaultScene);
    return scenes.length ? scenes : null;
  } catch {
    return null;
  }
};

const readStoredActiveId = (scenes: Scene[] | null): string | null => {
  if (typeof window === 'undefined' || !scenes) return null;
  try {
    const id = localStorage.getItem(ACTIVE_SCENE_STORAGE_KEY);
    return id && scenes.some((s) => s.id === id) ? id : null;
  } catch {
    return null;
  }
};

const newId = () => `scene_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

interface LayoutSnapshot {
  scenes: Scene[];
  activeSceneId: string | null;
}

export interface UseScenesResult {
  scenes: Scene[];
  /** Id of the scene currently on air, or null when none is selected. */
  activeSceneId: string | null;
  /** The scene currently on air, resolved from the library by id. */
  activeScene: Scene | null;
  addScene: (name?: string) => Scene;
  duplicateScene: (id: string) => Scene | null;
  renameScene: (id: string, name: string) => void;
  deleteScene: (id: string) => void;
  moveScene: (id: string, direction: -1 | 1) => void;
  resetScenes: () => void;
  /** Select the on-air scene by id (null clears it). Unknown ids are ignored. */
  setActiveScene: (id: string | null) => void;
  /** Switch the on-air scene. Returns false when the id is unknown. */
  switchScene: (id: string) => boolean;
  setSceneTransition: (id: string, transition: SceneTransition) => void;
  /**
   * Add a source to a scene (Phase 2, item 9: guest cameras become
   * selectable scene sources). Returns the added source, or the existing
   * one when the scene already has a source bound to the same deviceId
   * (re-adding a connected guest is a no-op, not a duplicate). Returns
   * null when the scene id is unknown.
   */
  addSourceToScene: (
    sceneId: string,
    source: Omit<SceneSource, 'id' | 'x' | 'y' | 'width' | 'height' | 'zIndex' | 'opacity' | 'isVisible'> &
      Partial<Pick<SceneSource, 'x' | 'y' | 'width' | 'height' | 'zIndex' | 'opacity' | 'isVisible'>>,
  ) => SceneSource | null;
  /** Remove a source from a scene. Returns false when scene/source unknown. */
  removeSourceFromScene: (sceneId: string, sourceId: string) => boolean;
  /**
   * Insert a scene, or replace the one with the same id (guest stage
   * layouts). An undoable edit; does not change which scene is on air.
   */
  upsertScene: (scene: Scene) => void;
  /** Replace the whole library (used when applying a saved project). */
  loadScenes: (scenes: Scene[], activeSceneId?: string | null) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

export const useScenes = (): UseScenesResult => {
  const [initial] = useState(() => {
    const stored = readStored();
    return {
      scenes: stored ?? DEFAULT_SCENES,
      activeSceneId: readStoredActiveId(stored),
      hadStored: stored !== null,
    };
  });
  const [scenes, setScenes] = useState<Scene[]>(initial.scenes);
  const [activeSceneId, setActiveSceneIdState] = useState<string | null>(initial.activeSceneId);
  // Bump to re-render after a history change; canUndo/canRedo read the refs.
  const [historyTick, setHistoryTick] = useState(0);

  // Latest-value mirrors, updated synchronously inside every mutation so
  // mutations stay correct when invoked more than once before a re-render
  // (a loop, or a batched handler) instead of closing over stale render
  // state. React state is still the source of truth for rendering.
  const scenesRef = useRef(scenes);
  const activeIdRef = useRef(activeSceneId);
  const pastRef = useRef<LayoutSnapshot[]>([]);
  const futureRef = useRef<LayoutSnapshot[]>([]);

  // Until the IndexedDB crash-restore attempt has resolved, the IndexedDB
  // mirror write must not run — it would overwrite the crash snapshot with
  // the freshly seeded defaults before the restore could read it. This is
  // state (not a ref) so flipping it re-runs the persistence effect for any
  // edits made while the restore was in flight.
  const [idbReady, setIdbReady] = useState(initial.hadStored);

  // Crash restoration: localStorage empty or corrupt — try the IndexedDB mirror.
  useEffect(() => {
    if (initial.hadStored) return;
    let cancelled = false;
    void loadSceneSnapshot().then((snapshot) => {
      if (cancelled) return;
      if (snapshot) {
        const valid = snapshot.scenes.filter(isScene).map(refreshDefaultScene);
        if (valid.length) {
          scenesRef.current = valid;
          activeIdRef.current =
            snapshot.activeSceneId && valid.some((s) => s.id === snapshot.activeSceneId)
              ? snapshot.activeSceneId
              : null;
          setScenes(valid);
          setActiveSceneIdState(activeIdRef.current);
        }
      }
      setIdbReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [initial.hadStored]);

  // Autosave: localStorage is authoritative, IndexedDB is the crash mirror.
  // Only the mirror write waits for the restore: localStorage was empty or
  // corrupt in that path, so writing the current layout there immediately is
  // harmless, while mirroring defaults to IndexedDB first would destroy the
  // crash snapshot the restore is about to read.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(SCENES_STORAGE_KEY, JSON.stringify(scenes));
      if (activeSceneId) {
        localStorage.setItem(ACTIVE_SCENE_STORAGE_KEY, activeSceneId);
      } else {
        localStorage.removeItem(ACTIVE_SCENE_STORAGE_KEY);
      }
    } catch {
      // A full or blocked quota costs persistence, not the session.
    }
    if (!idbReady) return;
    void saveSceneSnapshot({ scenes, activeSceneId, savedAt: nowIso() });
  }, [scenes, activeSceneId, idbReady]);

  /**
   * Apply a layout edit: record the current layout for undo, clear the redo
   * stack, then set the new layout. Scene *switching* deliberately does not
   * go through here — going on air is a live action, not an edit.
   */
  const applyLayout = useCallback((nextScenes: Scene[], nextActiveId: string | null) => {
    pastRef.current = [
      ...pastRef.current,
      { scenes: scenesRef.current, activeSceneId: activeIdRef.current },
    ].slice(-HISTORY_LIMIT);
    futureRef.current = [];
    scenesRef.current = nextScenes;
    activeIdRef.current = nextActiveId;
    setScenes(nextScenes);
    setActiveSceneIdState(nextActiveId);
    setHistoryTick((t) => t + 1);
  }, []);

  const activeScene = useMemo(
    () => scenes.find((s) => s.id === activeSceneId) ?? null,
    [scenes, activeSceneId],
  );

  const addScene = useCallback(
    (name?: string) => {
      const stamp = nowIso();
      const scene: Scene = {
        id: newId(),
        name: name?.trim() || 'New Scene',
        transition: { ...DEFAULT_SCENE_TRANSITION },
        sources: [full('cam-1', 'camera')],
        createdAt: stamp,
        updatedAt: stamp,
      };
      applyLayout([...scenesRef.current, scene], activeIdRef.current);
      return scene;
    },
    [applyLayout],
  );

  const duplicateScene = useCallback(
    (id: string) => {
      const scenes = scenesRef.current;
      const source = scenes.find((s) => s.id === id);
      if (!source) return null;
      const stamp = nowIso();
      const copy: Scene = {
        ...source,
        id: newId(),
        name: `${source.name} copy`,
        transition: source.transition ? { ...source.transition } : { ...DEFAULT_SCENE_TRANSITION },
        sources: source.sources.map((src) => ({
          ...src,
          crop: src.crop ? { ...src.crop } : undefined,
        })),
        createdAt: stamp,
        updatedAt: stamp,
      };
      const at = scenes.findIndex((s) => s.id === id);
      const next = [...scenes];
      next.splice(at + 1, 0, copy);
      applyLayout(next, activeIdRef.current);
      return copy;
    },
    [applyLayout],
  );

  const renameScene = useCallback(
    (id: string, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      applyLayout(
        scenesRef.current.map((s) =>
          s.id === id ? { ...s, name: trimmed, updatedAt: nowIso() } : s,
        ),
        activeIdRef.current,
      );
    },
    [applyLayout],
  );

  const deleteScene = useCallback(
    (id: string) => {
      const scenes = scenesRef.current;
      if (!scenes.some((s) => s.id === id)) return;
      applyLayout(
        scenes.filter((s) => s.id !== id),
        activeIdRef.current === id ? null : activeIdRef.current,
      );
    },
    [applyLayout],
  );

  const moveScene = useCallback(
    (id: string, direction: -1 | 1) => {
      const scenes = scenesRef.current;
      const at = scenes.findIndex((s) => s.id === id);
      const to = at + direction;
      if (at < 0 || to < 0 || to >= scenes.length) return;
      const next = [...scenes];
      [next[at], next[to]] = [next[to], next[at]];
      applyLayout(next, activeIdRef.current);
    },
    [applyLayout],
  );

  const resetScenes = useCallback(() => {
    applyLayout(DEFAULT_SCENES, null);
  }, [applyLayout]);

  const setActiveScene = useCallback((id: string | null) => {
    if (id !== null && !scenesRef.current.some((s) => s.id === id)) return;
    activeIdRef.current = id;
    setActiveSceneIdState(id);
  }, []);

  const switchScene = useCallback((id: string) => {
    if (!scenesRef.current.some((s) => s.id === id)) return false;
    // A switch only changes which scene is live. It touches no scene
    // content, no canvas and no broadcast connection, and it is not an
    // undoable edit.
    activeIdRef.current = id;
    setActiveSceneIdState(id);
    return true;
  }, []);

  const setSceneTransition = useCallback(
    (id: string, transition: SceneTransition) => {
      if (!scenesRef.current.some((s) => s.id === id)) return;
      applyLayout(
        scenesRef.current.map((s) =>
          s.id === id ? { ...s, transition: { ...transition }, updatedAt: nowIso() } : s,
        ),
        activeIdRef.current,
      );
    },
    [applyLayout],
  );

  const loadScenes = useCallback(
    (nextScenes: Scene[], nextActiveId: string | null = null) => {
      const valid = nextScenes.filter(isScene);
      if (!valid.length) return;
      applyLayout(
        valid,
        nextActiveId && valid.some((s) => s.id === nextActiveId) ? nextActiveId : null,
      );
    },
    [applyLayout],
  );

  const addSourceToScene = useCallback(
    (
      sceneId: string,
      source: Omit<SceneSource, 'id' | 'x' | 'y' | 'width' | 'height' | 'zIndex' | 'opacity' | 'isVisible'> &
        Partial<Pick<SceneSource, 'x' | 'y' | 'width' | 'height' | 'zIndex' | 'opacity' | 'isVisible'>>,
    ): SceneSource | null => {
      const scenes = scenesRef.current;
      const scene = scenes.find((s) => s.id === sceneId);
      if (!scene) return null;
      // A source already bound to this device (same guest reconnecting) is
      // re-selected, not duplicated.
      if (source.deviceId) {
        const existing = scene.sources.find((s) => s.deviceId === source.deviceId);
        if (existing) return existing;
      }
      const maxZ = scene.sources.reduce((m, s) => Math.max(m, s.zIndex), 0);
      const added: SceneSource = {
        id: `src_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        x: 0,
        y: 0,
        width: CANVAS_W,
        height: CANVAS_H,
        zIndex: maxZ + 1,
        opacity: 1,
        isVisible: true,
        ...source,
      };
      applyLayout(
        scenes.map((s) =>
          s.id === sceneId
            ? { ...s, sources: [...s.sources, added], updatedAt: nowIso() }
            : s,
        ),
        activeIdRef.current,
      );
      return added;
    },
    [applyLayout],
  );

  const upsertScene = useCallback(
    (scene: Scene) => {
      const scenes = scenesRef.current;
      const exists = scenes.some((s) => s.id === scene.id);
      applyLayout(
        exists ? scenes.map((s) => (s.id === scene.id ? scene : s)) : [...scenes, scene],
        activeIdRef.current,
      );
    },
    [applyLayout],
  );

  const removeSourceFromScene = useCallback(
    (sceneId: string, sourceId: string): boolean => {
      const scenes = scenesRef.current;
      const scene = scenes.find((s) => s.id === sceneId);
      if (!scene || !scene.sources.some((s) => s.id === sourceId)) return false;
      applyLayout(
        scenes.map((s) =>
          s.id === sceneId
            ? { ...s, sources: s.sources.filter((src) => src.id !== sourceId), updatedAt: nowIso() }
            : s,
        ),
        activeIdRef.current,
      );
      return true;
    },
    [applyLayout],
  );

  const undo = useCallback(() => {
    const last = pastRef.current[pastRef.current.length - 1];
    if (!last) return;
    futureRef.current = [
      { scenes: scenesRef.current, activeSceneId: activeIdRef.current },
      ...futureRef.current,
    ].slice(0, HISTORY_LIMIT);
    pastRef.current = pastRef.current.slice(0, -1);
    scenesRef.current = last.scenes;
    activeIdRef.current = last.activeSceneId;
    setScenes(last.scenes);
    setActiveSceneIdState(last.activeSceneId);
    setHistoryTick((t) => t + 1);
  }, []);

  const redo = useCallback(() => {
    const next = futureRef.current[0];
    if (!next) return;
    pastRef.current = [
      ...pastRef.current,
      { scenes: scenesRef.current, activeSceneId: activeIdRef.current },
    ].slice(-HISTORY_LIMIT);
    futureRef.current = futureRef.current.slice(1);
    scenesRef.current = next.scenes;
    activeIdRef.current = next.activeSceneId;
    setScenes(next.scenes);
    setActiveSceneIdState(next.activeSceneId);
    setHistoryTick((t) => t + 1);
  }, []);

  return useMemo(
    () => ({
      scenes,
      activeSceneId,
      activeScene,
      addScene,
      duplicateScene,
      renameScene,
      deleteScene,
      moveScene,
      resetScenes,
      setActiveScene,
      switchScene,
      setSceneTransition,
      addSourceToScene,
      removeSourceFromScene,
      upsertScene,
      loadScenes,
      undo,
      redo,
      canUndo: pastRef.current.length > 0,
      canRedo: futureRef.current.length > 0,
    }),
    // History lives in refs, so the linter cannot see that historyTick is
    // the render trigger for canUndo/canRedo — it is intentionally a dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      scenes,
      activeSceneId,
      activeScene,
      addScene,
      duplicateScene,
      renameScene,
      deleteScene,
      moveScene,
      resetScenes,
      setActiveScene,
      switchScene,
      setSceneTransition,
      addSourceToScene,
      removeSourceFromScene,
      upsertScene,
      loadScenes,
      undo,
      redo,
      historyTick,
    ],
  );
};
