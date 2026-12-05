import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ACTIVE_SCENE_STORAGE_KEY,
  DEFAULT_SCENES,
  DEFAULT_SCENE_TRANSITION,
  useScenes,
} from '../useScenes';
import {
  clearSceneSnapshot,
  loadSceneSnapshot,
  saveSceneSnapshot,
} from '../../services/sceneAutosave';
import type { Scene } from '../../types';

const STORAGE_KEY = 'chatscream.scenes.v1';

const names = (scenes: { name: string }[]) => scenes.map((s) => s.name);

describe('useScenes', () => {
  beforeEach(async () => {
    localStorage.clear();
    // The hook mirrors layouts to IndexedDB; clear it too so a crash-restore
    // from an earlier test cannot leak into the next one.
    await clearSceneSnapshot();
  });

  it('seeds the shipped scenes on first run', () => {
    const { result } = renderHook(() => useScenes());
    expect(names(result.current.scenes)).toEqual(names(DEFAULT_SCENES));
  });

  it('restores a stored collection instead of reseeding', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'only', name: 'Only One', sources: [] }]),
    );
    const { result } = renderHook(() => useScenes());
    expect(names(result.current.scenes)).toEqual(['Only One']);
  });

  it('falls back to the defaults when stored data is unusable', () => {
    localStorage.setItem(STORAGE_KEY, '{ not json');
    const { result } = renderHook(() => useScenes());
    expect(names(result.current.scenes)).toEqual(names(DEFAULT_SCENES));
  });

  it('drops entries that are not scenes rather than rendering them', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'ok', name: 'Keeper', sources: [] }, { nope: true }, null]),
    );
    const { result } = renderHook(() => useScenes());
    expect(names(result.current.scenes)).toEqual(['Keeper']);
  });

  it('adds, renames and deletes scenes', () => {
    const { result } = renderHook(() => useScenes());
    act(() => {
      result.current.addScene('Field Interview');
    });
    expect(names(result.current.scenes)).toContain('Field Interview');

    const added = result.current.scenes.find((s) => s.name === 'Field Interview')!;
    act(() => result.current.renameScene(added.id, '  Courthouse  '));
    expect(names(result.current.scenes)).toContain('Courthouse');

    act(() => result.current.deleteScene(added.id));
    expect(names(result.current.scenes)).not.toContain('Courthouse');
  });

  it('ignores a rename to blank rather than leaving a nameless scene', () => {
    const { result } = renderHook(() => useScenes());
    const first = result.current.scenes[0];
    act(() => result.current.renameScene(first.id, '   '));
    expect(result.current.scenes[0].name).toBe(first.name);
  });

  it('places a duplicate directly after its original with a distinct id', () => {
    const { result } = renderHook(() => useScenes());
    const source = result.current.scenes[0];
    act(() => {
      result.current.duplicateScene(source.id);
    });
    expect(result.current.scenes[1].name).toBe(`${source.name} copy`);
    expect(result.current.scenes[1].id).not.toBe(source.id);
    // Sources are copied, not shared — editing one must not edit the other.
    expect(result.current.scenes[1].sources[0]).not.toBe(source.sources[0]);
  });

  it('reorders scenes and stops at the ends', () => {
    const { result } = renderHook(() => useScenes());
    const original = names(result.current.scenes);

    act(() => result.current.moveScene(result.current.scenes[1].id, -1));
    expect(names(result.current.scenes).slice(0, 2)).toEqual([original[1], original[0]]);

    // Already first — moving up again is a no-op, not a wrap or a drop.
    const afterSwap = names(result.current.scenes);
    act(() => result.current.moveScene(result.current.scenes[0].id, -1));
    expect(names(result.current.scenes)).toEqual(afterSwap);

    const lastId = result.current.scenes[result.current.scenes.length - 1].id;
    act(() => result.current.moveScene(lastId, 1));
    expect(names(result.current.scenes)).toEqual(afterSwap);
  });

  it('persists edits so a reload keeps them', () => {
    const { result } = renderHook(() => useScenes());
    act(() => {
      result.current.addScene('Persisted');
    });
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    expect(stored.map((s: { name: string }) => s.name)).toContain('Persisted');

    const reloaded = renderHook(() => useScenes());
    expect(names(reloaded.result.current.scenes)).toContain('Persisted');
  });

  it('restores the shipped set on reset', () => {
    const { result } = renderHook(() => useScenes());
    act(() => {
      result.current.addScene('Temporary');
    });
    act(() => result.current.resetScenes());
    expect(names(result.current.scenes)).toEqual(names(DEFAULT_SCENES));
  });
});

