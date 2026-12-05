import { describe, expect, it, beforeEach } from 'vitest';
import {
  DIRECTOR_SHORTCUTS_STORAGE_KEY,
  assignShortcutScene,
  clearShortcutSlot,
  createDefaultDirectorShortcuts,
  describeShortcut,
  isShortcutAssigned,
  loadDirectorShortcuts,
  saveDirectorShortcuts,
} from '../directorShortcuts';

describe('directorShortcuts', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults to four empty slots', () => {
    const shortcuts = createDefaultDirectorShortcuts();
    expect(shortcuts).toHaveLength(4);
    expect(shortcuts.map((s) => s.id)).toEqual(['slot-1', 'slot-2', 'slot-3', 'slot-4']);
    expect(shortcuts.every((s) => s.sceneId === null && s.sceneName === null)).toBe(true);
  });

  it('loads defaults when nothing is stored', () => {
    expect(loadDirectorShortcuts()).toEqual(createDefaultDirectorShortcuts());
  });

  it('round-trips assignments through localStorage', () => {
    const assigned = assignShortcutScene(createDefaultDirectorShortcuts(), 'slot-2', {
      id: 'scene-cam',
      name: 'Camera Only',
    });
    saveDirectorShortcuts(assigned);
    const loaded = loadDirectorShortcuts();
    expect(loaded[1]).toEqual({ id: 'slot-2', sceneId: 'scene-cam', sceneName: 'Camera Only' });
    expect(isShortcutAssigned(loaded[1])).toBe(true);
    expect(describeShortcut(loaded[1])).toBe('Camera Only');
    expect(isShortcutAssigned(loaded[0])).toBe(false);
    expect(describeShortcut(loaded[0])).toBe('Slot 1');
  });

  it('falls back to defaults on corrupt or wrong-shaped storage', () => {
    localStorage.setItem(DIRECTOR_SHORTCUTS_STORAGE_KEY, 'not json{');
    expect(loadDirectorShortcuts()).toEqual(createDefaultDirectorShortcuts());

    localStorage.setItem(DIRECTOR_SHORTCUTS_STORAGE_KEY, JSON.stringify([{ id: 'slot-1' }]));
    expect(loadDirectorShortcuts()).toEqual(createDefaultDirectorShortcuts());

    localStorage.setItem(
      DIRECTOR_SHORTCUTS_STORAGE_KEY,
      JSON.stringify([{ id: 'slot-1', sceneId: null, sceneName: null }]),
    );
    expect(loadDirectorShortcuts()).toEqual(createDefaultDirectorShortcuts());
  });

  it('leaves the list unchanged for unknown slot ids', () => {
    const defaults = createDefaultDirectorShortcuts();
    expect(assignShortcutScene(defaults, 'slot-9', { id: 'x', name: 'X' })).toEqual(defaults);
    expect(clearShortcutSlot(defaults, 'slot-9')).toEqual(defaults);
  });

  it('clears a bound slot back to empty', () => {
    const assigned = assignShortcutScene(createDefaultDirectorShortcuts(), 'slot-1', {
      id: 'scene-brb',
      name: 'BRB',
    });
    const cleared = clearShortcutSlot(assigned, 'slot-1');
    expect(cleared[0]).toEqual({ id: 'slot-1', sceneId: null, sceneName: null });
    expect(cleared.slice(1)).toEqual(assigned.slice(1));
  });

  it('rebinding a slot replaces the previous scene', () => {
    const once = assignShortcutScene(createDefaultDirectorShortcuts(), 'slot-3', {
      id: 'a',
      name: 'A',
    });
    const twice = assignShortcutScene(once, 'slot-3', { id: 'b', name: 'B' });
    expect(twice[2]).toEqual({ id: 'slot-3', sceneId: 'b', sceneName: 'B' });
  });
});
