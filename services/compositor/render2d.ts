/**
 * Canvas 2D backend for the compositor (ChatScream Assembly Bible Phase 1,
 * item 2).
 *
 * This is the compatibility backend: the full frame — background, content
 * layers, branding, ticker, watermark, scream alerts, now-playing and
 * graphics overlays — drawn with the 2D API. The WebGL backend reuses
 * `drawOverlays2D` for its text/overlay pass (rendered to an offscreen
 * canvas and composited as a texture), so overlay behavior is identical
 * whichever backend is active.
 *
 * The drawing code is ported verbatim in behavior from the legacy
 * CanvasCompositor component; only the plumbing changed (inputs arrive as
 * a `FrameState` snapshot, mutable ticker state lives in `OverlayRuntime`).
 */

import { LayoutMode } from '../../types';
import { beginLayerTransform, buildContentLayers, coverFit } from './layers';
import type { RenderLayer } from './layers';
import type { FrameState, OverlayRuntime } from './frame';
import { drawEngineGraphics } from '../graphics/render';
import { applyChromaKeyToImageData, isChromaKeyEnabled } from './chromaKey';
import type { ChromaKeySettings } from './chromaKey';
import {
  formatCaptionText,
  normalizeCaptionGraphics,
  wrapCaptionLines,
} from '../captionGraphics';

/**
 * One scratch canvas per keyed source element, reused across frames so
 * the 2D chroma-key fallback does not allocate a canvas per frame.
 * The scratch is capped at 960px on its long edge: keying is a
 * compatibility fallback, and full-HD getImageData per frame is too slow
 * on the low-end devices the 2D backend exists for.
 */
const KEYED_SCRATCH_MAX = 960;
const keyedScratch = new WeakMap<object, HTMLCanvasElement>();

/**
 * Key a source element into a scratch canvas and return it with its
 * (possibly downscaled) source rect. Null when keying is unavailable
 * (no 2D context, e.g. jsdom) — the caller then draws unkeyed.
 */
function getKeyedSource(
  el: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  src: { sx: number; sy: number; sw: number; sh: number },
  settings: ChromaKeySettings,
): { canvas: HTMLCanvasElement; sw: number; sh: number } | null {
  let canvas = keyedScratch.get(el);
  if (!canvas) {
    canvas = document.createElement('canvas');
    keyedScratch.set(el, canvas);
  }
  const scale = Math.min(1, KEYED_SCRATCH_MAX / Math.max(src.sw, src.sh));
  const w = Math.max(1, Math.round(src.sw * scale));
  const h = Math.max(1, Math.round(src.sh * scale));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(el, src.sx, src.sy, src.sw, src.sh, 0, 0, w, h);
  let imageData: ImageData;
  try {
    imageData = ctx.getImageData(0, 0, w, h);
  } catch {
    return null;
  }
  applyChromaKeyToImageData(imageData.data, settings);
  ctx.putImageData(imageData, 0, 0);
  return { canvas, sw: w, sh: h };
}

function isVideoReady(el: HTMLVideoElement | null): boolean {
  return !!el && el.readyState >= 2 && el.videoWidth > 0;
}

function isImageReady(el: HTMLImageElement | HTMLCanvasElement | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLCanvasElement) return el.width > 0 && el.height > 0;
  return el.complete && el.naturalWidth > 0;
}

/** Draw the background: custom template image or the default gradient. */
export function drawBackground(
  ctx: CanvasRenderingContext2D,
  state: FrameState,
  w: number,
  h: number,
): void {
  const bg = state.media.background;
  if (state.scene === null || state.scene === undefined) {
    // Legacy mode only: scenes provide their own background via sources.
  }
  if (isImageReady(bg)) {
    ctx.drawImage(bg as HTMLImageElement, 0, 0, w, h);
    return;
  }
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#111827');
  grad.addColorStop(1, '#000000');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}

