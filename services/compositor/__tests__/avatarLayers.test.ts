import { describe, it, expect } from 'vitest';
import { LayoutMode } from '../../../types';
import type { Scene } from '../../../types';
import { buildContentLayers } from '../layers';
import type { LayerInputs } from '../layers';

const baseInputs = (overrides: Partial<LayerInputs> = {}): LayerInputs => ({
  scene: null,
  layout: LayoutMode.FULL_CAM,
  cameraElement: null,
  screenElement: null,
  mediaElement: null,
  hasMediaUrl: false,
  hasScreenStream: false,
  resolveImage: () => null,
  resolveVideo: () => null,
  mirrorCamera: false,
  ...overrides,
});

const sceneWith = (sources: Scene['sources']): Scene => ({
  id: 's1',
  name: 'S1',
  sources,
});

describe('buildContentLayers — virtual anchors (Phase 6, item 23)', () => {
  const avatarSource = {
    id: 'src-marcus',
    type: 'avatar' as const,
    deviceId: 'avatar:marcus-cole',
    name: 'Marcus Cole',
    x: 0,
    y: 0,
    width: 1280,
    height: 720,
    zIndex: 1,
    opacity: 1,
    isVisible: true,
  };
  const hankSource = {
    id: 'src-hank',
    type: 'avatar' as const,
    deviceId: 'avatar:hank-vance',
    name: 'Hank Vance',
    x: 648,
    y: 0,
    width: 632,
    height: 720,
    zIndex: 2,
    opacity: 1,
    isVisible: true,
  };

  it('draws a connected avatar as a cover-fit camera layer in program output', () => {
    const element = document.createElement('video');
    const layers = buildContentLayers(
      baseInputs({
        scene: sceneWith([avatarSource]),
        resolveGuest: (source) => (source.deviceId === 'avatar:marcus-cole' ? element : null),
      }),
      1280,
      720,
    );
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ id: 'src-marcus', kind: 'camera', element, cover: true });
  });

  it('draws two avatars side by side in a virtual-studio scene, in z-order', () => {
    const marcusEl = document.createElement('video');
    const hankEl = document.createElement('video');
    const layers = buildContentLayers(
      baseInputs({
        scene: sceneWith([hankSource, avatarSource]),
        resolveGuest: (source) =>
          source.deviceId === 'avatar:marcus-cole'
            ? marcusEl
            : source.deviceId === 'avatar:hank-vance'
              ? hankEl
              : null,
      }),
      1280,
      720,
    );
    expect(layers).toHaveLength(2);
    expect(layers.map((l) => l.id)).toEqual(['src-marcus', 'src-hank']);
    expect(layers[0]).toMatchObject({ x: 0, width: 1280 });
    expect(layers[1]).toMatchObject({ x: 648, width: 632 });
  });

  it('drops the avatar layer when its provider is unconfigured (no element)', () => {
    const layers = buildContentLayers(
      baseInputs({
        scene: sceneWith([avatarSource, hankSource]),
        resolveGuest: (source) => (source.deviceId === 'avatar:hank-vance' ? document.createElement('video') : null),
      }),
      1280,
      720,
    );
    // Marcus (unconfigured) degrades away; Hank still draws.
    expect(layers).toHaveLength(1);
    expect(layers[0].id).toBe('src-hank');
  });

  it('drops the avatar layer when no resolver is wired', () => {
    const layers = buildContentLayers(baseInputs({ scene: sceneWith([avatarSource]) }), 1280, 720);
    expect(layers).toHaveLength(0);
  });
});
