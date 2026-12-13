/**
 * Layer model for the compositor (ChatScream Assembly Bible Phase 1, item 2).
 *
 * The renderer turns a frame's inputs (active scene or legacy layout +
 * live media elements) into an ordered list of `RenderLayer`s. Both
 * backends — Canvas 2D and WebGL — draw from this list, so layer ordering,
 * cropping, scaling, positioning, rotation and opacity behave identically
 * whichever backend is active.
 *
 * A layer's drawable is a live media element (video/image). The renderer
 * never re-creates elements per frame; it only reads them from the asset
 * cache / the component-owned camera, screen and media elements.
 */

import { LayoutMode } from '../../types';
import type { Scene, SceneSource } from '../../types';
import type { SourceColor } from '../directorVisual';
import type { ChromaKeySettings } from './chromaKey';
import { buildPortraitLayers } from '../dualFormat';

export type LayerKind = 'camera' | 'screen' | 'image' | 'video' | 'text';

export interface RenderLayer {
  /** Stable id of the source this layer came from. */
  id: string;
  kind: LayerKind;
  /** Drawable element. Null for text layers (drawn from `text`). */
  element: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null;
  /** Destination rect in output pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Draw order: ascending zIndex, ties broken by source order. */
  zIndex: number;
  /** 0..1. */
  opacity: number;
  /** Clockwise rotation in degrees about the layer center. */
  rotation: number;
  /** Crop insets in source pixels; applied before scaling. */
  crop: { top: number; bottom: number; left: number; right: number } | null;
  /** Cover-fit the source into the dest rect (camera/screen). */
  cover: boolean;
  /** Horizontally mirror the source (camera mirror mode). */
  mirror: boolean;
  /** Text content for `text` layers. */
  text?: string;
  /** Font size in px for `text` layers. */
  fontSize?: number;
  /**
   * Green-screen key for this layer (Phase 3, item 14). When set and
   * enabled the renderer keys the layer on the GPU (WebGL chroma shader)
   * with a Canvas 2D pixel fallback.
   */
  chromaKey?: ChromaKeySettings;
  colorAdjustments?: SourceColor;
  /**
   * Explicit 9:16 placement (normalized 0..1), carried from
   * SceneSource.portraitRect. Only the portrait re-stage reads it.
   */
  portraitRect?: { x: number; y: number; width: number; height: number };
}

export interface LayerInputs {
  scene: Scene | null | undefined;
  layout: LayoutMode;
  /** Live element bound to the camera stream (component-owned). */
  cameraElement: HTMLVideoElement | null;
  /** Live element bound to the screen-share stream (component-owned). */
  screenElement: HTMLVideoElement | null;
  /** Live element for the legacy main video file (component-owned). */
  mediaElement: HTMLVideoElement | null;
  hasMediaUrl: boolean;
  hasScreenStream: boolean;
  /** Resolve a cached image element for a URL (asset cache). */
  resolveImage: (url: string | undefined) => HTMLImageElement | null;
  /** Resolve a cached video element for a URL (asset cache). */
  resolveVideo: (url: string | undefined) => HTMLVideoElement | null;
  /**
   * Resolve the live video element for a guest-camera source, by the
   * source's deviceId (`guest:<guestId>` — see services/sourceRegistry.ts).
   * Null when the guest is not connected; the layer is then dropped.
   */
  resolveGuest?: (source: SceneSource) => HTMLVideoElement | null;
  mirrorCamera: boolean;
  /**
   * Green-screen key applied to the live camera (and guest camera)
   * layers (Phase 3, item 14). Per-source `SceneSource.chromaKey` wins
   * over this studio-wide setting when both are set.
   */
  chromaKey?: ChromaKeySettings | null;
  /**
   * Re-stage the layers into the independent 9:16 portrait composition
   * (Phase 3, item 14: dual-format broadcasting) instead of the
   * landscape layout.
   */
  portrait?: boolean;
}

/**
 * Cover-fit: scale a source of `srcW` x `srcH` to fill `dstW` x `dstH`,
 * returning the drawn size and the offset that centers it.
 */
