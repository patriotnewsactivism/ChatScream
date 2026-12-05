/**
 * Graphics engine renderer (Assembly Bible Phase 3, item 12).
 *
 * Draws every visible `GraphicItem` onto a 2D canvas context. This is the
 * single draw path for engine graphics: `drawOverlays2D` in
 * `services/compositor/render2d.ts` calls it, so the same composition
 * lands in the program output (Canvas 2D backend directly, WebGL backend
 * via its offscreen overlay canvas) and in the local preview.
 *
 * Layout is expressed against the 1920x1080 reference frame and scaled to
 * the active output size. Time-varying items (tickers, countdowns,
 * stingers, comments, in-animations) read `now` (epoch ms) and the
 * per-item mutable `GraphicsRuntime` owned by the compositor.
 */

import type {
  GraphicAnchor,
  GraphicItem,
  GraphicsEngineState,
  GraphicsRuntime,
} from './types';
import { fontFamilyCss } from './types';
import { countdownRemaining, formatCountdown, isCommentActive, stingerProgress } from './engine';

export const REFERENCE_WIDTH = 1920;
export const REFERENCE_HEIGHT = 1080;

export type ResolveImageFn = (url: string | undefined) => HTMLImageElement | null;
export type ResolveVideoFn = (url: string | undefined) => HTMLVideoElement | null;

function isImageReady(el: HTMLImageElement | HTMLCanvasElement | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLCanvasElement) return el.width > 0 && el.height > 0;
  return el.complete && el.naturalWidth > 0;
}

function isVideoReady(el: HTMLVideoElement | null): boolean {
  return !!el && el.readyState >= 2 && el.videoWidth > 0;
}

/**
 * Resolve an item's anchor to the top-left corner of a box of the given
 * size, in output pixels. Offsets are reference-frame px, scaled to the
 * output size.
 */
export function anchorPosition(
  anchor: GraphicAnchor,
  offsetX: number,
  offsetY: number,
  boxW: number,
  boxH: number,
  w: number,
  h: number,
): { x: number; y: number } {
  const sx = w / REFERENCE_WIDTH;
  const sy = h / REFERENCE_HEIGHT;
  const ox = offsetX * sx;
  const oy = offsetY * sy;
  switch (anchor) {
    case 'top-left':
      return { x: ox, y: oy };
    case 'top-right':
      return { x: w - boxW - ox, y: oy };
    case 'bottom-left':
      return { x: ox, y: h - boxH - oy };
    case 'bottom-right':
      return { x: w - boxW - ox, y: h - boxH - oy };
    case 'top-center':
      return { x: (w - boxW) / 2 + ox, y: oy };
    case 'bottom-center':
      return { x: (w - boxW) / 2 + ox, y: h - boxH - oy };
    case 'center':
      return { x: (w - boxW) / 2 + ox, y: (h - boxH) / 2 + oy };
    default:
      return { x: ox, y: oy };
  }
}

/**
 * In-animation progress 0..1 for an item, from its `shownAt` stamp.
 * 'none' is instant; 'pulse'/'flash' are continuous and return 1 here
 * (their motion is computed in the draw functions from `now`).
 */