/** Draw one content layer (camera / screen / image / video). */
export function drawLayer(
  ctx: CanvasRenderingContext2D,
  layer: RenderLayer,
): void {
  const el = layer.element;
  if (!el) {
    if (layer.kind === 'camera') drawNoCamera(ctx, layer);
    return;
  }

  if (el instanceof HTMLVideoElement) {
    if (!isVideoReady(el)) {
      if (layer.kind === 'camera') drawNoCamera(ctx, layer);
      return;
    }
  } else if (!isImageReady(el)) {
    return;
  }

  const src = beginLayerTransform(ctx, layer);
  if (!src) {
    return;
  }

  // Green-screen key (Phase 3, item 14): key the source into a scratch
  // canvas first, then draw the keyed canvas with the same geometry.
  // When keying is unavailable the layer draws unkeyed rather than
  // disappearing.
  let drawEl: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement = el;
  let drawSrc = src;
  if (isChromaKeyEnabled(layer.chromaKey)) {
    const keyed = getKeyedSource(el, src, layer.chromaKey as ChromaKeySettings);
    if (keyed) {
      drawEl = keyed.canvas;
      drawSrc = { sx: 0, sy: 0, sw: keyed.sw, sh: keyed.sh };
    }
  }

  try {
    ctx.save();
    ctx.beginPath();
    ctx.rect(layer.x, layer.y, layer.width, layer.height);
    ctx.clip();
    const color = layer.colorAdjustments;
    if (color && 'filter' in ctx) {
      ctx.filter = `brightness(${color.brightness}) contrast(${color.contrast}) saturate(${color.saturation})`;
    }

    // A keyed source draws from the scratch canvas, but it is still the
    // same video underneath, so cover-fit still applies.
    if (layer.cover && el instanceof HTMLVideoElement) {
      const fit = coverFit(drawSrc.sw, drawSrc.sh, layer.width, layer.height);
      if (layer.mirror) {
        ctx.translate(layer.x + layer.width, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(
          drawEl,
          drawSrc.sx,
          drawSrc.sy,
          drawSrc.sw,
          drawSrc.sh,
          fit.offsetX,
          layer.y + fit.offsetY,
          fit.drawnW,
          fit.drawnH,
        );
      } else {
        ctx.drawImage(
          drawEl,
          drawSrc.sx,
          drawSrc.sy,
          drawSrc.sw,
          drawSrc.sh,
          layer.x + fit.offsetX,
          layer.y + fit.offsetY,
          fit.drawnW,
          fit.drawnH,
        );
      }
    } else if (layer.mirror) {
      ctx.translate(layer.x + layer.width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(drawEl, drawSrc.sx, drawSrc.sy, drawSrc.sw, drawSrc.sh, 0, layer.y, layer.width, layer.height);
    } else {
      ctx.drawImage(drawEl, drawSrc.sx, drawSrc.sy, drawSrc.sw, drawSrc.sh, layer.x, layer.y, layer.width, layer.height);
    }
    ctx.restore();
  } finally {
    // beginLayerTransform opened one save(); the inner save/restore above
    // is balanced, so close the transform save here.
    ctx.restore();
  }
}

function drawNoCamera(ctx: CanvasRenderingContext2D, layer: RenderLayer): void {
  ctx.save();
  ctx.fillStyle = '#1f2937';
  ctx.fillRect(layer.x, layer.y, layer.width, layer.height);
  ctx.fillStyle = '#4b5563';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 16px sans-serif';
  ctx.fillText('NO CAMERA', layer.x + layer.width / 2, layer.y + layer.height / 2);
  ctx.strokeStyle = '#374151';
  ctx.lineWidth = 1;
  ctx.strokeRect(layer.x, layer.y, layer.width, layer.height);
  ctx.restore();
}

/** Draw a scene `text` layer. */
export function drawTextLayer(
  ctx: CanvasRenderingContext2D,
  layer: RenderLayer,
  globalAlpha: number,
): void {
  ctx.save();
  ctx.globalAlpha = layer.opacity * globalAlpha;
  ctx.fillStyle = 'white';
  ctx.font = `${layer.fontSize ?? layer.height}px sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(layer.text ?? 'Scene Text', layer.x, layer.y + (layer.fontSize ?? layer.height));
  ctx.restore();
}

/**
 * Draw the content layers for one frame. `globalAlpha` is the scene
 * transition alpha applied to every layer (1 when no transition runs).
 */
export function drawContentLayers(
  ctx: CanvasRenderingContext2D,
  state: FrameState,
  w: number,
  h: number,
  globalAlpha = 1,
): RenderLayer[] {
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
    w,
    h,
  );

  for (const layer of layers) {
    if (layer.kind === 'text') {
      drawTextLayer(ctx, layer, globalAlpha);
      continue;
    }
    ctx.save();
    ctx.globalAlpha = globalAlpha;
    drawLayer(ctx, layer);
    ctx.restore();
  }

  // Legacy FULL_SCREEN placeholder when nothing fills the screen.
  if (
    !state.scene &&
    state.layout === LayoutMode.FULL_SCREEN &&
    !state.hasMediaUrl &&
    !state.hasScreenStream
  ) {
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    ctx.fillRect(0, h - 100, w, 100);
    ctx.fillStyle = 'white';
    ctx.font = '24px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Select Screen Share or Play Video to fill screen', w / 2, h - 40);
    ctx.restore();
  }
  return layers;
}

/**
 * Draw everything above the content layers: legacy overlay image,
 * branding lower-third + ticker, logo, watermark, scream alerts,
 * now-playing pill and graphics overlays (scoreboard, timer, lower-third,
 * custom images). The caller is responsible for clearing the target
 * canvas first when this is used as the WebGL overlay pass.
 */
export function drawOverlays2D(
  ctx: CanvasRenderingContext2D,
  state: FrameState,
  runtime: OverlayRuntime,
  w: number,
  h: number,
): void {
  const brand = state.branding;

  // Legacy overlay image (full-bleed when large, corner logo when small).
  if (!state.scene && isImageReady(state.media.overlay)) {
    const img = state.media.overlay as HTMLImageElement;
    if (img.naturalWidth > 500) {
      ctx.drawImage(img, 0, 0, w, h);
    } else {
      const logoSize = 120;
      ctx.drawImage(img, w - logoSize - 30, 30, logoSize, logoSize);
    }
  }

  // Branding lower-third.
  if (brand.showLowerThird && (brand.presenterName || brand.presenterTitle)) {
    const startX = 60;
    const startY = h - 160;

    ctx.fillStyle = brand.primaryColor;
    ctx.fillRect(startX, startY, 400, 50);

    ctx.fillStyle = 'white';
    ctx.font = 'bold 28px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(brand.presenterName, startX + 20, startY + 25);

    if (brand.presenterTitle) {
      ctx.fillStyle = brand.accentColor;
      ctx.fillRect(startX, startY + 50, 300, 30);
      ctx.fillStyle = 'white';
      ctx.font = '16px sans-serif';
      ctx.fillText(brand.presenterTitle, startX + 20, startY + 65);
    }
  }

  // Ticker.
  if (brand.showTicker && brand.tickerText) {
    const tickerH = 50;
    const tickerY = h - tickerH;

    ctx.fillStyle = brand.primaryColor;
    ctx.fillRect(0, tickerY, w, tickerH);

    const labelW = 120;
    ctx.fillStyle = brand.accentColor;
    ctx.fillRect(0, tickerY, labelW, tickerH);

    ctx.fillStyle = 'white';
    ctx.font = 'bold 16px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('NEWS', labelW / 2, tickerY + tickerH / 2);

    ctx.textAlign = 'left';
    ctx.font = '20px sans-serif';

    const textWidth = ctx.measureText(brand.tickerText).width;
    const tickerSpeed = 2; // px per frame

    runtime.tickerX -= tickerSpeed;
    if (runtime.tickerX < -textWidth) runtime.tickerX = w;
    if (runtime.tickerX > w && runtime.tickerX !== w) runtime.tickerX = w;

    ctx.save();
    ctx.beginPath();
    ctx.rect(labelW, tickerY, w - labelW, tickerH);
    ctx.clip();
    ctx.fillText(brand.tickerText, labelW + 20 + runtime.tickerX, tickerY + tickerH / 2);
    ctx.restore();
  }

  // Branding logo.
  if (brand.showLogo && isImageReady(state.media.logo)) {
    const logo = state.media.logo as HTMLImageElement;
    const logoSize = 100;
    let lx = 30;
    let ly = 30;
    if (brand.logoPosition === 'top-right') lx = w - logoSize - 30;
    else if (brand.logoPosition === 'bottom-left')
      ly = h - logoSize - (brand.showTicker ? 80 : 30);
    else if (brand.logoPosition === 'bottom-right') {
      lx = w - logoSize - 30;
      ly = h - logoSize - (brand.showTicker ? 80 : 30);
    }

    ctx.save();
    ctx.globalAlpha = brand.logoOpacity;
    ctx.drawImage(logo, lx, ly, logoSize, logoSize);
    ctx.restore();
  }

  // Watermark (free tier).
  if (state.showWatermark) {
    const watermarkText = 'ChatScream';
    const padding = 16;
    const cornerX = w - padding;
    const cornerY = padding;

    ctx.font = 'bold 18px sans-serif';
    const textMetrics = ctx.measureText(watermarkText);
    const pillWidth = textMetrics.width + 24;
    const pillHeight = 32;
    const pillX = cornerX - pillWidth;
    const pillY = cornerY;

    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillWidth, pillHeight, 6);
    ctx.fill();

    ctx.strokeStyle = '#6366f1';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.globalAlpha = 1;

    const gradient = ctx.createLinearGradient(pillX, pillY, pillX + pillWidth, pillY);
    gradient.addColorStop(0, '#818cf8');
    gradient.addColorStop(1, '#c084fc');
    ctx.fillStyle = gradient;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(watermarkText, pillX + pillWidth / 2, pillY + pillHeight / 2);

    ctx.globalAlpha = 0.75;
    ctx.font = 'bold 10px sans-serif';
    ctx.fillStyle = '#fbbf24';
    ctx.textAlign = 'right';
    ctx.fillText('FREE', cornerX - 8, cornerY + pillHeight + 14);
    ctx.restore();
  }

  // Scream alerts.
  const activeScream = state.activeScream;
  if (activeScream) {
    const tier = activeScream.tier;
    ctx.save();

    if (tier.effects.animation === 'shake' || tier.effects.animation === 'explode') {
      const intensity = tier.id === 'maximum' ? 10 : 4;
      ctx.translate(
        Math.random() * intensity - intensity / 2,
        Math.random() * intensity - intensity / 2,
      );
    }

    if (tier.effects.overlay === 'fullscreen') {
      const grad = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      grad.addColorStop(0, 'rgba(239, 68, 68, 0.8)');
      grad.addColorStop(1, 'rgba(127, 29, 29, 0.9)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    const alertW = tier.effects.overlay === 'fullscreen' ? 800 : 400;
    const alertH = 150;
    const ax = (w - alertW) / 2;
    const ay = tier.effects.overlay === 'fullscreen' ? (h - alertH) / 2 : 100;

    ctx.fillStyle = tier.id === 'maximum' ? '#000' : 'rgba(0,0,0,0.85)';
    ctx.strokeStyle = tier.id === 'maximum' ? '#ef4444' : '#fbbf24';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(ax, ay, alertW, alertH, 12);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fff';
    ctx.font = 'bold 24px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      `${activeScream.donorName} DONATED $${activeScream.amount}`,
      ax + alertW / 2,
      ay + 50,
    );

    ctx.fillStyle = tier.id === 'maximum' ? '#f87171' : '#fbbf24';
    ctx.font = `italic ${tier.id === 'maximum' ? '32px' : '20px'} sans-serif`;
    ctx.fillText(`"${activeScream.message}"`, ax + alertW / 2, ay + 100);

    if (tier.effects.animation === 'explode') {
      for (let i = 0; i < 20; i++) {
        ctx.fillStyle = `hsl(${Math.random() * 360}, 100%, 50%)`;
        ctx.beginPath();
        ctx.arc(Math.random() * w, Math.random() * h, Math.random() * 10, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  // Now playing.
  if (brand.showNowPlaying && state.nowPlaying) {
    const npW = 300;
    const npH = 40;
    const npx = 30;
    const npy = 30;

    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    ctx.strokeStyle = brand.primaryColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(npx, npy, npW, npH, 20);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = brand.accentColor;
    ctx.beginPath();
    ctx.arc(npx + 20, npy + 20, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#fff';
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`🎶 ${state.nowPlaying}`, npx + 40, npy + 20);
    ctx.restore();
  }

  // Graphics overlays.
  const gfx = state.graphics;
  if (gfx) {
    if (gfx.scoreboard?.visible) {
      const sb = gfx.scoreboard;
      const sbW = 380;
      const sbH = 56;
      const sbX = (w - sbW) / 2;
      const sbY = 20;

      ctx.save();
      ctx.fillStyle = sb.team1.color;
      ctx.fillRect(sbX, sbY, sbW / 2, sbH);
      ctx.fillStyle = sb.team2.color;
      ctx.fillRect(sbX + sbW / 2, sbY, sbW / 2, sbH);

      ctx.fillStyle = '#fff';
      ctx.font = 'bold 14px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(sb.team1.name, sbX + sbW / 4, sbY + 6);
      ctx.fillText(sb.team2.name, sbX + (sbW * 3) / 4, sbY + 6);

      ctx.font = 'bold 22px sans-serif';
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(sb.team1.score), sbX + sbW / 4, sbY + sbH - 4);
      ctx.fillText(String(sb.team2.score), sbX + (sbW * 3) / 4, sbY + sbH - 4);

      ctx.fillStyle = '#000';
      ctx.fillRect(sbX + sbW / 2 - 30, sbY, 60, sbH);
      ctx.fillStyle = '#fbbf24';
      ctx.font = 'bold 11px sans-serif';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'center';
      ctx.fillText(sb.period, sbX + sbW / 2, sbY + 8);
      ctx.font = '12px monospace';
      ctx.textBaseline = 'bottom';
      ctx.fillText(sb.clock, sbX + sbW / 2, sbY + sbH - 6);

      ctx.strokeStyle = '#000';
      ctx.lineWidth = 2;
      ctx.strokeRect(sbX, sbY, sbW, sbH);
      ctx.restore();
    }

    if (gfx.timer?.visible) {
      const tm = gfx.timer;
      const secs = tm.seconds;
      const mm = Math.floor(secs / 60)
        .toString()
        .padStart(2, '0');
      const ss = (secs % 60).toString().padStart(2, '0');
      const timerText = `${mm}:${ss}`;

      ctx.save();
      const tmW = 260;
      const tmH = 70;
      const tmX = (w - tmW) / 2;
      const tmY = (h - tmH) / 2;

      ctx.fillStyle = 'rgba(0,0,0,0.8)';
      ctx.beginPath();
      ctx.roundRect(tmX, tmY, tmW, tmH, 12);
      ctx.fill();

      ctx.fillStyle = '#fff';
      ctx.font = 'bold 32px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(timerText, tmX + tmW / 2, tmY + tmH / 2 + (tm.label ? 6 : 0));

      if (tm.label) {
        ctx.font = '13px sans-serif';
        ctx.fillStyle = '#a5b4fc';
        ctx.fillText(tm.label, tmX + tmW / 2, tmY + 18);
      }
      ctx.restore();
    }

    if (gfx.lowerThird?.visible && (gfx.lowerThird.name || gfx.lowerThird.title)) {
      const l3 = gfx.lowerThird;
      const l3X = 60;
      const l3Y = h - 160;
      ctx.save();

      ctx.fillStyle = l3.bgColor;
      ctx.fillRect(l3X, l3Y, 400, 50);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 28px sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(l3.name, l3X + 20, l3Y + 25);

      if (l3.title) {
        ctx.fillStyle = l3.accentColor;
        ctx.fillRect(l3X, l3Y + 50, 300, 30);
        ctx.fillStyle = '#fff';
        ctx.font = '16px sans-serif';
        ctx.fillText(l3.title, l3X + 20, l3Y + 65);
      }
      ctx.restore();
    }

    if (gfx.images) {
      gfx.images.forEach((img) => {
        if (!img.visible || !img.url) return;
        const cached = state.resolveImage(img.url);
        if (!cached || !isImageReady(cached)) return;

        const imgW = cached.naturalWidth * img.scale;
        const imgH = cached.naturalHeight * img.scale;
        let ix = 0;
        let iy = 0;
        const pad = 20;
        switch (img.position) {
          case 'top-left':
            ix = pad;
            iy = pad;
            break;
          case 'top-right':
            ix = w - imgW - pad;
            iy = pad;
            break;
          case 'bottom-left':
            ix = pad;
            iy = h - imgH - pad;
            break;
          case 'bottom-right':
            ix = w - imgW - pad;
            iy = h - imgH - pad;
            break;
          case 'center':
            ix = (w - imgW) / 2;
            iy = (h - imgH) / 2;
            break;
        }
        ctx.drawImage(cached, ix, iy, imgW, imgH);
      });
    }
  }

  // Graphics engine (Phase 3, item 12): editable items + branding kits.
  // Drawn last so engine graphics sit on top of the legacy overlays.
  // This is the program-output path — the WebGL backend reuses this same
  // pass on its offscreen overlay canvas, so preview and program match.
  drawEngineGraphics(
    ctx,
    state.engineGraphics,
    runtime.graphics,
    w,
    h,
    state.resolveImage,
    state.resolveVideo,
  );

  // Live captions (Phase 3, item 14): burned into the program feed with
  // the configured graphics. Drawn last so they sit above every overlay.
  drawLiveCaptions(ctx, state, w, h);
}

/**
 * Draw the live caption (speech-to-text) with the configured graphics:
 * wrapped lines, background pill, optional outline, top/center/bottom
 * position. The font size is authored for a 1080p frame and scaled to
 * the actual output height.
 */
export function drawLiveCaptions(
  ctx: CanvasRenderingContext2D,
  state: FrameState,
  w: number,
  h: number,
): void {
  const text = state.caption?.trim();
  const graphics = state.captionGraphics;
  if (!text || !graphics?.enabled) return;
  const settings = normalizeCaptionGraphics(graphics);
  const scale = h / 1080;
  const fontSize = Math.max(12, Math.round(settings.fontSize * scale));
  const lines = wrapCaptionLines(
    formatCaptionText(text, settings),
    settings.maxCharsPerLine,
    settings.maxLines,
  );
  if (lines.length === 0) return;

  const lineHeight = Math.round(fontSize * 1.35);
  const padX = Math.round(12 * scale);
  const padY = Math.round(4 * scale);
  const blockH = lines.length * lineHeight + padY * 2;
  const margin = Math.round(24 * scale);
  const top =
    settings.position === 'top'
      ? margin
      : settings.position === 'center'
        ? Math.round((h - blockH) / 2)
        : h - blockH - margin;

  ctx.save();
  ctx.font = `${fontSize}px ${settings.fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, i) => {
    const lineW = ctx.measureText(line).width;
    const pillW = lineW + padX * 2;
    const pillX = (w - pillW) / 2;
    const pillY = top + i * lineHeight;
    ctx.globalAlpha = settings.backgroundOpacity;
    ctx.fillStyle = settings.backgroundColor;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, lineHeight, 6 * scale);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = settings.textColor;
    if (settings.outline) {
      ctx.strokeStyle = 'rgba(0,0,0,0.9)';
      ctx.lineWidth = Math.max(1, Math.round(2 * scale));
      ctx.strokeText(line, w / 2, pillY + lineHeight / 2);
    }
    ctx.fillText(line, w / 2, pillY + lineHeight / 2);
  });
  ctx.restore();
}

/** Full 2D frame: background + content layers + overlays. */
export function drawFrame2D(
  ctx: CanvasRenderingContext2D,
  state: FrameState,
  runtime: OverlayRuntime,
  w: number,
  h: number,
  globalAlpha = 1,
): void {
  drawBackground(ctx, state, w, h);
  drawContentLayers(ctx, state, w, h, globalAlpha);
  drawOverlays2D(ctx, state, runtime, w, h);
}
