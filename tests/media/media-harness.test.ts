import { describe, expect, it } from 'vitest';
import {
  compositeFrames,
  countChangedPixels,
  encodeWavPcm16,
  estimateFrequency,
  frameMeanColor,
  framePixel,
  framesDiffer,
  generateFrame,
  generateNoise,
  generateSilence,
  generateSineTone,
  isClipping,
  isSilent,
  peak,
  rms,
  silenceRatio,
} from './fixtures';

describe('synthetic audio fixtures', () => {
  it('generates a 440 Hz tone at the requested sample rate and length', () => {
    const tone = generateSineTone({ frequency: 440, sampleRate: 48000, durationSeconds: 1 });
    expect(tone.length).toBe(48000);
    // Sine at amplitude 0.5: RMS = 0.5 / sqrt(2).
    expect(rms(tone)).toBeCloseTo(0.5 / Math.SQRT2, 3);
    expect(peak(tone)).toBeCloseTo(0.5, 3);
  });

  it('recovers the tone frequency from zero crossings', () => {
    for (const frequency of [110, 440, 1000, 4400]) {
      const tone = generateSineTone({ frequency, sampleRate: 48000, durationSeconds: 1 });
      // Zero-crossing estimate is within a couple of Hz (endpoint partial cycle).
      expect(estimateFrequency(tone, 48000)).toBeCloseTo(frequency, -1);
    }
  });

  it('generates true silence', () => {
    const silence = generateSilence({ sampleRate: 48000, durationSeconds: 0.5 });
    expect(silence.length).toBe(24000);
    expect(rms(silence)).toBe(0);
    expect(peak(silence)).toBe(0);
    expect(isSilent(silence)).toBe(true);
    expect(silenceRatio(silence)).toBe(1);
  });

  it('generates deterministic noise with energy but no DC offset drift', () => {
    const a = generateNoise({ sampleRate: 8000, durationSeconds: 1, amplitude: 0.5 });
    const b = generateNoise({ sampleRate: 8000, durationSeconds: 1, amplitude: 0.5 });
    expect(a).toEqual(b);
    expect(rms(a)).toBeGreaterThan(0.1);
    expect(peak(a)).toBeLessThanOrEqual(0.5);
    // Mean of symmetric noise stays near zero.
    let sum = 0;
    for (const v of a) sum += v;
    expect(Math.abs(sum / a.length)).toBeLessThan(0.01);
  });

  it('detects clipping at full scale and not below it', () => {
    expect(isClipping(new Float32Array([0.9, -0.99]))).toBe(false);
    expect(isClipping(new Float32Array([0.9, -1.0]))).toBe(true);
    const loud = generateSineTone({ amplitude: 1 });
    expect(isClipping(loud)).toBe(true);
  });

  it('encodes a valid 16-bit mono WAV that round-trips its samples', () => {
    const tone = generateSineTone({ frequency: 440, sampleRate: 8000, durationSeconds: 0.25 });
    const wav = encodeWavPcm16(tone, { sampleRate: 8000 });
    expect(wav.length).toBe(44 + tone.length * 2);
    const text = new TextDecoder().decode(wav.subarray(0, 44));
    expect(text.slice(0, 4)).toBe('RIFF');
    expect(text.slice(8, 12)).toBe('WAVE');
    expect(text.slice(36, 40)).toBe('data');
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(view.getUint32(24, true)).toBe(8000); // sample rate
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint16(34, true)).toBe(16); // bits per sample
    // First sample of a zero-phase sine is ~0; a peak sample decodes near full scale.
    const peakIndex = Math.floor(8000 / 440 / 4);
    expect(Math.abs(view.getInt16(44 + peakIndex * 2, true))).toBeGreaterThan(15000);
  });
});

describe('synthetic video frames', () => {
  it('generates a solid frame with the requested color', () => {
    const frame = generateFrame({ width: 16, height: 8, pattern: 'solid', color: [10, 20, 30] });
    expect(frame.length).toBe(16 * 8 * 4);
    expect(framePixel(frame, 16, 0, 0)).toEqual([10, 20, 30, 255]);
    expect(framePixel(frame, 16, 15, 7)).toEqual([10, 20, 30, 255]);
    expect(frameMeanColor(frame)).toEqual([10, 20, 30]);
  });

  it('generates a gradient that rises left-to-right and top-to-bottom', () => {
    const frame = generateFrame({ width: 64, height: 32, pattern: 'gradient' });
    const left = framePixel(frame, 64, 0, 0);
    const right = framePixel(frame, 64, 63, 0);
    const bottom = framePixel(frame, 64, 0, 31);
    expect(right[0]).toBeGreaterThan(left[0]);
    expect(bottom[1]).toBeGreaterThan(left[1]);
  });

  it('generates a checkerboard with alternating blocks', () => {
    const frame = generateFrame({ width: 32, height: 32, pattern: 'checkerboard' });
    expect(framePixel(frame, 32, 0, 0)[0]).toBe(255);
    expect(framePixel(frame, 32, 16, 0)[0]).toBe(0);
    expect(framePixel(frame, 32, 0, 16)[0]).toBe(0);
    expect(framePixel(frame, 32, 16, 16)[0]).toBe(255);
  });

  it('generates color bars in the standard seven-bar order', () => {
    const frame = generateFrame({ width: 70, height: 8, pattern: 'color-bars' });
    expect(framePixel(frame, 70, 0, 0).slice(0, 3)).toEqual([255, 255, 255]); // white
    expect(framePixel(frame, 70, 69, 0).slice(0, 3)).toEqual([0, 0, 255]); // blue
  });

  it('detects identical vs changed frames', () => {
    const a = generateFrame({ width: 32, height: 16, pattern: 'solid', color: [255, 0, 0] });
    const b = generateFrame({ width: 32, height: 16, pattern: 'solid', color: [255, 0, 0] });
    const c = generateFrame({ width: 32, height: 16, pattern: 'solid', color: [0, 0, 255] });
    expect(framesDiffer(a, b)).toBe(false);
    expect(countChangedPixels(a, b)).toBe(0);
    expect(framesDiffer(a, c)).toBe(true);
    expect(countChangedPixels(a, c)).toBe(32 * 16);
  });

  it('alpha-blends an overlay over a base frame like the 2D compositor path', () => {
    const base = generateFrame({ width: 4, height: 4, pattern: 'solid', color: [0, 0, 0] });
    const overlay = generateFrame({ width: 4, height: 4, pattern: 'solid', color: [200, 100, 0] });
    const half = compositeFrames(base, overlay, 0.5);
    expect(framePixel(half, 4, 0, 0)).toEqual([100, 50, 0, 255]);
    expect(framePixel(compositeFrames(base, overlay, 0), 4, 0, 0)).toEqual([0, 0, 0, 255]);
    expect(framePixel(compositeFrames(base, overlay, 1), 4, 0, 0)).toEqual([200, 100, 0, 255]);
    // A black overlay at any opacity leaves a black base untouched (no-op path).
    expect(countChangedPixels(base, compositeFrames(base, base, 0.7))).toBe(0);
  });

  it('rejects compositing frames of different sizes', () => {
    const a = generateFrame({ width: 4, height: 4 });
    const b = generateFrame({ width: 8, height: 4 });
    expect(() => compositeFrames(a, b, 0.5)).toThrow('same size');
    expect(() => countChangedPixels(a, b)).toThrow('same size');
  });
});
