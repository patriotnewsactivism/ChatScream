/**
 * useGuestStage — preview-first guest placement (guest-to-stage feature).
 *
 * Placing a guest never goes straight to air: it builds a staged "Guest
 * Stage" scene (see services/stageLayouts.ts) that the Preview monitor
 * shows (or, in the single-canvas studio, a pending bar with a Take
 * button). take() commits the staged scene into the library and switches
 * program to it with the chosen transition (fade by default).
 */
import { useCallback, useMemo, useState } from 'react';
import type { Scene, SceneTransition } from '../types';
import type { UseScenesResult } from './useScenes';
import {
  applyGuestPlacement,
  DEFAULT_GUEST_PLACEMENT,
  DEFAULT_STAGE_TRANSITION,
  describePlacement,
  guestStageBase,
  onStageGuestIds,
  stageTransition,
  type GuestPlacement,
} from '../services/stageLayouts';

export interface GuestStageState {
  /** The staged (pending) scene, or null when nothing is staged. */
  staged: Scene | null;
  /** Human description of the staged layout. */
  stagedLabel: string | null;
  /** Guest ids on stage in the staged scene. */
  stagedGuestIds: string[];
  /** Guest ids on stage in the program (on-air) scene. */
  programGuestIds: string[];
  transition: SceneTransition;
  setTransitionType: (type: SceneTransition['type']) => void;
  /** Stage a guest with a layout (default: side by side). */
  placeGuest: (guestId: string, displayName: string | undefined, placement?: GuestPlacement) => void;
  /** Stage the guest's removal (host only). */
  removeGuest: (guestId: string) => void;
  /** Commit the staged layout to program. Returns false when nothing is staged. */
  take: () => boolean;
  discard: () => void;
  /** Increments on every take; compositors key their take transition on it. */
  takeNonce: number;
}

export function useGuestStage(sceneLibrary: UseScenesResult): GuestStageState {
  const [staged, setStaged] = useState<Scene | null>(null);
  const [stagedLabel, setStagedLabel] = useState<string | null>(null);
  const [transition, setTransition] = useState<SceneTransition>({ ...DEFAULT_STAGE_TRANSITION });
  const [takeNonce, setTakeNonce] = useState(0);

  const { activeScene, scenes } = sceneLibrary;

  const base = useCallback(
    (): Scene =>
      staged ??
      guestStageBase(activeScene, scenes.find((s) => s.id === 'camera-only') ?? scenes[0] ?? null),
    [staged, activeScene, scenes],
  );

  const placeGuest = useCallback(
    (guestId: string, displayName: string | undefined, placement: GuestPlacement = DEFAULT_GUEST_PLACEMENT) => {
      const next = applyGuestPlacement(base(), { guestId, displayName }, placement);
      setStaged(next);
      setStagedLabel(describePlacement(placement, displayName ?? 'Guest'));
    },
    [base],
  );

  const removeGuest = useCallback(
    (guestId: string) => {
      const from = base();
      if (!onStageGuestIds(from).includes(guestId)) return;
      setStaged(applyGuestPlacement(from, null, { preset: 'host-only' }));
      setStagedLabel('Host only');
    },
    [base],
  );

  const setTransitionType = useCallback((type: SceneTransition['type']) => {
    setTransition(stageTransition(type));
  }, []);

  const take = useCallback((): boolean => {
    if (!staged) return false;
    const committed: Scene = { ...staged, transition: { ...transition } };
    sceneLibrary.upsertScene(committed);
    sceneLibrary.switchScene(committed.id);
    setTakeNonce((n) => n + 1);
    setStaged(null);
    setStagedLabel(null);
    return true;
  }, [staged, transition, sceneLibrary]);

  const discard = useCallback(() => {
    setStaged(null);
    setStagedLabel(null);
  }, []);

  const stagedGuestIds = useMemo(() => onStageGuestIds(staged), [staged]);
  const programGuestIds = useMemo(() => onStageGuestIds(activeScene), [activeScene]);

  return {
    staged,
    stagedLabel,
    stagedGuestIds,
    programGuestIds,
    transition,
    setTransitionType,
    placeGuest,
    removeGuest,
    take,
    discard,
    takeNonce,
  };
}