export function animationProgress(item: GraphicItem, now: number): number {
  if (item.animation === 'none' || item.shownAt === null) return 1;
  if (item.animation === 'pulse' || item.animation === 'flash') return 1;
  const p = (now - item.shownAt) / Math.max(1, item.animationDurationMs);
  return Math.min(1, Math.max(0, p));
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const n = parseInt(full.slice(0, 6), 16);
  if (Number.isNaN(n)) return [0, 255, 0];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Key a green/blue screen out of an ImageData buffer in place.
 * Pixels closer than `similarity` to the key colour become transparent;
 * pixels within the `smoothness` band above it fade out.
 */
export function applyChromaKeyToImageData(
  data: Uint8ClampedArray,
  keyColor: string,
  similarity: number,
  smoothness: number,
): void {
  const [kr, kg, kb] = hexToRgb(keyColor);
  const maxDist = Math.sqrt(3 * 255 * 255);
  const low = similarity * maxDist;
  const high = low + Math.max(0.001, smoothness) * maxDist;
  for (let i = 0; i < data.length; i += 4) {
    const dr = data[i] - kr;
    const dg = data[i + 1] - kg;
    const db = data[i + 2] - kb;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    if (dist <= low) {
      data[i + 3] = 0;
    } else if (dist < high) {
      data[i + 3] = Math.round(data[i + 3] * ((dist - low) / (high - low)));
    }
  }
}

// Scratch canvas reused for chroma-key processing (one per page; the key
// is computed at a capped width so a 1080p source does not cost 2M
// pixels of work per frame).
let chromaScratch: HTMLCanvasElement | null = null;
let chromaScratchCtx: CanvasRenderingContext2D | null | undefined;

function getChromaScratch(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  try {
    if (!chromaScratch) {
      chromaScratch = document.createElement('canvas');
      chromaScratchCtx = chromaScratch.getContext('2d');
    }
    if (!chromaScratch || !chromaScratchCtx) return null;
    return { canvas: chromaScratch, ctx: chromaScratchCtx };
  } catch {
    return null;
  }
}

/** Draw a video/image element with its key colour removed. */
function drawChromaKeyed(
  ctx: CanvasRenderingContext2D,
  el: HTMLVideoElement | HTMLImageElement,
  item: Extract<GraphicItem, { kind: 'chroma-key' }>,
  x: number,
  y: number,
  drawW: number,
  drawH: number,
): void {
  const scratch = getChromaScratch();
  if (!scratch) {
    // No 2D scratch context (e.g. jsdom): fall back to an unkeyed draw
    // rather than dropping the source entirely.
    ctx.drawImage(el, x, y, drawW, drawH);
    return;
  }
  const srcW = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth;
  const srcH = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
  const capW = 640;
  const scale = Math.min(1, capW / Math.max(1, srcW));
  const sw = Math.max(1, Math.round(srcW * scale));
  const sh = Math.max(1, Math.round(srcH * scale));
  scratch.canvas.width = sw;
  scratch.canvas.height = sh;
  scratch.ctx.drawImage(el, 0, 0, sw, sh);
  let imageData: ImageData;
  try {
    imageData = scratch.ctx.getImageData(0, 0, sw, sh);
  } catch {
    ctx.drawImage(el, x, y, drawW, drawH);
    return;
  }
  applyChromaKeyToImageData(imageData.data, item.keyColor, item.similarity, item.smoothness);
  scratch.ctx.putImageData(imageData, 0, 0);
  ctx.drawImage(scratch.canvas, x, y, drawW, drawH);
}

// ── Per-kind drawing ───────────────────────────────────────────────────────

function drawLowerThird(
  ctx: CanvasRenderingContext2D,
  item: Extract<GraphicItem, { kind: 'lower-third' }>,
  w: number,
  h: number,
  scale: number,
): void {
  if (!item.line1 && !item.line2) return;
  const boxW = 400 * scale;
  const boxH = 50 * scale;
  const { x, y } = anchorPosition(item.anchor, item.offsetX, item.offsetY, boxW, boxH, w, h);
  const font = fontFamilyCss(item.fontFamily);
  ctx.fillStyle = item.primaryColor;
  ctx.fillRect(x, y, boxW, boxH);
  ctx.fillStyle = item.accentColor;
  ctx.fillRect(x, y, 6 * scale, boxH);
  ctx.fillStyle = '#fff';
  ctx.font = `bold ${Math.round(28 * scale)}px ${font}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(item.line1, x + 20 * scale, y + boxH / 2);
  if (item.line2) {
    ctx.fillStyle = item.accentColor;
    ctx.fillRect(x, y + boxH, 300 * scale, 30 * scale);
    ctx.fillStyle = '#fff';
    ctx.font = `${Math.round(16 * scale)}px ${font}`;
    ctx.fillText(item.line2, x + 20 * scale, y + boxH + 15 * scale);
  }
}

function drawBreakingBanner(
  ctx: CanvasRenderingContext2D,
  item: Extract<GraphicItem, { kind: 'breaking-banner' }>,
  w: number,
  h: number,
  scale: number,
  now: number,
): void {
  const boxW = Math.min(w * 0.9, 900 * scale);
  const boxH = 64 * scale;
  const { x, y } = anchorPosition(item.anchor, item.offsetX, item.offsetY, boxW, boxH, w, h);
  const font = fontFamilyCss(item.fontFamily);
  const flashOn = !item.flashing || Math.floor(now / 500) % 2 === 0;
  ctx.fillStyle = item.primaryColor;
  ctx.fillRect(x, y, boxW, boxH);
  ctx.fillStyle = flashOn ? item.accentColor : item.primaryColor;
  ctx.fillRect(x, y, boxW, 6 * scale);
  ctx.fillStyle = '#fff';
  ctx.font = `bold ${Math.round(30 * scale)}px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(item.headline, x + boxW / 2, y + boxH / 2 + (item.subhead ? -8 * scale : 0));
  if (item.subhead) {
    ctx.font = `${Math.round(15 * scale)}px ${font}`;
    ctx.fillStyle = '#fecaca';
    ctx.fillText(item.subhead, x + boxW / 2, y + boxH - 14 * scale);
  }
}

function drawTicker(
  ctx: CanvasRenderingContext2D,
  item: Extract<GraphicItem, { kind: 'ticker' }>,
  runtime: GraphicsRuntime,
  w: number,
  h: number,
  scale: number,
): void {
  const text = item.items.join(item.separator);
  if (!text) return;
  const tickerH = 50 * scale;
  const tickerY = h - tickerH - item.offsetY * scale;
  const labelW = 120 * scale;
  const font = fontFamilyCss(item.fontFamily);
  ctx.fillStyle = item.primaryColor;
  ctx.fillRect(0, tickerY, w, tickerH);
  ctx.fillStyle = item.accentColor;
  ctx.fillRect(0, tickerY, labelW, tickerH);
  ctx.fillStyle = '#fff';
  ctx.font = `bold ${Math.round(16 * scale)}px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(item.label, labelW / 2, tickerY + tickerH / 2);

  const textWidth = ctx.measureText(text).width;
  let tx = runtime.tickerX[item.id];
  if (tx === undefined) tx = w;
  tx -= item.speed * scale;
  if (tx < -textWidth) tx = w;
  runtime.tickerX[item.id] = tx;

  ctx.save();
  ctx.beginPath();
  ctx.rect(labelW, tickerY, w - labelW, tickerH);
  ctx.clip();
  ctx.fillStyle = '#fff';
  ctx.font = `${Math.round(20 * scale)}px ${font}`;
  ctx.textAlign = 'left';
  ctx.fillText(text, labelW + 20 * scale + tx, tickerY + tickerH / 2);
  ctx.restore();
}

function drawLogo(
  ctx: CanvasRenderingContext2D,
  item: Extract<GraphicItem, { kind: 'logo' }>,
  w: number,
  h: number,
  scale: number,
  now: number,
  resolveImage: ResolveImageFn,
): void {
  const el = resolveImage(item.imageUrl);
  if (!el || !isImageReady(el)) return;
  const logoW = item.width * scale;
  const logoH = (logoW * el.naturalHeight) / el.naturalWidth;
  const { x, y } = anchorPosition(item.anchor, item.offsetX, item.offsetY, logoW, logoH, w, h);
  ctx.save();
  if (item.animation === 'pulse') {
    const pulse = 1 + 0.06 * Math.sin(now / 450);
    ctx.translate(x + logoW / 2, y + logoH / 2);
    ctx.scale(pulse, pulse);
    ctx.translate(-logoW / 2, -logoH / 2);
    ctx.drawImage(el, 0, 0, logoW, logoH);
  } else {
    ctx.drawImage(el, x, y, logoW, logoH);
  }
  ctx.restore();
}

function drawCountdown(
  ctx: CanvasRenderingContext2D,
  item: Extract<GraphicItem, { kind: 'countdown' }>,
  w: number,
  h: number,
  scale: number,
  now: number,
): void {
  const text = formatCountdown(countdownRemaining(item, now));
  const boxW = 260 * scale;
  const boxH = 70 * scale;
  const { x, y } = anchorPosition(item.anchor, item.offsetX, item.offsetY, boxW, boxH, w, h);
  const font = fontFamilyCss(item.fontFamily);
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.8)';
  ctx.beginPath();
  ctx.roundRect(x, y, boxW, boxH, 12 * scale);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = `bold ${Math.round(32 * scale)}px monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + boxW / 2, y + boxH / 2 + (item.label ? 6 * scale : 0));
  if (item.label) {
    ctx.font = `${Math.round(13 * scale)}px ${font}`;
    ctx.fillStyle = '#a5b4fc';
    ctx.fillText(item.label, x + boxW / 2, y + 18 * scale);
  }
  ctx.restore();
}

