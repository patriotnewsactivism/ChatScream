/**
 * ProgramRenderer — the standalone rendering engine for the ChatScream
 * studio (Assembly Bible Phase 1, item 2).
 *
 * This module owns ALL rendering. React (components/CanvasCompositor.tsx)
 * is a thin shell: it resolves live media elements, hands the renderer a
 * `FrameState` snapshot when props change, and calls `getOutputStream()`.
 * No draw logic lives in the component anymore.
 *
 * Guarantees:
 * - One persistent program output stream: `getOutputStream()` calls
 *   `canvas.captureStream()` exactly once for the renderer's lifetime.
 *   Profile changes resize the canvas (the stream follows the canvas
 *   element) and frame-rate changes re-pace the draw loop; the stream
 *   object is never recreated mid-broadcast.
 * - Backend: WebGL when available (preference `auto`/`webgl`), Canvas 2D
 *   as the compatibility fallback; a failed WebGL init falls back cleanly.
 * - Media decoding stays separate from scene switching: the renderer only
 *   ever draws elements handed to it (asset cache / component-owned
 *   elements). A switch snapshots the outgoing frame and starts a
 *   transition — it never touches a media element.
 * - Slower devices: the draw loop paces to the profile frame rate and,
 *   in `auto` preview mode, halves the preview draw rate when frame times
 *   stay over budget; the program output stream is unaffected.
 */

import type { SceneTransition } from '../../types';
import {
  getProfile,
  resolveFrameRate,
  resolveProfile,
} from './profiles';
import type { OutputProfileId, ResolvedProfile } from './profiles';
import {
  describeTransitionFrame,
  transitionDurationMs,
  transitionProgress,
} from './transitions';
import type { TransitionFrame } from './transitions';
import { buildContentLayers } from './layers';
import { drawFrame2D } from './render2d';
import {
  WebGLCompositor,
  probeWebGLSupport,
  transitionShaderMode,
} from './renderWebgl';
import { createOverlayRuntime } from './frame';
import type { FrameState, OverlayRuntime } from './frame';

export type RendererBackend = 'webgl' | 'canvas2d' | 'unavailable';
export type BackendPreference = 'auto' | 'webgl' | 'canvas2d';
export type PreviewQuality = 'auto' | 'full' | 'reduced';

export interface RendererOptions {
  profile?: OutputProfileId | string;
  frameRate?: number;
  backend?: BackendPreference;
  previewQuality?: PreviewQuality;
}

export interface RendererStats {
  backend: RendererBackend;
  profile: OutputProfileId;
  width: number;
  height: number;
  frameRate: number;
  framesRendered: number;
  framesSkipped: number;
  /** Exponential moving average of draw time, ms. */
  avgFrameMs: number;
  /** Current adaptive skip factor (1 = every paced frame, 2 = every other). */
  skipFactor: number;
  transitionActive: boolean;
  outputStreamActive: boolean;
}

interface ActiveTransition {
  transition: SceneTransition;
  durationMs: number;
  startTime: number;
}

export class ProgramRenderer {
  private canvas: HTMLCanvasElement;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private gl: WebGLCompositor | null = null;
  private backend: RendererBackend = 'unavailable';
  private backendPreference: BackendPreference;
  private previewQuality: PreviewQuality;
  private profile: ResolvedProfile;
  private frameState: FrameState | null = null;
  private runtime: OverlayRuntime;
  private outputStream: MediaStream | null = null;
  private rafId = 0;
  private running = false;
  private lastFrameTime = 0;
  private framesRendered = 0;
  private framesSkipped = 0;
  private avgFrameMs = 0;
  private skipFactor = 1;
  private skipCounter = 0;
  private slowStreak = 0;
  private transition: ActiveTransition | null = null;
  /** Snapshot of the outgoing frame (2D transitions) / scratch canvas. */
  private prevCanvas: HTMLCanvasElement | null = null;
  private prevCtx: CanvasRenderingContext2D | null = null;
  private transitionCanvas: HTMLCanvasElement | null = null;
  private transitionCtx: CanvasRenderingContext2D | null = null;

