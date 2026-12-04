import { describe, it, expect } from 'vitest';
import { LayoutMode } from '../../../types';
import type { Scene } from '../../../types';
import { buildContentLayers, coverFit } from '../layers';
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

describe('coverFit', () => {
  it('fills the destination rect and centers the overflow', () => {
    // 16:9 source into a square dest: cover scales to fill, so the height
    // matches the dest and the width overflows, centered.
    const fit = coverFit(1920, 1080, 500, 500);
    expect(fit.drawnH).toBeCloseTo(500);
    expect(fit.drawnW).toBeCloseTo(888.89);
    expect(fit.offsetX).toBeCloseTo((500 - 888.89) / 2);
    expect(fit.offsetY).toBe(0);
  });

  it('falls back to the dest size for a zero-size source', () => {
    const fit = coverFit(0, 0, 640, 360);
    expect(fit.drawnW).toBe(640);
    expect(fit.drawnH).toBe(360);
  });
});

describe('buildContentLayers — scene mode', () => {
  it('orders layers by zIndex ascending', () => {
    const layers = buildContentLayers(
      baseInputs({
        scene: sceneWith([
          { id: 'a', type: 'text', x: 0, y: 0, width: 10, height: 10, zIndex: 5, opacity: 1, isVisible: true },
          { id: 'b', type: 'text', x: 0, y: 0, width: 10, height: 10, zIndex: 1, opacity: 1, isVisible: true },
          { id: 'c', type: 'text', x: 0, y: 0, width: 10, height: 10, zIndex: 3, opacity: 1, isVisible: true },
        ]),
      }),
      1280,
      720,
    );
    expect(layers.map((l) => l.id)).toEqual(['b', 'c', 'a']);
  });

  it('drops invisible sources', () => {
    const layers = buildContentLayers(
      baseInputs({
        scene: sceneWith([
          { id: 'a', type: 'text', x: 0, y: 0, width: 10, height: 10, zIndex: 0, opacity: 1, isVisible: true },
          { id: 'b', type: 'text', x: 0, y: 0, width: 10, height: 10, zIndex: 1, opacity: 1, isVisible: false },
        ]),
      }),
      1280,
      720,
    );
    expect(layers.map((l) => l.id)).toEqual(['a']);
  });

  it('carries crop, rotation, opacity, position and scale through', () => {
    const crop = { top: 10, bottom: 20, left: 30, right: 40 };
    const layers = buildContentLayers(
      baseInputs({
        scene: sceneWith([
          {
            id: 'cam',
            type: 'camera',
            x: 100,
            y: 50,
            width: 640,
            height: 360,
            zIndex: 0,
            opacity: 0.5,
            isVisible: true,
            rotation: 90,
            crop,
          },
        ]),
        mirrorCamera: true,
      }),
      1280,
      720,
    );
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({
      kind: 'camera',
      x: 100,
      y: 50,
      width: 640,
      height: 360,
      opacity: 0.5,
      rotation: 90,
      crop,
      cover: true,
      mirror: true,
    });
  });

  it('resolves image and video sources through the asset cache', () => {
    const img = document.createElement('img');
    const vid = document.createElement('video');
    const layers = buildContentLayers(
      baseInputs({
        scene: sceneWith([
          { id: 'i', type: 'image', url: 'https://example.com/a.png', x: 0, y: 0, width: 10, height: 10, zIndex: 0, opacity: 1, isVisible: true },
          { id: 'v', type: 'video', url: 'https://example.com/b.mp4', x: 0, y: 0, width: 10, height: 10, zIndex: 1, opacity: 1, isVisible: true },
        ]),
        resolveImage: (url) => (url?.endsWith('a.png') ? img : null),
        resolveVideo: (url) => (url?.endsWith('b.mp4') ? vid : null),
      }),
      1280,
      720,
    );
    expect(layers[0].element).toBe(img);
    expect(layers[1].element).toBe(vid);
  });

  it('maps text sources to text layers with font size from height', () => {
    const layers = buildContentLayers(
      baseInputs({
        scene: sceneWith([
          { id: 't', type: 'text', name: 'Hello', x: 10, y: 20, width: 200, height: 32, zIndex: 0, opacity: 0.8, isVisible: true },
        ]),
      }),
      1280,
      720,
    );
    expect(layers[0]).toMatchObject({ kind: 'text', text: 'Hello', fontSize: 32, opacity: 0.8 });
  });
});

describe('buildContentLayers — legacy layouts', () => {
  it('FULL_CAM shows the camera full-frame', () => {
    const layers = buildContentLayers(baseInputs({ layout: LayoutMode.FULL_CAM }), 1280, 720);
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ kind: 'camera', x: 0, y: 0, width: 1280, height: 720 });
  });

  it('SPLIT puts content left and camera right', () => {
    const layers = buildContentLayers(
      baseInputs({
        layout: LayoutMode.SPLIT,
        hasMediaUrl: true,
        mediaElement: document.createElement('video'),
      }),
      1280,
      720,
    );
    expect(layers.map((l) => l.kind)).toEqual(['video', 'camera']);
    expect(layers[0]).toMatchObject({ x: 0, width: 640 });
    expect(layers[1]).toMatchObject({ x: 640, width: 640 });
  });

  it('PIP places the camera in the bottom-right corner', () => {
    const layers = buildContentLayers(baseInputs({ layout: LayoutMode.PIP }), 1280, 720);
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ x: 1280 - 320 - 30, y: 720 - 180 - 30, width: 320, height: 180 });
  });
});

describe('buildContentLayers — guest cameras (Phase 2, item 9)', () => {
  const guestSource = {
    id: 'src-g1',
    type: 'guest' as const,
    deviceId: 'guest:g1',
    name: 'Phone — Guest',
    x: 0,
    y: 0,
    width: 1280,
    height: 720,
    zIndex: 1,
    opacity: 1,
    isVisible: true,
  };

  it('draws a connected guest camera as a cover-fit camera layer', () => {
    const element = document.createElement('video');
    const layers = buildContentLayers(
      baseInputs({
        scene: sceneWith([guestSource]),
        resolveGuest: (source) => (source.deviceId === 'guest:g1' ? element : null),
      }),
      1280,
      720,
    );
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ id: 'src-g1', kind: 'camera', element, cover: true });
  });

  it('drops the guest layer when the guest is disconnected (no element)', () => {
    const layers = buildContentLayers(
      baseInputs({
        scene: sceneWith([guestSource]),
        resolveGuest: () => null,
      }),
      1280,
      720,
    );
    expect(layers).toHaveLength(0);
  });

  it('drops the guest layer when no resolver is wired', () => {
    const layers = buildContentLayers(baseInputs({ scene: sceneWith([guestSource]) }), 1280, 720);
    expect(layers).toHaveLength(0);
  });
});