function drawScoreboard(
  ctx: CanvasRenderingContext2D,
  item: Extract<GraphicItem, { kind: 'scoreboard' }>,
  w: number,
  h: number,
  scale: number,
): void {
  const sbW = 380 * scale;
  const sbH = 56 * scale;
  const { x, y } = anchorPosition(item.anchor, item.offsetX, item.offsetY, sbW, sbH, w, h);
  const font = fontFamilyCss(item.fontFamily);
  ctx.save();
  ctx.fillStyle = item.team1.color;
  ctx.fillRect(x, y, sbW / 2, sbH);
  ctx.fillStyle = item.team2.color;
  ctx.fillRect(x + sbW / 2, y, sbW / 2, sbH);
  ctx.fillStyle = '#fff';
  ctx.font = `bold ${Math.round(14 * scale)}px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(item.team1.name, x + sbW / 4, y + 6 * scale);
  ctx.fillText(item.team2.name, x + (sbW * 3) / 4, y + 6 * scale);
  ctx.font = `bold ${Math.round(22 * scale)}px ${font}`;
  ctx.textBaseline = 'bottom';
  ctx.fillText(String(item.team1.score), x + sbW / 4, y + sbH - 4 * scale);
  ctx.fillText(String(item.team2.score), x + (sbW * 3) / 4, y + sbH - 4 * scale);
  ctx.fillStyle = '#000';
  ctx.fillRect(x + sbW / 2 - 30 * scale, y, 60 * scale, sbH);
  ctx.fillStyle = '#fbbf24';
  ctx.font = `bold ${Math.round(11 * scale)}px ${font}`;
  ctx.textBaseline = 'top';
  ctx.fillText(item.period, x + sbW / 2, y + 8 * scale);
  ctx.font = `${Math.round(12 * scale)}px monospace`;
  ctx.textBaseline = 'bottom';
  ctx.fillText(item.clock, x + sbW / 2, y + sbH - 6 * scale);
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 2;
  ctx.strokeRect(x, y, sbW, sbH);
  ctx.restore();
}

function drawComment(
  ctx: CanvasRenderingContext2D,
  item: Extract<GraphicItem, { kind: 'comment' }>,
  w: number,
  h: number,
  scale: number,
  now: number,
): void {
  if (!isCommentActive(item, now) || !item.text) return;
  const boxW = 360 * scale;
  const boxH = 84 * scale;
  const { x, y } = anchorPosition(item.anchor, item.offsetX, item.offsetY, boxW, boxH, w, h);
  const font = fontFamilyCss(item.fontFamily);
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.85)';
  ctx.beginPath();
  ctx.roundRect(x, y, boxW, boxH, 10 * scale);
  ctx.fill();
  ctx.strokeStyle = item.accentColor;
  ctx.lineWidth = 2;
  ctx.stroke();
  // Avatar dot with initial.
  ctx.fillStyle = item.avatarColor;
  ctx.beginPath();
  ctx.arc(x + 24 * scale, y + 24 * scale, 14 * scale, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = `bold ${Math.round(14 * scale)}px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText((item.author || '?').charAt(0).toUpperCase(), x + 24 * scale, y + 24 * scale);
  // Author + platform.
  ctx.textAlign = 'left';
  ctx.font = `bold ${Math.round(13 * scale)}px ${font}`;
  ctx.fillStyle = '#fff';
  ctx.fillText(item.author || 'Viewer', x + 46 * scale, y + 16 * scale);
  ctx.fillStyle = item.accentColor;
  ctx.font = `${Math.round(11 * scale)}px ${font}`;
  ctx.fillText(item.platform, x + 46 * scale, y + 32 * scale);
  // Body (single line, clipped).
  ctx.fillStyle = '#e5e7eb';
  ctx.font = `${Math.round(13 * scale)}px ${font}`;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x + 12 * scale, y + 44 * scale, boxW - 24 * scale, 30 * scale);
  ctx.clip();
  ctx.fillText(item.text, x + 12 * scale, y + 58 * scale);
  ctx.restore();
  ctx.restore();
}

