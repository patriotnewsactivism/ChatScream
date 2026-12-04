import { describe, it, expect, beforeEach } from 'vitest';
import { StaticAssetCache } from '../assetCache';
import type { Scene } from '../../../types';

const scene = (urls: Array<{ type: 'image' | 'video'; url: string }>): Scene => ({
  id: 'scene-1',
  name: 'Test',
  sources: urls.map((u, i) => ({
    id: `src-${i}`,
    type: u.type,
    url: u.url,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    zIndex: i,
    opacity: 1,
    isVisible: true,
  })),
});

describe('StaticAssetCache', () => {
  let cache: StaticAssetCache;

  beforeEach(() => {
    cache = new StaticAssetCache();
  });

  it('returns the same image element for the same URL (decoded once)', () => {
    const a = cache.getImage('https://example.com/logo.png');
    const b = cache.getImage('https://example.com/logo.png');
    expect(a).toBe(b);
    expect(a?.src).toBe('https://example.com/logo.png');
    expect(cache.stats().images).toBe(1);
  });

  it('returns the same video element for the same URL (never re-created)', () => {
    const a = cache.getVideo('https://example.com/clip.mp4');
    const b = cache.getVideo('https://example.com/clip.mp4');
    expect(a).toBe(b);
    expect(a?.loop).toBe(true);
    expect(cache.stats().videos).toBe(1);
  });

  it('returns null for empty URLs', () => {
    expect(cache.getImage(null)).toBeNull();
    expect(cache.getImage(undefined)).toBeNull();
    expect(cache.getVideo('')).toBeNull();
  });

  it('preloadScene warms images and videos without duplicating them', () => {
    const s = scene([
      { type: 'image', url: 'https://example.com/a.png' },
      { type: 'video', url: 'https://example.com/b.mp4' },
      { type: 'image', url: 'https://example.com/a.png' },
    ]);
    cache.preloadScene(s);
    expect(cache.stats()).toEqual({ images: 1, videos: 1 });
    // A second preload (e.g. switching back to the scene) reuses the cache.
    const imgBefore = cache.getImage('https://example.com/a.png');
    cache.preloadScene(s);
    expect(cache.getImage('https://example.com/a.png')).toBe(imgBefore);
    expect(cache.stats()).toEqual({ images: 1, videos: 1 });
  });

  it('preloadScene tolerates a null scene', () => {
    expect(() => cache.preloadScene(null)).not.toThrow();
    expect(() => cache.preloadScene(undefined)).not.toThrow();
  });

  it('evict removes an entry and clear empties the cache', () => {
    cache.getImage('https://example.com/a.png');
    cache.getVideo('https://example.com/b.mp4');
    expect(cache.has('https://example.com/a.png')).toBe(true);
    cache.evict('https://example.com/a.png');
    expect(cache.has('https://example.com/a.png')).toBe(false);
    cache.clear();
    expect(cache.stats()).toEqual({ images: 0, videos: 0 });
  });

  it('prunes oldest entries past the cap', () => {
    const small = new StaticAssetCache(2);
    small.getImage('https://example.com/1.png');
    small.getImage('https://example.com/2.png');
    small.getImage('https://example.com/3.png');
    expect(small.stats().images).toBe(2);
    expect(small.has('https://example.com/1.png')).toBe(false);
    expect(small.has('https://example.com/3.png')).toBe(true);
  });
});
