/**
 * Static-asset cache for the compositor (ChatScream Assembly Bible Phase 1,
 * item 2).
 *
 * Graphics, logos and static images must be decoded/uploaded once and
 * reused every frame — never re-decoded or re-created per frame, and never
 * re-created when the scene switches. Media decoding is therefore separate
 * from scene switching: `preloadScene` warms the cache for the incoming
 * scene in the background, and a switch only changes which already-decoded
 * elements the renderer draws.
 *
 * - Images: one `HTMLImageElement` per URL, created on first use.
 * - Videos: one `HTMLVideoElement` per URL, created once, looping, muted
 *   (scene video audio is routed by the audio pipeline, not the element),
 *   and left playing so a scene switch never restarts decoding.
 * - Text is drawn with canvas fillText per frame (no decode cost) and is
 *   not cached here; the renderer may cache measured text widths instead.
 */

import type { Scene } from '../../types';

export interface AssetCacheStats {
  images: number;
  videos: number;
}

const DEFAULT_MAX_ENTRIES = 128;

export class StaticAssetCache {
  private images = new Map<string, HTMLImageElement>();
  private videos = new Map<string, HTMLVideoElement>();
  private maxEntries: number;

  constructor(maxEntries = DEFAULT_MAX_ENTRIES) {
    this.maxEntries = maxEntries;
  }

  /** Return the cached image for a URL, creating and loading it on first use. */
  getImage(url: string | null | undefined): HTMLImageElement | null {
    if (!url) return null;
    let img = this.images.get(url);
    if (!img) {
      img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = url;
      this.images.set(url, img);
      this.prune();
    }
    return img;
  }

  /** True when the image for a URL is cached and fully decoded. */
  isImageReady(url: string | null | undefined): boolean {
    if (!url) return false;
    const img = this.images.get(url);
    return !!img && img.complete && img.naturalWidth > 0;
  }

  /**
   * Return the cached video element for a URL, creating it on first use.
   * The element is created once and kept playing; callers must not replace
   * `src` or recreate it on scene switches.
   */
  getVideo(url: string | null | undefined): HTMLVideoElement | null {
    if (!url) return null;
    let vid = this.videos.get(url);
    if (!vid) {
      vid = document.createElement('video');
      vid.autoplay = true;
      vid.muted = true;
      vid.loop = true;
      vid.playsInline = true;
      vid.crossOrigin = 'anonymous';
      vid.src = url;
      this.videos.set(url, vid);
      this.prune();
      // Start decoding immediately; play failures (e.g. no user gesture
      // yet) are non-fatal — the element retries on the next switch/draw.
      // jsdom returns undefined from play(); guard the promise chain.
      try {
        const playing = vid.play() as unknown;
        if (playing && typeof (playing as Promise<void>).catch === 'function') {
          (playing as Promise<void>).catch(() => undefined);
        }
      } catch {
        // Ignore: playback will start when the element is drawn.
      }
    }
    return vid;
  }

  /** True when the video for a URL is cached and has frames available. */
  isVideoReady(url: string | null | undefined): boolean {
    if (!url) return false;
    const vid = this.videos.get(url);
    return !!vid && vid.readyState >= 2 && vid.videoWidth > 0;
  }

  /**
   * Warm the cache for every image/video source in a scene. Safe to call on
   * every scene change: already-cached URLs are untouched, so decoding is
   * never restarted by a switch.
   */
  preloadScene(scene: Scene | null | undefined): void {
    if (!scene) return;
    for (const source of scene.sources) {
      if (!source.url) continue;
      if (source.type === 'image') this.getImage(source.url);
      else if (source.type === 'video') this.getVideo(source.url);
    }
  }

  /** Warm the cache for a set of standalone image URLs (logos, overlays). */
  preloadImages(urls: Array<string | null | undefined>): void {
    for (const url of urls) this.getImage(url);
  }

  has(url: string): boolean {
    return this.images.has(url) || this.videos.has(url);
  }

  evict(url: string): void {
    const vid = this.videos.get(url);
    if (vid) {
      vid.pause();
      vid.removeAttribute('src');
      vid.load();
      this.videos.delete(url);
    }
    this.images.delete(url);
  }

  clear(): void {
    for (const url of [...this.videos.keys()]) this.evict(url);
    this.images.clear();
  }

  stats(): AssetCacheStats {
    return { images: this.images.size, videos: this.videos.size };
  }

  /** Drop oldest entries when the cache grows past its cap. */
  private prune(): void {
    while (this.images.size + this.videos.size > this.maxEntries) {
      const oldestImage = this.images.keys().next();
      if (!oldestImage.done) {
        this.images.delete(oldestImage.value);
        continue;
      }
      const oldestVideo = this.videos.keys().next();
      if (!oldestVideo.done) {
        this.evict(oldestVideo.value);
        continue;
      }
      break;
    }
  }
}
