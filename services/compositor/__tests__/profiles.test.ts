import { describe, it, expect } from 'vitest';
import {
  OUTPUT_PROFILES,
  getProfile,
  isFrameRateSupported,
  resolveFrameRate,
  resolveProfile,
} from '../profiles';

describe('output profiles', () => {
  it('defines all four docx profiles with 16:9 dimensions', () => {
    expect(OUTPUT_PROFILES['360p']).toMatchObject({ width: 640, height: 360 });
    expect(OUTPUT_PROFILES['480p']).toMatchObject({ width: 854, height: 480 });
    expect(OUTPUT_PROFILES['720p']).toMatchObject({ width: 1280, height: 720 });
    expect(OUTPUT_PROFILES['1080p']).toMatchObject({ width: 1920, height: 1080 });
  });

  it('exposes selectable frame rates per profile', () => {
    expect(OUTPUT_PROFILES['360p'].frameRates).toContain(30);
    expect(OUTPUT_PROFILES['720p'].frameRates).toContain(60);
    expect(OUTPUT_PROFILES['1080p'].frameRates).toContain(60);
    // 360p is a low-bandwidth profile: no 60fps.
    expect(OUTPUT_PROFILES['360p'].frameRates).not.toContain(60);
    expect(OUTPUT_PROFILES['480p'].frameRates).not.toContain(60);
  });

  it('falls back to 720p for unknown profile ids', () => {
    expect(getProfile('bogus').id).toBe('720p');
    expect(getProfile(undefined).id).toBe('720p');
    expect(getProfile(null).id).toBe('720p');
  });

  it('reports frame-rate support per profile', () => {
    expect(isFrameRateSupported('360p', 30)).toBe(true);
    expect(isFrameRateSupported('360p', 60)).toBe(false);
    expect(isFrameRateSupported('1080p', 60)).toBe(true);
    expect(isFrameRateSupported('1080p', 15)).toBe(false);
  });

  it('clamps a requested frame rate to the nearest supported rate', () => {
    expect(resolveFrameRate('360p', 60)).toBe(30);
    expect(resolveFrameRate('1080p', 15)).toBe(24);
    expect(resolveFrameRate('720p', 29)).toBe(30);
    expect(resolveFrameRate('720p', 25)).toBe(24);
    expect(resolveFrameRate('720p', undefined)).toBe(30);
    expect(resolveFrameRate('720p', 0)).toBe(30);
  });

  it('resolves a profile id + fps into a concrete render target', () => {
    expect(resolveProfile('480p', 24)).toMatchObject({
      id: '480p',
      width: 854,
      height: 480,
      frameRate: 24,
    });
    expect(resolveProfile('bogus', 60)).toMatchObject({ id: '720p', frameRate: 60 });
  });
});