function drawImageItem(
  ctx: CanvasRenderingContext2D,
  item: Extract<GraphicItem, { kind: 'image' }>,
  w: number,
  h: number,
  scale: number,
  resolveImage: ResolveImageFn,
): void {
  const el = resolveImage(item.imageUrl);
  if (!isImageReady(el)) return;
  const img = el as HTMLImageElement;
  const imgW = img.naturalWidth * item.scale * scale;
  const imgH = img.naturalHeight * item.scale * scale;
  const { x, y } = anchorPosition(item.anchor, item.offsetX, item.offsetY, imgW, imgH, w, h);
  ctx.drawImage(img, x, y, imgW, imgH);
}

function drawStinger(
  ctx: CanvasRenderingContext2D,
  item: Extract<GraphicItem, { kind: 'stinger' }>,
  w: number,
  h: number,
  scale: number,
  now: number,
): void {
  const p = stingerProgress(item, now);
  if (p === null) return;
  // A diagonal colour sweep crosses the frame; the text rides the leading
  // edge while the sweep covers the middle third.
  const sweepX = item.direction === 'left' ? p * (w + 400 * scale) - 200 * scale : w - p * (w + 400 * scale) + 200 * scale;
  const bandW = 220 * scale;
  const font = fontFamilyCss(item.fontFamily);
  ctx.save();
  ctx.fillStyle = item.primaryColor;
  ctx.beginPath();
  ctx.moveTo(sweepX - bandW, 0);
  ctx.lineTo(sweepX, 0);
  ctx.lineTo(sweepX - bandW * 0.4, h);
  ctx.lineTo(sweepX - bandW * 1.4, h);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = item.accentColor;
  ctx.fillRect(sweepX - 8 * scale, 0, 8 * scale, h);
  if (item.text && p > 0.25 && p < 0.75) {
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${Math.round(48 * scale)}px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(item.text, w / 2, h / 2);
  }
  ctx.restore();
}

