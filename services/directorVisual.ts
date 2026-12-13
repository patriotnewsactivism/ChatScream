import type { NormalizedRect, Scene } from '../types';

export const DIRECTOR_AVATAR_LAYOUTS = ['corner', 'solo', 'duo', 'interview', 'grid'] as const;
export const DIRECTOR_COLOR_KEYS = ['brightness', 'contrast', 'saturation'] as const;
export type SourceColor = Record<(typeof DIRECTOR_COLOR_KEYS)[number], number>;
export const NEUTRAL_SOURCE_COLOR: SourceColor = { brightness: 1, contrast: 1, saturation: 1 };
export const DIRECTOR_SOURCE_WIDTH = 1280;
export const DIRECTOR_SOURCE_HEIGHT = 720;
export type FrameEdits = {
  landscape?: NormalizedRect;
  portrait?: NormalizedRect;
  color?: SourceColor;
};

const inRange = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;

export function validDirectorFrame(value: unknown): value is NormalizedRect {
  if (!value || typeof value !== 'object') return false;
  const { x, y, width, height } = value as Partial<NormalizedRect>;
  return inRange(x, 0, 1) && inRange(y, 0, 1) && inRange(width, 0.05, 1) &&
    inRange(height, 0.05, 1) && x + width <= 1.000001 && y + height <= 1.000001;
}

export function validDirectorColor(value: unknown): value is SourceColor {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<SourceColor>;
  return inRange(v.brightness, 0.5, 1.5) && inRange(v.contrast, 0.5, 1.5) &&
    inRange(v.saturation, 0, 2);
}

/** Live-only source overrides; the saved scene library remains untouched. */
export function applyDirectorFrames(scene: Scene | null, edits?: Record<string, FrameEdits>): Scene | null {
  if (!scene || !edits || !Object.keys(edits).length) return scene;
  return {
    ...scene,
    sources: scene.sources.map((source) => {
      if (!Object.hasOwn(edits, source.id)) return source;
      const { landscape, portrait, color } = edits[source.id];
      return {
        ...source,
        ...(landscape && {
          directorLandscapeRect: landscape,
          x: landscape.x * DIRECTOR_SOURCE_WIDTH,
          y: landscape.y * DIRECTOR_SOURCE_HEIGHT,
          width: landscape.width * DIRECTOR_SOURCE_WIDTH,
          height: landscape.height * DIRECTOR_SOURCE_HEIGHT,
        }),
        ...(portrait && { portraitRect: portrait }),
        ...(color && { colorAdjustments: color }),
      };
    }),
  };
}