export function coverFit(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): { drawnW: number; drawnH: number; offsetX: number; offsetY: number } {
  const w = srcW > 0 ? srcW : dstW;
  const h = srcH > 0 ? srcH : dstH;
  const scale = Math.max(dstW / w, dstH / h);
  const drawnW = w * scale;
  const drawnH = h * scale;
  return { drawnW, drawnH, offsetX: (dstW - drawnW) / 2, offsetY: (dstH - drawnH) / 2 };
}

function sourceToLayer(
  source: SceneSource,
  inputs: LayerInputs,
): RenderLayer | null {
  const base = {
    id: source.id,
    x: source.x,
    y: source.y,
    width: source.width,
    height: source.height,
    zIndex: source.zIndex,
    opacity: source.opacity,
    rotation: source.rotation ?? 0,
    crop: source.crop ?? null,
    mirror: false,
    cover: false,
    chromaKey: source.chromaKey,
    colorAdjustments: source.colorAdjustments,
    portraitRect: source.portraitRect,
  };
  switch (source.type) {
    case 'camera':
      return {
        ...base,
        kind: 'camera',
        element: inputs.cameraElement,
        cover: true,
        mirror: inputs.mirrorCamera,
      };
    case 'screen':
      return { ...base, kind: 'screen', element: inputs.screenElement, cover: true };
    case 'image':
      return { ...base, kind: 'image', element: inputs.resolveImage(source.url) };
    case 'video':
      return { ...base, kind: 'video', element: inputs.resolveVideo(source.url) };
    case 'text':
      return {
        ...base,
        kind: 'text',
        element: null,
        text: source.name ?? 'Scene Text',
        fontSize: source.height,
      };
    case 'guest': {
      // A guest camera draws like a camera: cover-fit, live element.
      // No element (guest disconnected) means no layer for this frame.
      const element = inputs.resolveGuest?.(source) ?? null;
      if (!element) return null;
      return { ...base, kind: 'camera', element, cover: true };
    }
    case 'avatar': {
      // A virtual anchor draws exactly like a guest camera: cover-fit,
      // live element resolved from `avatar:<personaId>`. No element
      // (avatar not connected / provider unconfigured) means no layer
      // for this frame — the scene degrades to the remaining sources
      // instead of drawing a dead frame.
      const element = inputs.resolveGuest?.(source) ?? null;
      if (!element) return null;
      return { ...base, kind: 'camera', element, cover: true };
    }
    default:
      // audio / browser sources have no canvas drawable yet.
      return null;
  }
}

/**
 * Build the ordered draw list for one frame. Scene mode wins when a scene
 * is active; otherwise the legacy layout modes produce their layers.
 * Invisible sources are dropped; layers sort by zIndex ascending.
 */
export function buildContentLayers(inputs: LayerInputs, outputW: number, outputH: number): RenderLayer[] {
  const { scene } = inputs;
  let layers: RenderLayer[];
  if (scene) {
    layers = [];
    for (const source of scene.sources) {
      if (!source.isVisible) continue;
      const layer = sourceToLayer(source, inputs);
      if (layer) {
        const rect = source.directorLandscapeRect;
        if (rect && !inputs.portrait) {
          layer.x = rect.x * outputW;
          layer.y = rect.y * outputH;
          layer.width = rect.width * outputW;
          layer.height = rect.height * outputH;
        }
        layers.push(layer);
      }
    }
    layers.sort((a, b) => a.zIndex - b.zIndex);
  } else {
    layers = buildLegacyLayers(inputs, outputW, outputH);
  }

  // Studio-wide camera key (Phase 3, item 14): applies to live camera
  // and guest layers that carry no per-source key of their own.
  if (inputs.chromaKey?.enabled) {
    for (const layer of layers) {
      if (layer.kind === 'camera' && !layer.chromaKey) {
        layer.chromaKey = inputs.chromaKey;
      }
    }
  }

  // Dual-format: re-stage into the independent 9:16 portrait composition.
  if (inputs.portrait) return buildPortraitLayers(layers);
  return layers;
}

