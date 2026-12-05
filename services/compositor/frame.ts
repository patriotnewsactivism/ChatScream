/**
 * One frame's worth of inputs for the compositor renderer.
 *
 * The renderer is framework-agnostic: React (via CanvasCompositor) resolves
 * live media elements and hands the renderer a plain snapshot each time
 * props change. The renderer keeps only render-owned mutable state
 * (transition progress, ticker position) itself.
 */

import type { BrandingSettings, LayoutMode, Scene, SceneSource } from '../../types';
import type { ScreamAlert } from '../chatScreamer';
import type { GraphicsState } from '../../components/GraphicsOverlay';
import type { GraphicsEngineState, GraphicsRuntime } from '../graphics/types';
import { createGraphicsRuntime } from '../graphics/render';

export interface FrameMedia {
  /** Live element bound to the camera stream. */
  camera: HTMLVideoElement | null;
  /** Live element bound to the screen-share stream. */
  screen: HTMLVideoElement | null;
  /** Live element for the legacy main video file. */
  media: HTMLVideoElement | null;
  /** Custom template background image (may be loading). */
  background: HTMLImageElement | null;
  /** Branding logo image (may be loading). */
  logo: HTMLImageElement | null;
  /** Legacy overlay image. */
  overlay: HTMLImageElement | null;
}

export interface FrameState {
  layout: LayoutMode;
  scene: Scene | null | undefined;
  branding: BrandingSettings;
  activeScream: ScreamAlert | null | undefined;
  nowPlaying: string | null | undefined;
  graphics: GraphicsState | null | undefined;
  /**
   * Editable graphics engine state (Phase 3, item 12). When present, its
   * visible items are drawn into the program output by `drawOverlays2D`
   * after the legacy graphics, in z-order.
   */
  engineGraphics?: GraphicsEngineState | null;
  showWatermark: boolean;
  mirrorCamera: boolean;
  /**
   * Green-screen key for the live camera (Phase 3, item 14). Per-source
   * SceneSource.chromaKey wins when a scene source carries its own.
   */
  chromaKey?: import('../compositor/chromaKey').ChromaKeySettings | null;
  /**
   * Render the independent 9:16 portrait composition (Phase 3, item 14:
   * dual-format broadcasting) instead of the landscape layout.
   */
  portrait?: boolean;
  /** A legacy main video URL is active. */
  hasMediaUrl: boolean;
  /** A screen-share stream is active. */
  hasScreenStream: boolean;
  media: FrameMedia;
  /** Resolve a cached image element for a URL (asset cache). */
  resolveImage: (url: string | undefined) => HTMLImageElement | null;
  /** Resolve a cached video element for a URL (asset cache). */
  resolveVideo: (url: string | undefined) => HTMLVideoElement | null;
  /**
   * Resolve the live video element for a guest-camera or virtual-anchor
   * scene source, by the source's deviceId (`guest:<guestId>` or
   * `avatar:<personaId>`). Optional — scenes without guest/avatar
   * sources never call it.
   */
  resolveGuest?: (source: SceneSource) => HTMLVideoElement | null;
  /**
   * Live caption text burned into the program feed (Phase 3, item 14).
   * Null/empty means no caption this frame.
   */
  caption?: string | null;
  /** Graphics settings for the live caption (position, size, colors). */
  captionGraphics?: import('../captionGraphics').CaptionGraphicsSettings | null;
}

/** Mutable render-owned state that persists across frames. */
export interface OverlayRuntime {
  /** Horizontal scroll position of the news ticker, in px. */
  tickerX: number;
  /** Per-item runtime for the graphics engine (ticker offsets, …). */
  graphics: GraphicsRuntime;
}

export function createOverlayRuntime(outputWidth: number): OverlayRuntime {
  return { tickerX: outputWidth, graphics: createGraphicsRuntime() };
}