  constructor(canvas: HTMLCanvasElement, options: RendererOptions = {}) {
    this.canvas = canvas;
    this.backendPreference = options.backend ?? 'auto';
    this.previewQuality = options.previewQuality ?? 'auto';
    this.profile = resolveProfile(options.profile, options.frameRate);
    this.runtime = createOverlayRuntime(this.profile.width);
    this.applyCanvasSize();
    this.initBackend();
  }

  // ── Setup ──────────────────────────────────────────────────────────────

  private applyCanvasSize(): void {
    this.canvas.width = this.profile.width;
    this.canvas.height = this.profile.height;
  }

  private initBackend(): void {
    const wantGl = this.backendPreference !== 'canvas2d';
    // Probe on a scratch canvas first: claiming the display canvas for GL
    // and then failing would make the 2D fallback unreachable.
    if (wantGl && probeWebGLSupport()) {
      try {
        this.gl = new WebGLCompositor(this.canvas, this.profile.width, this.profile.height);
        this.backend = 'webgl';
        return;
      } catch (err) {
        console.warn('WebGL compositor unavailable, falling back to Canvas 2D', err);
        this.gl = null;
      }
    }
    const ctx = this.canvas.getContext('2d');
    if (ctx) {
      this.ctx2d = ctx;
      this.backend = 'canvas2d';
    } else {
      this.backend = 'unavailable';
      console.error('ProgramRenderer: no 2D or WebGL context available');
    }
  }

  getBackend(): RendererBackend {
    return this.backend;
  }

  getProfile(): ResolvedProfile {
    return this.profile;
  }

  // ── Profile / frame rate ───────────────────────────────────────────────

  /**
   * Change the output profile. Resizes the canvas (the persistent output
   * stream follows the canvas element) and re-paces the draw loop. The
   * output stream object is never recreated.
   */
  setProfile(profileId: OutputProfileId | string, frameRate?: number): void {
    const next = resolveProfile(profileId, frameRate ?? this.profile.frameRate);
    const sizeChanged = next.width !== this.profile.width || next.height !== this.profile.height;
    this.profile = next;
    if (sizeChanged) {
      this.applyCanvasSize();
      this.runtime.tickerX = next.width;
      if (this.gl) this.gl.resize(next.width, next.height);
      this.prevCanvas = null;
      this.transitionCanvas = null;
    }
  }

  setFrameRate(frameRate: number): void {
    this.profile = {
      ...this.profile,
      frameRate: resolveFrameRate(this.profile.id, frameRate),
    };
  }

  setPreviewQuality(quality: PreviewQuality): void {
    this.previewQuality = quality;
    this.skipFactor = quality === 'reduced' ? 2 : 1;
  }

  // ── Frame input ────────────────────────────────────────────────────────

  setFrameState(state: FrameState): void {
    this.frameState = state;
  }

  // ── Scene transitions ──────────────────────────────────────────────────

  /**
   * Begin the transition into a new scene, using the incoming scene's
   * stored transition. A cut (or zero duration) completes instantly. The
   * outgoing frame is snapshotted for the 2D path; the WebGL path keeps
   * the previous frame in its frame texture, so no snapshot is needed.
   * Media elements are untouched.
   */
  beginSceneTransition(transition: SceneTransition | undefined | null): void {
    const durationMs = transitionDurationMs(transition);
    if (!transition || durationMs <= 0) {
      this.transition = null;
      return;
    }
    if (this.backend === 'canvas2d') this.snapshotPreviousFrame();
    this.transition = { transition, durationMs, startTime: performance.now() };
  }

