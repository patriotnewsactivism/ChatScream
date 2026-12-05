/**
 * Synthetic media fixtures for ChatScream automated media tests
 * (Assembly Bible item 26).
 *
 * Everything here is generated in memory at test time. No binary media is
 * committed to the repo: tones are synthesised PCM, frames are raw RGBA
 * buffers, and WAV bytes are encoded from the synthesised samples. The
 * companion script `scripts/generate-media-fixtures.mjs` uses a locally
 * installed ffmpeg (when present) to produce the same shapes as real
 * container files, also only into a scratch directory, never into git.
 */

export interface ToneOptions {
  /** Hz. Default 440 (A4). */
  frequency?: number;
  /** Samples per second. Default 48000. */
  sampleRate?: number;
  /** Seconds. Default 1. */
  durationSeconds?: number;
  /** Peak amplitude in [0, 1]. Default 0.5. */
  amplitude?: number;
  /** Starting phase in radians. Default 0. */
  phase?: number;
}

/** Generate a pure sine tone as Float32 PCM samples. */
export function generateSineTone(options: ToneOptions = {}): Float32Array {
  const frequency = options.frequency ?? 440;
  const sampleRate = options.sampleRate ?? 48000;
  const durationSeconds = options.durationSeconds ?? 1;
  const amplitude = options.amplitude ?? 0.5;
  const phase = options.phase ?? 0;
  const count = Math.max(0, Math.floor(sampleRate * durationSeconds));
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = amplitude * Math.sin(phase + (2 * Math.PI * frequency * i) / sampleRate);
  }
  return out;
}

/** Generate silence (all-zero PCM) of the requested length. */
export function generateSilence(options: Omit<ToneOptions, 'frequency' | 'amplitude' | 'phase'> = {}): Float32Array {
  const sampleRate = options.sampleRate ?? 48000;
  const durationSeconds = options.durationSeconds ?? 1;
  return new Float32Array(Math.max(0, Math.floor(sampleRate * durationSeconds)));
}

/**
 * Deterministic pseudo-random noise (mulberry32, fixed seed) so tests are
 * reproducible run to run. Not white noise in the strict sense, but
 * uncorrelated enough for level / clipping assertions.
 */
export function generateNoise(options: ToneOptions = {}): Float32Array {
  const sampleRate = options.sampleRate ?? 48000;
  const durationSeconds = options.durationSeconds ?? 1;
  const amplitude = options.amplitude ?? 0.5;
  const count = Math.max(0, Math.floor(sampleRate * durationSeconds));
  const out = new Float32Array(count);
  let seed = 0x9e3779b9;
  for (let i = 0; i < count; i++) {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    out[i] = amplitude * (((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5) * 2;
  }
  return out;
}

/** Root-mean-square level of PCM samples, in [0, 1] for normalised input. */
export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** Peak absolute sample value. */
export function peak(samples: Float32Array): number {
  let max = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (v > max) max = v;
  }
  return max;
}

/** Fraction of samples whose absolute value is at or below `threshold`. */
export function silenceRatio(samples: Float32Array, threshold = 0.001): number {
  if (samples.length === 0) return 1;
  let silent = 0;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) <= threshold) silent++;
  }
  return silent / samples.length;
}

/**
 * Estimate the dominant frequency of a (near-)pure tone by counting
 * zero crossings. Accurate to a few Hz for clean tones; not a substitute
 * for an FFT on mixed content.
 */
export function estimateFrequency(samples: Float32Array, sampleRate: number): number {
  if (samples.length < 2 || sampleRate <= 0) return 0;
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) {
    if ((samples[i - 1] < 0 && samples[i] >= 0) || (samples[i - 1] >= 0 && samples[i] < 0)) {
      crossings++;
    }
  }
  const durationSeconds = samples.length / sampleRate;
  return crossings / 2 / durationSeconds;
}

/** True when no sample exceeds `threshold` in absolute value. */
export function isSilent(samples: Float32Array, threshold = 0.001): boolean {
  return peak(samples) <= threshold;
}

/** True when any sample is at (or within epsilon of) full scale. */
export function isClipping(samples: Float32Array, epsilon = 1e-6): boolean {
  return peak(samples) >= 1 - epsilon;
}

// ── Video frames (raw RGBA) ────────────────────────────────────────────────

