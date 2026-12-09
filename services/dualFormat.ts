/**
 * Dual-format broadcasting — one studio, two compositions
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools).
 *
 * The studio composes a 16:9 landscape program feed and an independent
 * 9:16 vertical feed from the same live sources. The two feeds are
 * separate layouts, not a crop of each other: the vertical composition
 * re-stages the layers for a phone screen (camera full-bleed, content as
 * a 16:9 card up top, text at the bottom), so nothing important is cut
 * off and the lower third stays readable.
 *
 * `buildPortraitLayers` is the pure re-staging rule. The renderer applies
 * it when a compositor is created with the portrait profile (see
 * services/compositor/layers.ts `portrait` flag).
 */

import type { RenderLayer } from './compositor/layers';

export type DualFormatId = 'landscape' | 'portrait';

export const LANDSCAPE_FORMAT = { id: 'landscape' as const, width: 1920, height: 1080 };
export const PORTRAIT_FORMAT = { id: 'portrait' as const, width: 1080, height: 1920 };

export function dualFormatDimensions(format: DualFormatId): { width: number; height: number } {
  return format === 'portrait'
    ? { width: PORTRAIT_FORMAT.width, height: PORTRAIT_FORMAT.height }
    : { width: LANDSCAPE_FORMAT.width, height: LANDSCAPE_FORMAT.height };
}

export function dualFormatAspect(format: DualFormatId): string {
  return format === 'portrait' ? '9/16' : '16/9';
}

/** Portrait card the content layer (screen / video / image) sits in. */
export const PORTRAIT_CONTENT_CARD = {
  x: 0,
  y: 120,
  width: PORTRAIT_FORMAT.width,
  height: Math.round((PORTRAIT_FORMAT.width * 9) / 16),
} as const;

/** Bottom band text layers move to, so they clear the content card. */
export const PORTRAIT_TEXT_Y = 1560;

/**
 * Re-stage landscape layers into the 9:16 portrait composition. Rules:
 * - a layer with an explicit `portraitRect` (guest layouts) is placed
 *   exactly there;
 * - background layers (id `__bg`) and a single camera layer go
 *   full-bleed portrait — the camera is the hero on a phone screen;
 * - several camera layers with no explicit rect (host + guests) stack
 *   as equal full-width rows in zIndex order instead of overlapping;
 * - screen / video / image content becomes a 16:9 card in the upper
 *   area, so it is never cropped;
 * - text layers move to the bottom band;
 * - layers keep their zIndex, opacity, rotation, crop, mirror and
 *   chroma-key settings; only their rects change.
 * The input array is never mutated.
 */
export function buildPortraitLayers(layers: RenderLayer[]): RenderLayer[] {
  // Camera layers with no explicit portrait rect. One camera is the hero
  // (full-bleed); several (host + guests) stack as equal rows instead of
  // all drawing full-bleed on top of each other.
  const autoCameras = layers
    .filter((l) => l.kind === 'camera' && !l.portraitRect)
    .sort((a, b) => a.zIndex - b.zIndex);
  const rowOf = new Map<RenderLayer, number>();
  if (autoCameras.length > 1) autoCameras.forEach((l, i) => rowOf.set(l, i));
  const rowH = autoCameras.length > 1 ? PORTRAIT_FORMAT.height / autoCameras.length : 0;

  return layers.map((layer) => {
    if (layer.portraitRect) {
      const r = layer.portraitRect;
      return {
        ...layer,
        x: Math.round(r.x * PORTRAIT_FORMAT.width),
        y: Math.round(r.y * PORTRAIT_FORMAT.height),
        width: Math.round(r.width * PORTRAIT_FORMAT.width),
        height: Math.round(r.height * PORTRAIT_FORMAT.height),
        cover: layer.kind === 'camera' ? true : layer.cover,
      };
    }
    if (layer.id === '__bg') {
      return {
        ...layer,
        x: 0,
        y: 0,
        width: PORTRAIT_FORMAT.width,
        height: PORTRAIT_FORMAT.height,
      };
    }
    if (layer.kind === 'camera' && rowOf.has(layer)) {
      const row = rowOf.get(layer) as number;
      return {
        ...layer,
        x: 0,
        y: Math.round(row * rowH),
        width: PORTRAIT_FORMAT.width,
        height: Math.round(rowH),
        cover: true,
      };
    }
    if (layer.kind === 'camera') {
      return {
        ...layer,
        x: 0,
        y: 0,
        width: PORTRAIT_FORMAT.width,
        height: PORTRAIT_FORMAT.height,
        cover: true,
      };
    }
    if (layer.kind === 'screen' || layer.kind === 'video' || layer.kind === 'image') {
      return {
        ...layer,
        x: PORTRAIT_CONTENT_CARD.x,
        y: PORTRAIT_CONTENT_CARD.y,
        width: PORTRAIT_CONTENT_CARD.width,
        height: PORTRAIT_CONTENT_CARD.height,
        cover: true,
      };
    }
    if (layer.kind === 'text') {
      return { ...layer, y: PORTRAIT_TEXT_Y };
    }
    return layer;
  });
}
