import { describe, it, expect } from 'vitest';
import {
  applyGuestPlacement,
  guestStageBase,
  GUEST_STAGE_SCENE_ID,
  offStageGuestIds,
  onStageGuestIds,
  placementForZone,
  presetRects,
  removeGuestFromStage,
  stageTransition,
  STAGE_H,
  STAGE_W,
} from '../stageLayouts';
import type { Scene } from '../../types';

const camOnly: Scene = {
  id: 'camera-only',
  name: 'Camera Only',
  sources: [
    { id: 'cam-1', type: 'camera', x: 0, y: 0, width: STAGE_W, height: STAGE_H, zIndex: 1, opacity: 1, isVisible: true },
  ],
};

const guestSrc = (s: Scene, id: string) => s.sources.find((x) => x.deviceId === 'guest:' + id);
const host = (s: Scene) => s.sources.find((x) => x.type === 'camera')!;

describe('stageLayouts', () => {
  it('side by side (default) puts host and guest in two windows that do not overlap', () => {
    const base = guestStageBase(camOnly, null);
    const s = applyGuestPlacement(base, { guestId: 'g1', displayName: 'Ann' }, { preset: 'side-by-side' });
    const h = host(s);
    const g = guestSrc(s, 'g1')!;
    expect(g.isVisible).toBe(true);
    expect(g.name).toBe('Ann');
    expect(h.isVisible).toBe(true);
    expect(h.x + h.width).toBeLessThanOrEqual(g.x); // host left, guest right
    expect(g.zIndex).toBeGreaterThan(h.zIndex);
    // vertical presets are stacked, not side by side
    expect(h.portraitRect!.y + h.portraitRect!.height).toBeLessThanOrEqual(g.portraitRect!.y);
    expect(h.portraitRect!.width).toBeGreaterThan(0.8);
  });

  it('honours the chosen side and PiP corner', () => {
    const left = presetRects({ preset: 'side-by-side', side: 'left' }, 'landscape');
    expect(left.guest!.x).toBeLessThan(left.host!.x);
    const tl = presetRects({ preset: 'pip', corner: 'top-left' }, 'landscape');
    expect(tl.guest!.x).toBeLessThan(0.1);
    expect(tl.guest!.y).toBeLessThan(0.1);
    expect(tl.host).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    const br = presetRects({ preset: 'pip', corner: 'bottom-right' }, 'portrait');
    expect(br.guest!.x + br.guest!.width).toBeGreaterThan(0.9);
    expect(br.guest!.y + br.guest!.height).toBeGreaterThan(0.9);
  });

  it('guest full hides the host; host only takes guests off stage', () => {
    const base = guestStageBase(camOnly, null);
    const full = applyGuestPlacement(base, { guestId: 'g1' }, { preset: 'guest-full' });
    expect(host(full).isVisible).toBe(false);
    expect(guestSrc(full, 'g1')!.width).toBe(STAGE_W);
    const off = removeGuestFromStage(full, 'g1');
    expect(host(off).isVisible).toBe(true);
    expect(onStageGuestIds(off)).toEqual([]);
  });

  it('swapping guests keeps one guest on stage and does not duplicate sources', () => {
    let s = guestStageBase(camOnly, null);
    s = applyGuestPlacement(s, { guestId: 'g1' }, { preset: 'side-by-side' });
    s = applyGuestPlacement(s, { guestId: 'g2' }, { preset: 'side-by-side' });
    s = applyGuestPlacement(s, { guestId: 'g1' }, { preset: 'pip' });
    expect(onStageGuestIds(s)).toEqual(['g1']);
    expect(s.sources.filter((x) => x.deviceId === 'guest:g1')).toHaveLength(1);
    expect(offStageGuestIds(['g1', 'g2', 'g3'], s)).toEqual(['g2', 'g3']);
  });

  it('never mutates the source scene and stages under a dedicated scene id', () => {
    const before = JSON.stringify(camOnly);
    const base = guestStageBase(camOnly, null);
    expect(base.id).toBe(GUEST_STAGE_SCENE_ID);
    applyGuestPlacement(base, { guestId: 'g1' }, { preset: 'side-by-side' });
    expect(JSON.stringify(camOnly)).toBe(before);
    // Re-staging while the guest stage is on air builds on it.
    expect(guestStageBase(base, camOnly)).toBe(base);
  });

  it('adds a host camera when the base scene has none', () => {
    const empty: Scene = { id: 'brb', name: 'BRB', sources: [] };
    const s = applyGuestPlacement(guestStageBase(empty, null), { guestId: 'g1' }, { preset: 'side-by-side' });
    expect(s.sources.some((x) => x.type === 'camera' && x.isVisible)).toBe(true);
  });

  it('maps drop zones and transitions', () => {
    expect(placementForZone('full')).toEqual({ preset: 'guest-full' });
    expect(placementForZone('side:left')).toEqual({ preset: 'side-by-side', side: 'left' });
    expect(placementForZone('pip:top-right')).toEqual({ preset: 'pip', corner: 'top-right' });
    expect(placementForZone('nope')).toBeNull();
    expect(stageTransition('cut').duration).toBe(0);
    expect(stageTransition('fade')).toMatchObject({ type: 'fade', duration: 400 });
  });
});