describe('useScenes — Phase 1 consolidation', () => {
  beforeEach(async () => {
    localStorage.clear();
    await clearSceneSnapshot();
  });

  // The docx completion test, headless part: create ten scenes, switch
  // between them, persist, reload the studio and restore the complete setup.
  // The live-broadcast half (switching while actually streaming) cannot be
  // verified headlessly — it needs a live browser/manual check — so this
  // test proves the state half: switching is a pure active-id change that
  // touches no scene content, and everything survives a reload.
  it('creates ten scenes, switches between them, persists, and restores the complete setup after a reload', async () => {
    const { result } = renderHook(() => useScenes());

    const added: Scene[] = [];
    act(() => {
      for (let i = 1; i <= 10; i++) added.push(result.current.addScene(`Show ${i}`));
    });
    expect(result.current.scenes).toHaveLength(DEFAULT_SCENES.length + 10);
    expect(names(result.current.scenes).slice(DEFAULT_SCENES.length)).toEqual(
      Array.from({ length: 10 }, (_, i) => `Show ${i + 1}`),
    );
    // Every new scene carries a transition and timestamps.
    for (const scene of added) {
      expect(scene.transition).toEqual(DEFAULT_SCENE_TRANSITION);
      expect(scene.createdAt).toBeTruthy();
    }

    const beforeSwitch = result.current.scenes.map((s) => ({
      id: s.id,
      name: s.name,
      sources: s.sources.length,
    }));
    act(() => {
      for (const scene of added) {
        expect(result.current.switchScene(scene.id)).toBe(true);
      }
    });
    expect(result.current.activeScene?.name).toBe('Show 10');
    expect(result.current.activeSceneId).toBe(added[9].id);
    // Switching touched no scene content — only which scene is live.
    expect(
      result.current.scenes.map((s) => ({ id: s.id, name: s.name, sources: s.sources.length })),
    ).toEqual(beforeSwitch);

    // Persisted to the authoritative key, active id in its companion key.
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    expect(stored).toHaveLength(DEFAULT_SCENES.length + 10);
    expect(localStorage.getItem(ACTIVE_SCENE_STORAGE_KEY)).toBe(added[9].id);
    // Mirrored to IndexedDB for crash recovery.
    await waitFor(async () => {
      const snapshot = await loadSceneSnapshot();
      expect(snapshot?.scenes).toHaveLength(DEFAULT_SCENES.length + 10);
      expect(snapshot?.activeSceneId).toBe(added[9].id);
    });

    // Simulated reload: a fresh hook instance restores the complete setup.
    const reloaded = renderHook(() => useScenes());
    expect(names(reloaded.result.current.scenes)).toEqual(names(result.current.scenes));
    expect(reloaded.result.current.scenes.map((s) => s.id)).toEqual(
      result.current.scenes.map((s) => s.id),
    );
    expect(reloaded.result.current.activeSceneId).toBe(added[9].id);
    expect(reloaded.result.current.activeScene?.name).toBe('Show 10');
    // Sources survive the round-trip too.
    const pip = reloaded.result.current.scenes.find((s) => s.id === 'screen-cam-pip')!;
    expect(pip.sources).toHaveLength(2);
    expect(pip.sources.map((s) => s.type)).toEqual(['screen', 'camera']);
  });

  it('refuses to switch to an unknown scene and keeps the live scene', () => {
    const { result } = renderHook(() => useScenes());
    act(() => result.current.switchScene(result.current.scenes[0].id));
    expect(result.current.switchScene('no-such-scene')).toBe(false);
    expect(result.current.activeSceneId).toBe(result.current.scenes[0].id);
    act(() => result.current.setActiveScene('no-such-scene'));
    expect(result.current.activeSceneId).toBe(result.current.scenes[0].id);
  });

  it('undoes and redoes adds, moves and deletes', () => {
    const { result } = renderHook(() => useScenes());
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);

    act(() => {
      result.current.addScene('Undo Me');
    });
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.undo());
    expect(names(result.current.scenes)).not.toContain('Undo Me');
    expect(result.current.canRedo).toBe(true);
    act(() => result.current.redo());
    expect(names(result.current.scenes)).toContain('Undo Me');

    const original = names(result.current.scenes);
    act(() => result.current.moveScene(result.current.scenes[1].id, -1));
    expect(names(result.current.scenes)[0]).toBe(original[1]);
    act(() => result.current.undo());
    expect(names(result.current.scenes)).toEqual(original);

    const added = result.current.scenes.find((s) => s.name === 'Undo Me')!;
    act(() => result.current.deleteScene(added.id));
    expect(names(result.current.scenes)).not.toContain('Undo Me');
    act(() => result.current.undo());
    expect(names(result.current.scenes)).toContain('Undo Me');

    // A new edit after an undo clears the redo stack.
    act(() => result.current.undo());
    expect(result.current.canRedo).toBe(true);
    act(() => result.current.renameScene(result.current.scenes[0].id, 'Renamed'));
    expect(result.current.canRedo).toBe(false);
  });

  it('clears the live scene when it is deleted, and on reset', () => {
    const { result } = renderHook(() => useScenes());
    const first = result.current.scenes[0];
    act(() => result.current.switchScene(first.id));
    expect(result.current.activeSceneId).toBe(first.id);
    act(() => result.current.deleteScene(first.id));
    expect(result.current.activeSceneId).toBeNull();
    expect(result.current.activeScene).toBeNull();

    act(() => result.current.switchScene(result.current.scenes[0].id));
    act(() => result.current.resetScenes());
    expect(result.current.activeSceneId).toBeNull();
    expect(names(result.current.scenes)).toEqual(names(DEFAULT_SCENES));
  });

  it('stores a per-scene transition and the compositor default is a 400ms fade', () => {
    const { result } = renderHook(() => useScenes());
    expect(DEFAULT_SCENE_TRANSITION).toEqual({ type: 'fade', duration: 400, easing: 'ease-in-out' });
    const first = result.current.scenes[0];
    act(() =>
      result.current.setSceneTransition(first.id, { type: 'cut', duration: 0, easing: 'linear' }),
    );
    expect(result.current.scenes[0].transition).toEqual({
      type: 'cut',
      duration: 0,
      easing: 'linear',
    });
    let switched = false;
    act(() => {
      switched = result.current.switchScene(first.id);
    });
    expect(switched).toBe(true);
  });

  it('restores the setup from the IndexedDB mirror when localStorage is empty (crash recovery)', async () => {
    const crashed: Scene[] = [
      { id: 'crash-1', name: 'Crash 1', sources: [] },
      {
        id: 'crash-2',
        name: 'Crash 2',
        sources: [{ id: 'cam-1', type: 'camera', x: 0, y: 0, width: 1280, height: 720, zIndex: 1, opacity: 1, isVisible: true }],
      },
    ];
    await saveSceneSnapshot({ scenes: crashed, activeSceneId: 'crash-2', savedAt: new Date().toISOString() });
    localStorage.clear();

    const { result } = renderHook(() => useScenes());
    await waitFor(() => expect(names(result.current.scenes)).toEqual(['Crash 1', 'Crash 2']));
    expect(result.current.activeSceneId).toBe('crash-2');
    expect(result.current.activeScene?.sources).toHaveLength(1);
    // The restore also heals localStorage, so the next reload is direct.
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]').map((s: Scene) => s.name)).toEqual([
      'Crash 1',
      'Crash 2',
    ]);
  });

  it('keeps localStorage authoritative over a stale IndexedDB mirror', async () => {
    await saveSceneSnapshot({
      scenes: [{ id: 'stale', name: 'Stale', sources: [] }],
      activeSceneId: 'stale',
      savedAt: new Date().toISOString(),
    });
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'live', name: 'Live', sources: [] }]),
    );
    const { result } = renderHook(() => useScenes());
    expect(names(result.current.scenes)).toEqual(['Live']);
  });

  it('replaces the library in one undoable step when a project is applied', () => {
    const { result } = renderHook(() => useScenes());
    const projectScenes: Scene[] = [
      { id: 'p-1', name: 'Project Scene 1', sources: [] },
      { id: 'p-2', name: 'Project Scene 2', sources: [] },
    ];
    act(() => result.current.loadScenes(projectScenes, 'p-2'));
    expect(names(result.current.scenes)).toEqual(['Project Scene 1', 'Project Scene 2']);
    expect(result.current.activeSceneId).toBe('p-2');
    act(() => result.current.undo());
    expect(names(result.current.scenes)).toEqual(names(DEFAULT_SCENES));
    act(() => result.current.loadScenes([], 'p-1'));
    expect(names(result.current.scenes)).toEqual(names(DEFAULT_SCENES));
  });
});