export type FramePattern = 'solid' | 'gradient' | 'checkerboard' | 'color-bars';

export interface FrameOptions {
  width?: number;
  height?: number;
  pattern?: FramePattern;
  /** [r, g, b] for the `solid` pattern. Default red. */
  color?: [number, number, number];
}

/** Generate one RGBA frame (Uint8ClampedArray, row-major, 4 bytes/px). */
export function generateFrame(options: FrameOptions = {}): Uint8ClampedArray {
  const width = options.width ?? 320;
  const height = options.height ?? 180;
  const pattern = options.pattern ?? 'solid';
  const [r, g, b] = options.color ?? [255, 0, 0];
  const out = new Uint8ClampedArray(width * height * 4);
  const bars: Array<[number, number, number]> = [
    [255, 255, 255],
    [255, 255, 0],
    [0, 255, 255],
    [0, 255, 0],
    [255, 0, 255],
    [255, 0, 0],
    [0, 0, 255],
  ];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      let pr = r;
      let pg = g;
      let pb = b;
      if (pattern === 'gradient') {
        pr = Math.round((x / Math.max(1, width - 1)) * 255);
        pg = Math.round((y / Math.max(1, height - 1)) * 255);
        pb = 128;
      } else if (pattern === 'checkerboard') {
        const on = (Math.floor(x / 16) + Math.floor(y / 16)) % 2 === 0;
        pr = on ? 255 : 0;
        pg = on ? 255 : 0;
        pb = on ? 255 : 0;
      } else if (pattern === 'color-bars') {
        const bar = bars[Math.min(bars.length - 1, Math.floor((x / width) * bars.length))];
        [pr, pg, pb] = bar;
      }
      out[i] = pr;
      out[i + 1] = pg;
      out[i + 2] = pb;
      out[i + 3] = 255;
    }
  }
  return out;
}

/** [r, g, b, a] of the pixel at (x, y). */
export function framePixel(
  frame: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const i = (y * width + x) * 4;
  return [frame[i], frame[i + 1], frame[i + 2], frame[i + 3]];
}

/** Mean [r, g, b] across the whole frame. */
export function frameMeanColor(frame: Uint8ClampedArray): [number, number, number] {
  if (frame.length === 0) return [0, 0, 0];
  let sr = 0;
  let sg = 0;
  let sb = 0;
  const px = frame.length / 4;
  for (let i = 0; i < frame.length; i += 4) {
    sr += frame[i];
    sg += frame[i + 1];
    sb += frame[i + 2];
  }
  return [sr / px, sg / px, sb / px];
}

/** Number of pixels whose RGBA differs at all between two same-size frames. */
export function countChangedPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (a.length !== b.length) throw new Error('frames must be the same size to compare');
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      changed++;
    }
  }
  return changed;
}

export function framesDiffer(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  return countChangedPixels(a, b) > 0;
}

/**
 * Alpha-blend `overlay` over `base` (same dimensions) at the given opacity,
 * returning a new frame. This is the same per-pixel math the 2D compositor
 * path applies when it draws a layer with globalAlpha; testing it here
 * pins the blend behaviour without needing a canvas.
 */
export function compositeFrames(
  base: Uint8ClampedArray,
  overlay: Uint8ClampedArray,
  opacity: number,
): Uint8ClampedArray {
  if (base.length !== overlay.length) throw new Error('frames must be the same size to composite');
  const a = Math.min(1, Math.max(0, opacity));
  const out = new Uint8ClampedArray(base.length);
  for (let i = 0; i < base.length; i += 4) {
    out[i] = Math.round(overlay[i] * a + base[i] * (1 - a));
    out[i + 1] = Math.round(overlay[i + 1] * a + base[i + 1] * (1 - a));
    out[i + 2] = Math.round(overlay[i + 2] * a + base[i + 2] * (1 - a));
    out[i + 3] = 255;
  }
  return out;
}

// ── WAV encoding (16-bit PCM, mono) ─────────────────────────────────────────

export interface WavOptions {
  sampleRate?: number;
}

/** Encode Float32 PCM samples as a 16-bit mono WAV file (Uint8Array bytes). */
export function encodeWavPcm16(samples: Float32Array, options: WavOptions = {}): Uint8Array {
  const sampleRate = options.sampleRate ?? 48000;
  const dataBytes = samples.length * 2;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.min(1, Math.max(-1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }
  return out;
}
