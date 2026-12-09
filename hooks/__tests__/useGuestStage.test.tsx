import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useScenes } from '../useScenes';
import { useGuestStage } from '../useGuestStage';
import { clearSceneSnapshot } from '../../services/sceneAutosave';
import { GUEST_STAGE_SCENE_ID } from '../../services/stageLayouts';

const setup = () =>
  renderHook(() => {
    const scenes = useScenes();
    const stage = useGuestStage(scenes);
    return { scenes, stage };
  });

describe('useGuestStage', () => {
  beforeEach(async () => {
    localStorage.clear();
    await clearSceneSnapshot();
  });

  it('stages to preview first and only goes on air on take', () => {
    const { result } = setup();
    act(() => result.current.scenes.setActiveScene('camera-only'));
    act(() => result.current.stage.placeGuest('g1', 'Ann'));
    expect(result.current.stage.staged?.id).toBe(GUEST_STAGE_SCENE_ID);
    expect(result.current.stage.stagedGuestIds).toEqual(['g1']);
    // Not on air yet.
    expect(result.current.scenes.activeSceneId).toBe('camera-only');
    expect(result.current.stage.programGuestIds).toEqual([]);

    act(() => result.current.stage.setTransitionType('wipe'));
    let took = false;
    act(() => {
      took = result.current.stage.take();
    });
    expect(took).toBe(true);
    expect(result.current.scenes.activeSceneId).toBe(GUEST_STAGE_SCENE_ID);
    expect(result.current.scenes.activeScene?.transition?.type).toBe('wipe');
    expect(result.current.stage.programGuestIds).toEqual(['g1']);
    expect(result.current.stage.staged).toBeNull();
    expect(result.current.stage.takeNonce).toBe(1);
    // The user's own scene was not modified.
    const cam = result.current.scenes.scenes.find((s) => s.id === 'camera-only');
    expect(cam?.sources.some((s) => s.type === 'guest')).toBe(false);
  });

  it('defaults to a fade and stages removal of an on-air guest', () => {
    const { result } = setup();
    expect(result.current.stage.transition.type).toBe('fade');
    act(() => result.current.stage.placeGuest('g1', 'Ann'));
    act(() => {
      result.current.stage.take();
    });
    act(() => result.current.stage.removeGuest('g1'));
    expect(result.current.stage.stagedGuestIds).toEqual([]);
    expect(result.current.stage.programGuestIds).toEqual(['g1']);
    act(() => result.current.stage.discard());
    expect(result.current.stage.staged).toBeNull();
  });
});