  private snapshotPreviousFrame(): void {
    if (!this.prevCanvas) {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      // No 2D context (e.g. jsdom): keep prevCanvas null so the transition
      // path falls back to a direct draw instead of compositing nothing.
      if (!ctx) return;
      this.prevCanvas = canvas;
      this.prevCtx = ctx;
    }
    if (!this.prevCtx) return;
    this.prevCanvas.width = this.profile.width;
    this.prevCanvas.height = this.profile.height;
    this.prevCtx.drawImage(this.canvas, 0, 0);
  }

  private getTransitionCanvas(): HTMLCanvasElement | null {
    if (!this.transitionCanvas) {
      this.transitionCanvas = document.createElement('canvas');
      this.transitionCtx = this.transitionCanvas.getContext('2d');
    }
    if (!this.transitionCtx) return null;
    this.transitionCanvas.width = this.profile.width;
    this.transitionCanvas.height = this.profile.height;
    return this.transitionCanvas;
  }

  // ── Output stream ──────────────────────────────────────────────────────

  /**
   * The single persistent program output stream. Created once; every later
   * call returns the same object, across scene switches, profile changes
   * and transitions.
   */
  getOutputStream(): MediaStream {
    if (this.outputStream) return this.outputStream;
    if (typeof this.canvas.captureStream === 'function') {
      this.outputStream = this.canvas.captureStream(this.profile.frameRate);
    } else {
      try {
        this.outputStream = new MediaStream();
      } catch {
        // Non-browser environments (jsdom) without MediaStream: return a
        // minimal stand-in so callers can still hold a stable reference.
        this.outputStream = { getTracks: () => [] } as unknown as MediaStream;
      }
    }
    return this.outputStream;
  }

  // ── Run loop ───────────────────────────────────────────────────────────

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastFrameTime = 0;
    const tick = (now: number) => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(tick);
      this.maybeDrawFrame(now);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  /** Draw one frame immediately (used by tests and by manual stepping). */
  drawNow(now: number = performance.now()): void {
    this.drawFrame(now);
  }

  private maybeDrawFrame(now: number): void {
    const interval = 1000 / this.profile.frameRate;
    if (this.lastFrameTime && now - this.lastFrameTime < interval * 0.9) {
      this.framesSkipped++;
      return;
    }
    // Adaptive preview: on a sustained slow device, render every other
    // paced frame instead of dropping the whole loop.
    if (this.skipFactor > 1) {
      this.skipCounter++;
      if (this.skipCounter % this.skipFactor !== 0) {
        this.framesSkipped++;
        this.lastFrameTime = now;
        return;
      }
    }
    this.lastFrameTime = now;
    this.drawFrame(now);
  }

  private drawFrame(now: number): void {
    const state = this.frameState;
    if (!state) return;
    const { width, height } = this.profile;
    const started = performance.now();

    // Transition progress for this frame.
    let transitionDesc: TransitionFrame | null = null;
    let transitionMode = 0;
    let transitionProgressValue = 1;
    if (this.transition) {
      const elapsed = now - this.transition.startTime;
      const progress = transitionProgress(this.transition.transition, elapsed);
      transitionDesc = describeTransitionFrame(
        this.transition.transition,
        progress,
        width,
        height,
      );
      transitionMode = transitionShaderMode(this.transition.transition.type);
      transitionProgressValue = progress;
      if (transitionDesc.done) this.transition = null;
    }

    const layers = buildContentLayers(
      {
        scene: state.scene,
        layout: state.layout,
        cameraElement: state.media.camera,
        screenElement: state.media.screen,
        mediaElement: state.media.media,
        hasMediaUrl: state.hasMediaUrl,
        hasScreenStream: state.hasScreenStream,
        resolveImage: state.resolveImage,
        resolveVideo: state.resolveVideo,
        resolveGuest: state.resolveGuest,
        mirrorCamera: state.mirrorCamera,
        chromaKey: state.chromaKey,
        portrait: state.portrait,
      },
      width,
      height,
    );

    if (this.backend === 'webgl' && this.gl) {
      this.gl.renderFrame(state, this.runtime, layers, {
        transition:
          transitionDesc && this.transition
            ? { ...transitionDesc, mode: transitionMode, progress: transitionProgressValue }
            : null,
      });
    } else if (this.backend === 'canvas2d' && this.ctx2d) {
      if (transitionDesc && this.transition && this.prevCanvas) {
        const scratch = this.getTransitionCanvas();
        if (scratch && this.transitionCtx) {
          drawFrame2D(this.transitionCtx, state, this.runtime, width, height);
          this.compositeTransition(this.ctx2d, this.prevCanvas, scratch, transitionDesc);
        } else {
          drawFrame2D(this.ctx2d, state, this.runtime, width, height);
        }
      } else {
        drawFrame2D(this.ctx2d, state, this.runtime, width, height);
      }
    }

    const elapsedMs = performance.now() - started;
    this.framesRendered++;
    this.avgFrameMs =
      this.avgFrameMs === 0 ? elapsedMs : this.avgFrameMs * 0.9 + elapsedMs * 0.1;
    this.adaptPreview(elapsedMs);
  }