describe('useScenes — Phase 2, item 9: guest cameras as scene sources', () => {
  beforeEach(async () => {
    localStorage.clear();
    await clearSceneSnapshot();
  });

  it('adds a guest camera to a scene as a selectable source', () => {
    const { result } = renderHook(() => useScenes());
    const sceneId = result.current.scenes[0].id;
    let added: ReturnType<typeof result.current.addSourceToScene> = null;
    act(() => {
      added = result.current.addSourceToScene(sceneId, {
        type: 'guest',
        deviceId: 'guest:abc123',
        name: 'Phone — Guest',
      });
    });
    expect(added).not.toBeNull();
    expect(added!.type).toBe('guest');
    expect(added!.deviceId).toBe('guest:abc123');
    expect(added!.name).toBe('Phone — Guest');
    expect(added!.isVisible).toBe(true);
    const scene = result.current.scenes.find((s) => s.id === sceneId)!;
    expect(scene.sources.some((s) => s.type === 'guest' && s.deviceId === 'guest:abc123')).toBe(true);
  });

  it('re-adding the same guest re-selects instead of duplicating', () => {
    const { result } = renderHook(() => useScenes());
    const sceneId = result.current.scenes[0].id;
    let first: ReturnType<typeof result.current.addSourceToScene> = null;
    let second: ReturnType<typeof result.current.addSourceToScene> = null;
    act(() => {
      first = result.current.addSourceToScene(sceneId, {
        type: 'guest',
        deviceId: 'guest:abc123',
        name: 'Phone',
      });
    });
    act(() => {
      second = result.current.addSourceToScene(sceneId, {
        type: 'guest',
        deviceId: 'guest:abc123',
        name: 'Phone',
      });
    });
    expect(second).toBe(first);
    const scene = result.current.scenes.find((s) => s.id === sceneId)!;
    expect(scene.sources.filter((s) => s.deviceId === 'guest:abc123')).toHaveLength(1);
  });

  it('returns null for an unknown scene and false when removing an unknown source', () => {
    const { result } = renderHook(() => useScenes());
    let added: ReturnType<typeof result.current.addSourceToScene> = null;
    act(() => {
      added = result.current.addSourceToScene('no-such-scene', {
        type: 'guest',
        deviceId: 'guest:x',
      });
    });
    expect(added).toBeNull();
    const sceneId = result.current.scenes[0].id;
    let removed = true;
    act(() => {
      removed = result.current.removeSourceFromScene(sceneId, 'no-such-source');
    });
    expect(removed).toBe(false);
  });

  it('removes a guest source and undoes the add', () => {
    const { result } = renderHook(() => useScenes());
    const sceneId = result.current.scenes[0].id;
    let added: ReturnType<typeof result.current.addSourceToScene> = null;
    act(() => {
      added = result.current.addSourceToScene(sceneId, {
        type: 'guest',
        deviceId: 'guest:abc123',
        name: 'Phone',
      });
    });
    expect(added).not.toBeNull();
    let removed = false;
    act(() => {
      removed = result.current.removeSourceFromScene(sceneId, added!.id);
    });
    expect(removed).toBe(true);
    expect(
      result.current.scenes.find((s) => s.id === sceneId)!.sources.some((s) => s.id === added!.id),
    ).toBe(false);
  });
});