function drawChromaKey(
  ctx: CanvasRenderingContext2D,
  item: Extract<GraphicItem, { kind: 'chroma-key' }>,
  w: number,
  h: number,
  scale: number,
  resolveImage: ResolveImageFn,
  resolveVideo: ResolveVideoFn,
): void {
  const el =
    item.sourceKind === 'video' ? resolveVideo(item.sourceUrl) : resolveImage(item.sourceUrl);
  const ready =
    item.sourceKind === 'video'
      ? isVideoReady(el as HTMLVideoElement | null)
      : isImageReady(el as HTMLImageElement | null);
  if (!el || !ready) return;
  const srcW = item.sourceKind === 'video' ? (el as HTMLVideoElement).videoWidth : (el as HTMLImageElement).naturalWidth;
  const srcH = item.sourceKind === 'video' ? (el as HTMLVideoElement).videoHeight : (el as HTMLImageElement).naturalHeight;
  const drawW = item.width * scale;
  const drawH = (drawW * srcH) / Math.max(1, srcW);
  const { x, y } = anchorPosition(item.anchor, item.offsetX, item.offsetY, drawW, drawH, w, h);
  drawChromaKeyed(ctx, el as HTMLVideoElement | HTMLImageElement, item, x, y, drawW, drawH);
}

// ── Entry point ────────────────────────────────────────────────────────────

/**
 * Draw every visible engine graphic, in z-order, onto the program-output
 * canvas. `now` defaults to `Date.now()`; pass an explicit value in tests
 * to freeze time-varying items.
 */
export function drawEngineGraphics(
  ctx: CanvasRenderingContext2D,
  state: GraphicsEngineState | null | undefined,
  runtime: GraphicsRuntime,
  w: number,
  h: number,
  resolveImage: ResolveImageFn,
  resolveVideo: ResolveVideoFn,
  now: number = Date.now(),
): void {
  if (!state) return;
  const scale = w / REFERENCE_WIDTH;
  const items = [...state.items].filter((item) => item.visible).sort((a, b) => a.zIndex - b.zIndex);
  for (const item of items) {
    // Comments self-expire; skip them outside their window.
    if (item.kind === 'comment' && !isCommentActive(item, now)) continue;
    // Stingers only draw while a trigger is in flight.
    if (item.kind === 'stinger' && stingerProgress(item, now) === null) continue;

    const progress = animationProgress(item, now);
    ctx.save();
    ctx.globalAlpha = item.opacity * progress;
    if (item.animation === 'slide-in' && progress < 1) {
      ctx.translate(-(1 - progress) * 120 * scale, 0);
    }
    try {
      switch (item.kind) {
        case 'lower-third':
          drawLowerThird(ctx, item, w, h, scale);
          break;
        case 'breaking-banner':
          drawBreakingBanner(ctx, item, w, h, scale, now);
          break;
        case 'ticker':
          drawTicker(ctx, item, runtime, w, h, scale);
          break;
        case 'logo':
          drawLogo(ctx, item, w, h, scale, now, resolveImage);
          break;
        case 'countdown':
          drawCountdown(ctx, item, w, h, scale, now);
          break;
        case 'scoreboard':
          drawScoreboard(ctx, item, w, h, scale);
          break;
        case 'comment':
          drawComment(ctx, item, w, h, scale, now);
          break;
        case 'image':
          drawImageItem(ctx, item, w, h, scale, resolveImage);
          break;
        case 'stinger':
          drawStinger(ctx, item, w, h, scale, now);
          break;
        case 'chroma-key':
          drawChromaKey(ctx, item, w, h, scale, resolveImage, resolveVideo);
          break;
        default:
          break;
      }
    } finally {
      ctx.restore();
    }
  }
}

/** Fresh per-item runtime for a new renderer / output size. */
export function createGraphicsRuntime(): GraphicsRuntime {
  return { tickerX: {}, lastFrameAt: {} };
}
