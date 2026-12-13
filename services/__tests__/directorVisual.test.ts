import { describe, expect, it } from 'vitest';
import type { Scene } from '../../types';
import { applyDirectorFrames, validDirectorColor, validDirectorFrame } from '../directorVisual';

describe('Director picture edits', () => {
  it('validates range, canvas bounds and finite color values', () => {
    expect(validDirectorFrame({ x: 0.25, y: 0.5, width: 0.75, height: 0.5 })).toBe(true);
    expect(validDirectorFrame({ x: 0.25, y: 0, width: 0.76, height: 0.5 })).toBe(false);
    expect(validDirectorFrame({ x: 0, y: 0, width: 0, height: 0.5 })).toBe(false);
    expect(validDirectorColor({ brightness: 1, contrast: 1.1, saturation: 0 })).toBe(true);
    expect(validDirectorColor({ brightness: 1, contrast: Number.NaN, saturation: 1 })).toBe(false);
  });

  it('edits only the chosen live source without changing the saved scene', () => {
    const scene: Scene = {
      id: 'show', name: 'Show', sources: [
        { id: 'main', type: 'camera', x: 0, y: 0, width: 1280, height: 720, zIndex: 0, opacity: 1, isVisible: true },
        { id: 'guest', type: 'guest', x: 0, y: 0, width: 320, height: 180, zIndex: 1, opacity: 1, isVisible: true },
      ],
    };
    const portrait = { x: 0, y: 0.5, width: 1, height: 0.5 };
    const color = { brightness: 1.2, contrast: 1, saturation: 0.8 };
    const result = applyDirectorFrames(scene, {
      main: { landscape: { x: 0.25, y: 0, width: 0.75, height: 1 }, portrait, color },
    });
    expect(result?.sources[0]).toMatchObject({ x: 320, width: 960, portraitRect: portrait, colorAdjustments: color });
    expect(result?.sources[1]).toBe(scene.sources[1]);
    expect(scene.sources[0]).toMatchObject({ x: 0, width: 1280 });
    expect(scene.sources[0].portraitRect).toBeUndefined();
    expect(applyDirectorFrames(scene, {})).toBe(scene);
  });
});