  /** Composite a 2D transition: new frame + outgoing snapshot per descriptor. */
  private compositeTransition(
    ctx: CanvasRenderingContext2D,
    prev: HTMLCanvasElement,
    curr: HTMLCanvasElement,
    desc: TransitionFrame,
  ): void {
    const { width, height } = this.profile;
    ctx.clearRect(0, 0, width, height);
    this.drawTransitionLayer(ctx, curr, desc.current, width, height);
    if (desc.previous) this.drawTransitionLayer(ctx, prev, desc.previous, width, height);
  }

  private drawTransitionLayer(
    ctx: CanvasRenderingContext2D,
    img: HTMLCanvasElement,
    t: TransitionFrame['current'],
    width: number,
    height: number,
  ): void {
    ctx.save();
    ctx.globalAlpha = t.alpha;
    if (t.clip) {
      ctx.beginPath();
      ctx.rect(t.clip.x, t.clip.y, t.clip.width, t.clip.height);
      ctx.clip();
    }
    if (t.translateX !== 0 || t.translateY !== 0) ctx.translate(t.translateX, t.translateY);
    if (t.scale !== 1) {
      ctx.translate(width / 2, height / 2);
      ctx.scale(t.scale, t.scale);
      ctx.translate(-width / 2, -height / 2);
    }
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  }

  /**
   * Adaptive preview reduction: if draws stay over 80% of the frame
   * budget, halve the preview draw rate; recover when draws get cheap
   * again. `reduced`/`full` preview modes override this.
   */
  private adaptPreview(frameMs: number): void {
    if (this.previewQuality !== 'auto') return;
    const interval = 1000 / this.profile.frameRate;
    if (frameMs > interval * 0.8) {
      this.slowStreak++;
      if (this.slowStreak >= 30 && this.skipFactor === 1) this.skipFactor = 2;
    } else if (frameMs < interval * 0.4) {
      this.slowStreak = 0;
      if (this.skipFactor > 1) this.skipFactor = 1;
    } else {
      this.slowStreak = 0;
    }
  }

  getStats(): RendererStats {
    return {
      backend: this.backend,
      profile: this.profile.id,
      width: this.profile.width,
      height: this.profile.height,
      frameRate: this.profile.frameRate,
      framesRendered: this.framesRendered,
      framesSkipped: this.framesSkipped,
      avgFrameMs: Math.round(this.avgFrameMs * 100) / 100,
      skipFactor: this.skipFactor,
      transitionActive: this.transition !== null,
      outputStreamActive: this.outputStream !== null,
    };
  }

  destroy(): void {
    this.stop();
    this.transition = null;
    if (this.gl) {
      this.gl.destroy();
      this.gl = null;
    }
    this.ctx2d = null;
    if (this.outputStream) {
      for (const track of this.outputStream.getTracks()) track.stop();
      this.outputStream = null;
    }
  }
}

/** Re-exported so the component can resolve profiles the same way. */
export { getProfile };
