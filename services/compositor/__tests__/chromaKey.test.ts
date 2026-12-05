import { describe, it, expect } from 'vitest';
import {
  applyChromaKeyToImageData,
  CHROMA_KEY_FRAG,
  chromaKeyAlpha,
  DEFAULT_CHROMA_KEY,
  hexToRgb,
  isChromaKeyEnabled,
  keyPixel,
  normalizeChromaKey,
  suppressSpill,
} from '../chromaKey';

describe('chromaKey', () => {
  it('parses hex colors', () => {
    expect(hexToRgb('#00ff00')).toEqual({ r: 0, g: 255, b: 0 });
    expect(hexToRgb('#0f0')).toEqual({ r: 0, g: 255, b: 0 });
    expect(hexToRgb('not-a-color')).toBeNull();
    expect(hexToRgb('#gggggg')).toBeNull();
  });

  it('keys the key color out and keeps distant colors', () => {
    const key = { r: 0, g: 255, b: 0 };
    expect(chromaKeyAlpha(0, 255, 0, key, 0.4, 0.08)).toBe(0);
    expect(chromaKeyAlpha(255, 0, 0, key, 0.4, 0.08)).toBe(1);
    // A dark-green pixel (distance in the soft band) is partially keyed.
    const partial = chromaKeyAlpha(0, 150, 0, key, 0.4, 0.08);
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(1);
  });

  it('keys one pixel with spill suppression', () => {
    const [r, g, b, a] = keyPixel(0, 255, 0, DEFAULT_CHROMA_KEY);
    expect(a).toBe(0);
    const [r2, g2, b2, a2] = keyPixel(255, 0, 0, DEFAULT_CHROMA_KEY);
    expect(a2).toBe(255);
    expect([r2, g2, b2]).toEqual([255, 0, 0]);
    // A green-fringed pixel loses green toward its other channels.
    const corrected = suppressSpill(150, 200, 150, { r: 0, g: 255, b: 0 }, 1, 1);
    expect(corrected.g).toBeLessThan(200);
    expect(corrected.g).toBe(150);
    expect(corrected.r).toBe(150);
    void r;
    void g;
    void b;
  });

  it('keys image data in place (Canvas 2D fallback)', () => {
    const data = new Uint8ClampedArray([
      0, 255, 0, 255, // pure green → transparent
      255, 0, 0, 255, // red → opaque
    ]);
    applyChromaKeyToImageData(data, { ...DEFAULT_CHROMA_KEY, enabled: true });
    expect(data[3]).toBe(0);
    expect(data[7]).toBe(255);
  });

  it('does nothing when disabled', () => {
    const data = new Uint8ClampedArray([0, 255, 0, 255]);
    applyChromaKeyToImageData(data, DEFAULT_CHROMA_KEY);
    expect(data[3]).toBe(255);
  });

  it('normalizes settings into range', () => {
    expect(normalizeChromaKey({ similarity: 2, smoothness: -1, spill: 0.5 })).toEqual({
      ...DEFAULT_CHROMA_KEY,
      similarity: 1,
      smoothness: 0,
      spill: 0.5,
    });
    expect(isChromaKeyEnabled(null)).toBe(false);
    expect(isChromaKeyEnabled({ ...DEFAULT_CHROMA_KEY, enabled: true })).toBe(true);
  });

  it('ships a GLSL fragment shader with the key uniforms', () => {
    expect(CHROMA_KEY_FRAG).toContain('u_keyColor');
    expect(CHROMA_KEY_FRAG).toContain('u_similarity');
    expect(CHROMA_KEY_FRAG).toContain('u_smoothness');
    expect(CHROMA_KEY_FRAG).toContain('u_spill');
    expect(CHROMA_KEY_FRAG).toContain('smoothstep');
  });
});
