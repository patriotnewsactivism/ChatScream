/**
 * Director Mode shortcut configuration.
 *
 * Director Mode ships with four scene shortcut slots the director can bind
 * to any scene, plus the fixed action buttons (Take / Mic / Clip / Mark)
 * that live in the shortcut bar. The binding is the configurable part: a
 * slot remembers a scene id + the scene name it was bound from, so the bar
 * keeps a sensible label even after the scene is renamed (re-bind to pick
 * the new name up).
 *
 * Persistence contract: localStorage key `chatscream.director.shortcuts.v1`
 * holds a DirectorShortcut[] array. A missing, corrupt or wrong-shaped
 * value falls back to four empty slots — a bad slot config must never take
 * the director surface down.
 */

export const DIRECTOR_SHORTCUTS_STORAGE_KEY = 'chatscream.director.shortcuts.v1';
export const DIRECTOR_SCENE_SLOT_COUNT = 4;

export interface DirectorShortcut {
  /** Stable slot id: `slot-1` … `slot-4`. */
  id: string;
  /** Scene id the slot is bound to, or null when the slot is empty. */
  sceneId: string | null;
  /** Scene name captured at bind time, for the button label. */
  sceneName: string | null;
}

export const createDefaultDirectorShortcuts = (): DirectorShortcut[] =>
  Array.from({ length: DIRECTOR_SCENE_SLOT_COUNT }, (_, i) => ({
    id: `slot-${i + 1}`,
    sceneId: null,
    sceneName: null,
  }));

const isShortcut = (v: unknown): v is DirectorShortcut => {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<DirectorShortcut>;
  return (
    typeof s.id === 'string' &&
    (s.sceneId === null || typeof s.sceneId === 'string') &&
    (s.sceneName === null || typeof s.sceneName === 'string')
  );
};

export const loadDirectorShortcuts = (): DirectorShortcut[] => {
  if (typeof window === 'undefined') return createDefaultDirectorShortcuts();
  try {
    const raw = localStorage.getItem(DIRECTOR_SHORTCUTS_STORAGE_KEY);
    if (!raw) return createDefaultDirectorShortcuts();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return createDefaultDirectorShortcuts();
    const valid = parsed.filter(isShortcut);
    if (valid.length !== DIRECTOR_SCENE_SLOT_COUNT) return createDefaultDirectorShortcuts();
    return valid;
  } catch {
    return createDefaultDirectorShortcuts();
  }
};

export const saveDirectorShortcuts = (shortcuts: DirectorShortcut[]): void => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(DIRECTOR_SHORTCUTS_STORAGE_KEY, JSON.stringify(shortcuts));
  } catch {
    // A full or blocked quota costs persistence, not the session.
  }
};

/** Bind a scene to a slot. Unknown slot ids return the list unchanged. */
export const assignShortcutScene = (
  shortcuts: DirectorShortcut[],
  slotId: string,
  scene: { id: string; name: string },
): DirectorShortcut[] =>
  shortcuts.map((s) =>
    s.id === slotId ? { ...s, sceneId: scene.id, sceneName: scene.name } : s,
  );

/** Empty a slot. Unknown slot ids return the list unchanged. */
export const clearShortcutSlot = (
  shortcuts: DirectorShortcut[],
  slotId: string,
): DirectorShortcut[] =>
  shortcuts.map((s) => (s.id === slotId ? { ...s, sceneId: null, sceneName: null } : s));

export const isShortcutAssigned = (shortcut: DirectorShortcut): boolean =>
  shortcut.sceneId !== null;

/** Button label for a slot: the bound scene name, or its empty-slot label. */
export const describeShortcut = (shortcut: DirectorShortcut): string =>
  shortcut.sceneName ?? `Slot ${shortcut.id.replace('slot-', '')}`;