function buildLegacyLayers(inputs: LayerInputs, outputW: number, outputH: number): RenderLayer[] {
  const w = outputW;
  const h = outputH;
  const cam: RenderLayer = {
    id: 'legacy-camera',
    kind: 'camera',
    element: inputs.cameraElement,
    x: 0,
    y: 0,
    width: w,
    height: h,
    zIndex: 1,
    opacity: 1,
    rotation: 0,
    crop: null,
    cover: true,
    mirror: inputs.mirrorCamera,
  };
  const contentElement = inputs.hasMediaUrl
    ? inputs.mediaElement
    : inputs.hasScreenStream
      ? inputs.screenElement
      : null;
  const contentKind: LayerKind = inputs.hasMediaUrl ? 'video' : 'screen';
  const content = (x: number, y: number, cw: number, ch: number, zIndex: number): RenderLayer => ({
    id: 'legacy-content',
    kind: contentKind,
    element: contentElement,
    x,
    y,
    width: cw,
    height: ch,
    zIndex,
    opacity: 1,
    rotation: 0,
    crop: null,
    cover: true,
    mirror: false,
  });

  switch (inputs.layout) {
    case LayoutMode.FULL_CAM:
      return contentElement ? [content(0, 0, w, h, 0), cam] : [cam];
    case LayoutMode.FULL_SCREEN:
      return contentElement ? [content(0, 0, w, h, 0)] : [cam];
    case LayoutMode.SPLIT:
      return contentElement
        ? [content(0, 0, w / 2, h, 0), { ...cam, x: w / 2, width: w / 2 }]
        : [{ ...cam, x: w / 2, width: w / 2 }];
    case LayoutMode.PIP: {
      const pipW = w * 0.25;
      const pipH = h * 0.25;
      const layers: RenderLayer[] = [];
      if (contentElement) layers.push(content(0, 0, w, h, 0));
      layers.push({ ...cam, x: w - pipW - 30, y: h - pipH - 30, width: pipW, height: pipH });
      return layers;
    }
    case LayoutMode.NEWSROOM: {
      const screenW = w * 0.55;
      const screenH = h * 0.55;
      const camW = w * 0.35;
      const camH = h * 0.35;
      const layers: RenderLayer[] = [];
      if (contentElement) layers.push(content(50, 80, screenW, screenH, 0));
      layers.push({ ...cam, x: w - camW - 50, y: h - camH - 50, width: camW, height: camH });
      return layers;
    }
    case LayoutMode.PORTRAIT:
    default:
      return contentElement ? [content(0, 0, w, h, 0)] : [cam];
  }
}

/**
 * Apply a layer's transform to a 2D context (translate to center, rotate,
 * translate back) and return the source rect after cropping. The caller
 * draws the element inside the save/restore pair this opens.
 *
 * Returns null when the element has no usable size (caller should draw a
 * placeholder or skip).
 */
export function beginLayerTransform(
  ctx: CanvasRenderingContext2D,
  layer: RenderLayer,
): { sx: number; sy: number; sw: number; sh: number } | null {
  const el = layer.element;
  if (!el) return null;
  // Video reports videoWidth/Height; images naturalWidth/Height; a canvas
  // element reports width/height.
  const naturalW =
    el instanceof HTMLVideoElement
      ? el.videoWidth || el.clientWidth
      : (el as HTMLImageElement).naturalWidth || (el as HTMLCanvasElement).width;
  const naturalH =
    el instanceof HTMLVideoElement
      ? el.videoHeight || el.clientHeight
      : (el as HTMLImageElement).naturalHeight || (el as HTMLCanvasElement).height;
  if (!naturalW || !naturalH) return null;

  const crop = layer.crop ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const sx = Math.min(crop.left, naturalW - 1);
  const sy = Math.min(crop.top, naturalH - 1);
  const sw = Math.max(1, naturalW - sx - crop.right);
  const sh = Math.max(1, naturalH - sy - crop.bottom);

  ctx.save();
  ctx.globalAlpha = layer.opacity;
  if (layer.rotation) {
    ctx.translate(layer.x + layer.width / 2, layer.y + layer.height / 2);
    ctx.rotate((layer.rotation * Math.PI) / 180);
    ctx.translate(-(layer.x + layer.width / 2), -(layer.y + layer.height / 2));
  }
  return { sx, sy, sw, sh };
}
