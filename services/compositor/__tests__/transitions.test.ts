import { describe, it, expect } from 'vitest';
import {
  applyEasing,
  describeTransitionFrame,
  normalizeTransitionType,
  transitionDurationMs,
  transitionProgress,
} from '../transitions';
import type { SceneTransition } from '../../../types';

const fade = (duration = 400): SceneTransition => ({
  type: 'fade',
  duration,
  easing: 'linear',
});

describe('transition normalization', () => {
  it('maps dissolve (docx name) to fade (model name)', () => {
    expect(normalizeTransitionType('dissolve')).toBe('fade');
    expect(normalizeTransitionType('crossfade')).toBe('fade');
    expect(normalizeTransitionType('fade')).toBe('fade');
    expect(normalizeTransitionType('slide')).toBe('slide');
    expect(normalizeTransitionType('wipe')).toBe('wipe');
    expect(normalizeTransitionType('zoom')).toBe('zoom');
    expect(normalizeTransitionType('cut')).toBe('cut');
    expect(normalizeTransitionType('bogus')).toBe('fade');
    expect(normalizeTransitionType(undefined)).toBe('fade');
  });
});

describe('transition timing', () => {
  it('a cut is instant regardless of duration', () => {
    const cut: SceneTransition = { type: 'cut', duration: 400, easing: 'linear' };
    expect(transitionDurationMs(cut)).toBe(0);
    expect(transitionProgress(cut, 0)).toBe(1);
    expect(transitionProgress(cut, 1000)).toBe(1);
  });

  it('a zero-duration transition is instant', () => {
    expect(transitionDurationMs(fade(0))).toBe(0);
    expect(transitionProgress(fade(0), 0)).toBe(1);
  });

  it('progress runs 0..1 across the duration', () => {
    expect(transitionProgress(fade(400), 0)).toBe(0);
    expect(transitionProgress(fade(400), 200)).toBe(0.5);
    expect(transitionProgress(fade(400), 400)).toBe(1);
    expect(transitionProgress(fade(400), 9999)).toBe(1);
  });

  it('defaults an absent transition to 400ms', () => {
    expect(transitionDurationMs(undefined)).toBe(400);
    expect(transitionDurationMs(null)).toBe(400);
  });

  it('applies easing curves', () => {
    expect(applyEasing(0.5, 'linear')).toBe(0.5);
    expect(applyEasing(0.5, 'ease-in')).toBeCloseTo(0.125);
    expect(applyEasing(0.5, 'ease-out')).toBeCloseTo(0.875);
    expect(applyEasing(0.5, 'ease-in-out')).toBeCloseTo(0.5);
    expect(applyEasing(0, 'ease-in-out')).toBe(0);
    expect(applyEasing(1, 'ease-in-out')).toBe(1);
  });
});

describe('transition frame descriptors (1280x720)', () => {
  const W = 1280;
  const H = 720;

  it('cut never draws the previous frame', () => {
    const frame = describeTransitionFrame(
      { type: 'cut', duration: 400, easing: 'linear' },
      0.5,
      W,
      H,
    );
    expect(frame.done).toBe(true);
    expect(frame.previous).toBeNull();
  });

  it('fade/dissolve cross-fades the outgoing frame out', () => {
    const frame = describeTransitionFrame(fade(), 0.5, W, H);
    expect(frame.done).toBe(false);
    expect(frame.previous?.alpha).toBeCloseTo(0.5);
    expect(frame.current.alpha).toBe(1);
    // dissolve is the same transition under the docx name.
    const dissolved = describeTransitionFrame(
      { type: 'dissolve', duration: 400, easing: 'linear' },
      0.5,
      W,
      H,
    );
    expect(dissolved.previous?.alpha).toBeCloseTo(0.5);
  });

  it('fade completes at progress 1', () => {
    const frame = describeTransitionFrame(fade(), 1, W, H);
    expect(frame.done).toBe(true);
    expect(frame.previous).toBeNull();
  });

  it('slide moves the outgoing frame left and the incoming frame in from the right', () => {
    const frame = describeTransitionFrame(
      { type: 'slide', duration: 400, easing: 'linear' },
      0.5,
      W,
      H,
    );
    expect(frame.previous?.translateX).toBe(-W * 0.5);
    expect(frame.current.translateX).toBe(W * 0.5);
  });

  it('wipe reveals the incoming frame left-to-right', () => {
    const frame = describeTransitionFrame(
      { type: 'wipe', duration: 400, easing: 'linear' },
      0.25,
      W,
      H,
    );
    expect(frame.previous?.alpha).toBe(1);
    expect(frame.current.clip).toEqual({ x: 0, y: 0, width: W * 0.25, height: H });
  });

  it('zoom scales the incoming frame down from 1.25x while fading in', () => {
    const start = describeTransitionFrame(
      { type: 'zoom', duration: 400, easing: 'linear' },
      0,
      W,
      H,
    );
    expect(start.current.scale).toBeCloseTo(1.25);
    expect(start.current.alpha).toBeCloseTo(0);
    const mid = describeTransitionFrame(
      { type: 'zoom', duration: 400, easing: 'linear' },
      0.5,
      W,
      H,
    );
    expect(mid.current.scale).toBeCloseTo(1.125);
    expect(mid.current.alpha).toBeCloseTo(0.5);
  });
});
