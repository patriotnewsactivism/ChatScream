/**
 * useDirectorMode — state for the dedicated Android Director Mode surface.
 *
 * Owns the mode switch, the production lock, the preview selection (which
 * scene the Preview monitor — and the next TAKE — is showing, distinct from
 * the on-air program scene), the transition type, and the tap mode.
 *
 * Persistence contract (do not break the pattern from useScenes):
 * - `enabled`, `locked`, `tapMode` and `transition` persist in localStorage
 *   so a phone used as a dedicated director comes back in the same state.
 *   A corrupt or missing value falls back to the safe default (mode off,
 *   unlocked, preview-first, cut).
 * - `previewSceneId` is session-only: it is validated against the live
 *   scene library by the surface, and a stale id after reload must never
 *   resurrect a deleted scene.
 * - The production lock is engaged with one tap and released only through
 *   `unlock()`, which the surface calls after a press-and-hold
 *   (DIRECTOR_UNLOCK_HOLD_MS). Nothing in this hook auto-unlocks.
 */
import { useCallback, useEffect, useState } from 'react';

export type DirectorTapMode = 'preview-first' | 'direct-take';
export type DirectorTransition = 'cut' | 'mix';
export type DirectorOrientation = 'portrait' | 'landscape';

/** How long the unlock control must be held before the lock releases. */
export const DIRECTOR_UNLOCK_HOLD_MS = 1000;

export const DIRECTOR_ENABLED_STORAGE_KEY = 'chatscream.director.enabled.v1';
export const DIRECTOR_LOCKED_STORAGE_KEY = 'chatscream.director.locked.v1';
export const DIRECTOR_TAP_MODE_STORAGE_KEY = 'chatscream.director.tap-mode.v1';
export const DIRECTOR_TRANSITION_STORAGE_KEY = 'chatscream.director.transition.v1';

const readStoredBoolean = (key: string, fallback: boolean): boolean => {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw === '1') return true;
    if (raw === '0') return false;
    return fallback;
  } catch {
    return fallback;
  }
};

const writeStoredBoolean = (key: string, value: boolean): void => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // A full or blocked quota costs persistence, not the session.
  }
};

const isTapMode = (v: unknown): v is DirectorTapMode =>
  v === 'preview-first' || v === 'direct-take';

const isTransition = (v: unknown): v is DirectorTransition => v === 'cut' || v === 'mix';

const readStoredEnum = <T,>(
  key: string,
  guard: (v: unknown) => v is T,
  fallback: T,
): T => {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw !== null && guard(raw) ? raw : fallback;
  } catch {
    return fallback;
  }
};

const writeStoredString = (key: string, value: string): void => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // A full or blocked quota costs persistence, not the session.
  }
};

const readOrientation = (): DirectorOrientation => {
  if (typeof window === 'undefined') return 'portrait';
  return window.innerWidth >= window.innerHeight ? 'landscape' : 'portrait';
};

export interface UseDirectorModeResult {
  /** Whether the Director Mode surface is showing instead of the studio. */
  enabled: boolean;
  setEnabled: (value: boolean) => void;
  toggleEnabled: () => void;
  /** Production lock: while locked, scene switches and TAKE are blocked. */
  locked: boolean;
  lock: () => void;
  /** Release the lock. The surface only calls this after a press-and-hold. */
  unlock: () => void;
  /** Scene id the Preview monitor is showing, or null to mirror program. */
  previewSceneId: string | null;
  setPreviewSceneId: (id: string | null) => void;
  transition: DirectorTransition;
  setTransition: (transition: DirectorTransition) => void;
  /** `preview-first`: tap selects preview, tap again (or TAKE) goes live.
   *  `direct-take`: one tap cuts the scene live immediately. */
  tapMode: DirectorTapMode;
  setTapMode: (mode: DirectorTapMode) => void;
  orientation: DirectorOrientation;
  isLandscape: boolean;
}

export const useDirectorMode = (): UseDirectorModeResult => {
  const [enabled, setEnabledState] = useState(() =>
    readStoredBoolean(DIRECTOR_ENABLED_STORAGE_KEY, false),
  );
  const [locked, setLockedState] = useState(() =>
    readStoredBoolean(DIRECTOR_LOCKED_STORAGE_KEY, false),
  );
  const [previewSceneId, setPreviewSceneId] = useState<string | null>(null);
  const [transition, setTransitionState] = useState<DirectorTransition>(() =>
    readStoredEnum(DIRECTOR_TRANSITION_STORAGE_KEY, isTransition, 'cut'),
  );
  const [tapMode, setTapModeState] = useState<DirectorTapMode>(() =>
    readStoredEnum(DIRECTOR_TAP_MODE_STORAGE_KEY, isTapMode, 'preview-first'),
  );
  const [orientation, setOrientation] = useState<DirectorOrientation>(readOrientation);

  useEffect(() => {
    const handleResize = () => setOrientation(readOrientation());
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    };
  }, []);

  const setEnabled = useCallback((value: boolean) => {
    setEnabledState(value);
    writeStoredBoolean(DIRECTOR_ENABLED_STORAGE_KEY, value);
  }, []);

  const toggleEnabled = useCallback(() => {
    setEnabledState((prev) => {
      writeStoredBoolean(DIRECTOR_ENABLED_STORAGE_KEY, !prev);
      return !prev;
    });
  }, []);

  const lock = useCallback(() => {
    setLockedState(true);
    writeStoredBoolean(DIRECTOR_LOCKED_STORAGE_KEY, true);
  }, []);

  const unlock = useCallback(() => {
    setLockedState(false);
    writeStoredBoolean(DIRECTOR_LOCKED_STORAGE_KEY, false);
  }, []);

  const setTransition = useCallback((next: DirectorTransition) => {
    setTransitionState(next);
    writeStoredString(DIRECTOR_TRANSITION_STORAGE_KEY, next);
  }, []);

  const setTapMode = useCallback((next: DirectorTapMode) => {
    setTapModeState(next);
    writeStoredString(DIRECTOR_TAP_MODE_STORAGE_KEY, next);
  }, []);

  return {
    enabled,
    setEnabled,
    toggleEnabled,
    locked,
    lock,
    unlock,
    previewSceneId,
    setPreviewSceneId,
    transition,
    setTransition,
    tapMode,
    setTapMode,
    orientation,
    isLandscape: orientation === 'landscape',
  };
};
