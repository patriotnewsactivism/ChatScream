/**
 * Scene transition math (ChatScream Assembly Bible Phase 1, item 2).
 *
 * Pure functions only — no DOM, no canvas — so transition behavior is
 * unit-testable without a browser. The renderer snapshots the outgoing
 * frame and composites it over the incoming frame using the descriptor
 * returned by `describeTransitionFrame`.
 *
 * Vocabulary note: the docx calls the cross-fade a "dissolve" while the
 * per-scene model from Item 1 (`SceneTransition` in types.ts) calls it
 * "fade". Both names are accepted here and mean the same cross-fade;
 * `normalizeTransitionType` maps `dissolve` → `fade`.
 */

import type { SceneTransition } from '../../types';

export type TransitionType = SceneTransition['type'] | 'dissolve';

export type TransitionEasing = SceneTransition['easing'];

/** Map docx/legacy aliases onto the canonical SceneTransition type. */
export function normalizeTransitionType(type: string | undefined | null): SceneTransition['type'] {
  switch (type) {
    case 'dissolve':
    case 'crossfade':
      return 'fade';
    case 'cut':
    case 'fade':
    case 'slide':
    case 'wipe':
    case 'zoom':
      return type;
    default:
      return 'fade';
  }
}

export function applyEasing(progress: number, easing: TransitionEasing): number {
  const p = Math.min(1, Math.max(0, progress));
  switch (easing) {
    case 'linear':
      return p;
    case 'ease-in':
      return p * p * p;
    case 'ease-out':
      return 1 - Math.pow(1 - p, 3);
    case 'ease-in-out':
    default:
      return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
  }
}

/**
 * Effective duration in ms. A `cut`, or any transition with duration <= 0,
 * is instant.
 */
export function transitionDurationMs(transition: SceneTransition | undefined | null): number {
  if (!transition) return 400;
  if (transition.type === 'cut') return 0;
  return Math.max(0, transition.duration ?? 400);
}

/**
 * Eased 0..1 progress of a transition at `elapsedMs`. A cut is complete
 * immediately (progress 1 at any elapsed time).
 */
export function transitionProgress(
  transition: SceneTransition | undefined | null,
  elapsedMs: number,
): number {
  const duration = transitionDurationMs(transition);
  if (duration <= 0) return 1;
  const raw = Math.min(1, Math.max(0, elapsedMs / duration));
  return applyEasing(raw, transition?.easing ?? 'ease-in-out');
}

export interface TransitionLayerTransform {
  /** Opacity multiplier for the layer (0..1). */
  alpha: number;
  /** Translation in output pixels. */
  translateX: number;
  translateY: number;
  /** Uniform scale about the frame center. */
  scale: number;
  /** Visible clip rect in output pixels, or null for the full frame. */
  clip: { x: number; y: number; width: number; height: number } | null;
}

export interface TransitionFrame {
  /** How to draw the outgoing (previous-scene) frame. Null = do not draw. */
  previous: TransitionLayerTransform | null;
  /** How to draw the incoming (new-scene) frame. */
  current: TransitionLayerTransform;
  /** True once the transition has fully completed. */
  done: boolean;
}

const FULL: TransitionLayerTransform = {
  alpha: 1,
  translateX: 0,
  translateY: 0,
  scale: 1,
  clip: null,
};

/**
 * Describe one frame of a transition at eased progress `p` (0..1) for an
 * output of `width` x `height`. The incoming frame is always drawn first;
 * the outgoing frame is composited over it per the descriptor.
 */
export function describeTransitionFrame(
  transition: SceneTransition | undefined | null,
  progress: number,
  width: number,
  height: number,
): TransitionFrame {
  const p = Math.min(1, Math.max(0, progress));
  const type = normalizeTransitionType(transition?.type);
  const done = p >= 1;

  if (type === 'cut' || done) {
    return { previous: null, current: { ...FULL }, done: true };
  }

  switch (type) {
    case 'fade':
      // Dissolve / cross-fade: outgoing fades out over the incoming frame.
      return {
        previous: { ...FULL, alpha: 1 - p },
        current: { ...FULL },
        done: false,
      };
    case 'slide':
      // Outgoing slides left off-screen; incoming slides in from the right.
      return {
        previous: { ...FULL, translateX: -width * p },
        current: { ...FULL, translateX: width * (1 - p) },
        done: false,
      };
    case 'wipe':
      // Incoming wipes in left-to-right; outgoing stays visible underneath
      // the not-yet-revealed region.
      return {
        previous: { ...FULL },
        current: { ...FULL, clip: { x: 0, y: 0, width: width * p, height } },
        done: false,
      };
    case 'zoom':
      // Incoming zooms from 1.25x down to 1x while fading in over outgoing.
      return {
        previous: { ...FULL, alpha: 1 - p },
        current: { ...FULL, alpha: p, scale: 1.25 - 0.25 * p },
        done: false,
      };
    default:
      return {
        previous: { ...FULL, alpha: 1 - p },
        current: { ...FULL },
        done: false,
      };
  }
}
