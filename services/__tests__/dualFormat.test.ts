import { describe, it, expect } from 'vitest';
import {
  buildPortraitLayers,
  dualFormatAspect,
  dualFormatDimensions,
  PORTRAIT_CONTENT_CARD,
  PORTRAIT_TEXT_Y,
} from '../dualFormat';
import type { RenderLayer } from '../compositor/layers';

const layer = (overrides: Partial<RenderLayer>): RenderLayer => ({
  id: 'l1',
  kind: 'camera',
  element: null,
  x: 0,
  y: 0,
  width: 1920,
  height: 1080,
  zIndex: 1,
  opacity: 1,
  rotation: 0,
  crop: null,
  cover: true,
  mirror: false,
  ...overrides,
});

describe('dualFormat', () => {
  it('reports the two formats and their aspects', () => {
    expect(dualFormatDimensions('landscape')).toEqual({ width: 1920, height: 1080 });
    expect(dualFormatDimensions('portrait')).toEqual({ width: 1080, height: 1920 });
    expect(dualFormatAspect('landscape')).toBe('16/9');
    expect(dualFormatAspect('portrait')).toBe('9/16');
  });

  it('re-stages layers for the 9:16 composition', () => {
    const layers = buildPortraitLayers([
      layer({ id: '__bg', kind: 'image', width: 1920, height: 1080 }),
      layer({ id: 'cam', kind: 'camera', x: 960, y: 0, width: 960, height: 1080 }),
      layer({ id: 'screen', kind: 'screen', x: 0, y: 0, width: 960, height: 1080 }),
      layer({ id: 'title', kind: 'text', x: 100, y: 100, width: 400, height: 60 }),
    ]);
    const [bg, cam, screen, title] = layers;
    expect(bg).toMatchObject({ x: 0, y: 0, width: 1080, height: 1920 });
    expect(cam).toMatchObject({ x: 0, y: 0, width: 1080, height: 1920, cover: true });
    expect(screen).toMatchObject({
      x: PORTRAIT_CONTENT_CARD.x,
      y: PORTRAIT_CONTENT_CARD.y,
      width: PORTRAIT_CONTENT_CARD.width,
      height: PORTRAIT_CONTENT_CARD.height,
    });
    expect(title.y).toBe(PORTRAIT_TEXT_Y);
    // zIndex / opacity / rotation survive the re-stage.
    expect(cam.zIndex).toBe(1);
    expect(cam.opacity).toBe(1);
  });

  it('places layers with an explicit portraitRect exactly', () => {
    const [host, guest] = buildPortraitLayers([
      layer({ id: 'host', kind: 'camera', portraitRect: { x: 0.05, y: 0.06, width: 0.9, height: 0.43 } }),
      layer({ id: 'guest', kind: 'camera', zIndex: 2, portraitRect: { x: 0.05, y: 0.51, width: 0.9, height: 0.43 } }),
    ]);
    expect(host).toMatchObject({ x: 54, y: 115, width: 972, height: 826 });
    expect(guest).toMatchObject({ x: 54, y: 979, width: 972, height: 826 });
  });

  it('stacks several cameras with no explicit rect instead of overlapping them full-bleed', () => {
    const [a, b] = buildPortraitLayers([
      layer({ id: 'host', kind: 'camera', zIndex: 1 }),
      layer({ id: 'guest', kind: 'camera', zIndex: 2 }),
    ]);
    expect(a).toMatchObject({ x: 0, y: 0, width: 1080, height: 960 });
    expect(b).toMatchObject({ x: 0, y: 960, width: 1080, height: 960 });
  });

  it('does not mutate the input layers', () => {
    const input = [layer({ id: 'cam', kind: 'camera', x: 10, y: 20, width: 100, height: 100 })];
    const out = buildPortraitLayers(input);
    expect(input[0].x).toBe(10);
    expect(out[0].x).toBe(0);
    expect(out[0]).not.toBe(input[0]);
  });
});
