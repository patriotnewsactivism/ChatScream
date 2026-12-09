/**
 * CanvasCompositor — thin React shell over the standalone rendering engine
 * (services/compositor). All draw logic lives in the engine; this
 * component only:
 * - owns the canvas element and the live media elements (camera, screen,
 *   legacy video file),
 * - binds streams/URLs to those elements (decoding is independent of
 *   scene switching — elements are created once and never recreated),
 * - warms the static-asset cache for the incoming scene,
 * - hands the renderer a `FrameState` snapshot whenever props change,
 * - exposes the persistent program output stream via `getStream()`.
 *
 * The canvas element and its `captureStream` are never recreated by scene
 * switches, profile changes or transitions — the renderer owns the single
 * output stream for the broadcast.
 */
import React, { useRef, useEffect, forwardRef, useImperativeHandle } from 'react';
import { LayoutMode, BrandingSettings, Scene } from '../types';
import { ScreamAlert } from '../services/chatScreamer';
import type { GraphicsState } from './GraphicsOverlay';
import type { GraphicsEngineState } from '../services/graphics/types';
import { ProgramRenderer } from '../services/compositor/renderer';
import type { RendererStats } from '../services/compositor/renderer';
import { StaticAssetCache } from '../services/compositor/assetCache';
import type { FrameState } from '../services/compositor/frame';
import type { BackendPreference, PreviewQuality } from '../services/compositor/renderer';
import type { OutputProfileId } from '../services/compositor/profiles';
import type { ChromaKeySettings } from '../services/compositor/chromaKey';

export type CanvasResolution = OutputProfileId;

/** One connected guest camera, bound to a live element by the compositor. */
export interface GuestVideoInput {
  id: string;
  stream: MediaStream;
  displayName?: string;
}

/** One connected virtual anchor (Phase 6, item 23). Same shape as a
 * guest camera: the compositor binds the avatar's feed to a persistent
 * video element and a scene source of type `avatar` (deviceId
 * `avatar:<personaId>`) draws it. */
export interface AvatarVideoInput {
  id: string;
  stream: MediaStream;
  displayName?: string;
}

interface CanvasCompositorProps {
  layout: LayoutMode;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  /** Connected guest cameras (Phase 2, item 9) — each becomes a drawable
   * element so a scene source of type 'guest' can show it. */
  guestStreams?: GuestVideoInput[];
  /** Connected virtual anchors (Phase 6, item 23) — each becomes a
   * drawable element so a scene source of type 'avatar' can show it. */
  avatarStreams?: AvatarVideoInput[];
  activeMediaUrl: string | null; // Overlay Image (legacy/compat)
  activeVideoUrl: string | null; // Main Video File (legacy/compat)
  backgroundUrl: string | null; // Custom Template Background
  /** Accepted for API compat; the level is owned by the audio mixer graph,
   * not applied to any element here (see the NOTE below). */
  videoVolume: number; // 0 to 1
  branding: BrandingSettings;
  showWatermark?: boolean; // Show ChatScream watermark (required for free tier)
  activeScene?: Scene | null;
  activeScream?: ScreamAlert | null;
  nowPlaying?: string | null;
  graphics?: GraphicsState | null; // Scoreboard, timer, lower-third, image overlays
  /**
   * Editable graphics engine state (Phase 3, item 12). Its visible items
   * render into the program output through the compositor, on top of the
   * legacy graphics — the same composition the preview shows.
   */
  engineGraphics?: GraphicsEngineState | null;
  mirrorCamera?: boolean; // Horizontally flip the camera feed
  resolution?: CanvasResolution; // Output canvas resolution (default: 720p)
  /** Output frame rate; clamped to the profile's supported rates. */
  frameRate?: number;
  /** Rendering backend: 'auto' tries WebGL, falls back to Canvas 2D. */
  backend?: BackendPreference;
  /** Preview draw-rate policy; 'auto' halves it on sustained slow frames. */
  previewQuality?: PreviewQuality;
  /** Green-screen key for the live camera (Phase 3, item 14). */
  chromaKey?: ChromaKeySettings | null;
  /**
   * Render the independent 9:16 portrait composition (Phase 3, item 14:
   * dual-format broadcasting) instead of the landscape layout.
   */
  portrait?: boolean;
  /** Live caption text burned into the program feed (Phase 3, item 14). */
  caption?: string | null;
  /** Graphics settings for the live caption. */
  captionGraphics?: import('../services/captionGraphics').CaptionGraphicsSettings | null;
  /**
   * Take counter (guest stage). A change starts `takeTransition` even when
   * the scene id did not change (a re-staged layout of the same scene).
   */
  takeNonce?: number;
  /** Transition used for a take; falls back to the scene's own transition. */
  takeTransition?: import('../types').SceneTransition | null;
}

export interface CanvasRef {
  getStream: () => MediaStream;
  getVideoElement: () => HTMLVideoElement | null;
  /**
   * Live renderer stats (avg draw time, frames rendered/skipped, current
   * profile) — the encoder-performance signal for automatic quality
   * adjustment (Assembly Bible Phase 1, item 5). Null before the renderer
   * is created.
   */
  getRendererStats: () => RendererStats | null;
  /**
   * The cached video elements for the active scene's video sources. The
   * audio pipeline routes these through the mixer (their audio only
   * reaches the audience that way — the elements themselves stay muted
   * so they never also play to the speakers).
   */
  getSceneVideoElements: () => HTMLVideoElement[];
}

const CanvasCompositor = forwardRef<CanvasRef, CanvasCompositorProps>((props, ref) => {
  const {
    layout,
    cameraStream,
    screenStream,
    guestStreams = [],
    avatarStreams = [],
    activeMediaUrl,
    activeVideoUrl,
    backgroundUrl,
    branding,
    activeScene,
    activeScream,
    nowPlaying,
    graphics,
    engineGraphics,
    mirrorCamera = false,
    resolution = '720p',
    frameRate,
    backend = 'auto',
    previewQuality = 'auto',
    chromaKey = null,
    portrait = false,
    caption = null,
    captionGraphics = null,
    takeNonce = 0,
    takeTransition = null,
  } = props;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<ProgramRenderer | null>(null);
  const assetCacheRef = useRef<StaticAssetCache | null>(null);
  const camVideoRef = useRef<HTMLVideoElement>(document.createElement('video'));
  const screenVideoRef = useRef<HTMLVideoElement>(document.createElement('video'));
  const mediaVideoRef = useRef<HTMLVideoElement>(document.createElement('video'));
  /** One persistent <video> sink per connected guest camera, keyed by
   * guest id. Elements are created once per guest and never recreated by
   * scene switches — the same rule as the camera/screen elements above. */
  const guestVideoRefs = useRef(new Map<string, HTMLVideoElement>());
  /** One persistent <video> sink per connected virtual anchor, keyed by
   * persona id (Phase 6, item 23). Same lifetime rule as guests. */
  const avatarVideoRefs = useRef(new Map<string, HTMLVideoElement>());
  const lastSceneIdRef = useRef<string | null>(null);
  /** Last take counter seen; starts at the mount value so mounting never transitions. */
  const lastTakeNonceRef = useRef<number>(takeNonce);
  const propsRef = useRef(props);

  useEffect(() => {
    propsRef.current = props;
  }, [props]);

  if (!assetCacheRef.current) {
    assetCacheRef.current = new StaticAssetCache();
  }

  // Create the renderer once the canvas is mounted; it owns the output
  // stream and the draw loop for the life of this component.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new ProgramRenderer(canvas, {
      profile: resolution,
      frameRate,
      backend,
      previewQuality,
    });
    rendererRef.current = renderer;
    renderer.start();
    return () => {
      renderer.destroy();
      rendererRef.current = null;
    };
    // Intentionally mount-only: profile/backend changes go through
    // setProfile on the same instance so the stream is never recreated.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Profile / frame-rate / preview changes: resize + re-pace, same stream.
  useEffect(() => {
    rendererRef.current?.setProfile(resolution, frameRate);
  }, [resolution, frameRate]);

  useEffect(() => {
    rendererRef.current?.setPreviewQuality(previewQuality);
  }, [previewQuality]);

  // Initialize video elements (created once; streams/URLs are rebound, the
  // elements themselves are never recreated by scene switches).
  useEffect(() => {
    [camVideoRef, screenVideoRef].forEach((vRef) => {
      vRef.current.autoplay = true;
      vRef.current.muted = true;
      vRef.current.playsInline = true;
    });

    mediaVideoRef.current.autoplay = true;
    mediaVideoRef.current.playsInline = true;
    mediaVideoRef.current.loop = true;
    mediaVideoRef.current.crossOrigin = 'anonymous';
    // Muted by default: the audio pipeline takes this element over with
    // createMediaElementSource and owns its level from the graph. Until
    // the mixer attaches it, the element must not play to the speakers
    // (it would double the audio once attached, and reach nobody but the
    // host before that). The mixer unmutes it on attach and restores the
    // muted state on detach.
    mediaVideoRef.current.muted = true;
  }, []);

  // --- Media Source Management ---

  useEffect(() => {
    const video = camVideoRef.current;
    if (cameraStream && cameraStream.getTracks().length > 0) {
      if (video.srcObject !== cameraStream) {
        video.srcObject = cameraStream;
        video.play().catch((e) => console.debug('Cam play suppressed', e));
      }
    } else {
      video.srcObject = null;
    }
  }, [cameraStream]);

  useEffect(() => {
    const video = screenVideoRef.current;
    if (screenStream && screenStream.getTracks().length > 0) {
      if (video.srcObject !== screenStream) {
        video.srcObject = screenStream;
        video.play().catch((e) => console.debug('Screen play suppressed', e));
      }
    } else {
      video.srcObject = null;
    }
  }, [screenStream]);

  // Guest cameras: one persistent element per guest id, bound to that
  // guest's stream. Elements for guests who left are dropped (their
  // streams are already ended by the peer connection closing).
  useEffect(() => {
    const elements = guestVideoRefs.current;
    const liveIds = new Set(guestStreams.map((g) => g.id));
    for (const [id, el] of [...elements.entries()]) {
      if (!liveIds.has(id)) {
        el.srcObject = null;
        elements.delete(id);
      }
    }
    for (const guest of guestStreams) {
      let el = elements.get(guest.id);
      if (!el) {
        el = document.createElement('video');
        el.autoplay = true;
        el.muted = true;
        el.playsInline = true;
        elements.set(guest.id, el);
      }
      if (el.srcObject !== guest.stream) {
        el.srcObject = guest.stream;
        el.play().catch((e) => console.debug('Guest play suppressed', e));
      }
    }
  }, [guestStreams]);

  // Virtual anchors: same binding as guest cameras, keyed by persona id.
  // An avatar whose provider is unconfigured has no stream and simply
  // never appears here — its scene source draws nothing that frame.
  useEffect(() => {
    const elements = avatarVideoRefs.current;
    const liveIds = new Set(avatarStreams.map((a) => a.id));
    for (const [id, el] of [...elements.entries()]) {
      if (!liveIds.has(id)) {
        el.srcObject = null;
        elements.delete(id);
      }
    }
    for (const avatar of avatarStreams) {
      let el = elements.get(avatar.id);
      if (!el) {
        el = document.createElement('video');
        el.autoplay = true;
        el.muted = true;
        el.playsInline = true;
        elements.set(avatar.id, el);
      }
      if (el.srcObject !== avatar.stream) {
        el.srcObject = avatar.stream;
        el.play().catch((e) => console.debug('Avatar play suppressed', e));
      }
    }
  }, [avatarStreams]);

  useEffect(() => {
    const vid = mediaVideoRef.current;
    if (activeVideoUrl) {
      if (vid.src !== activeVideoUrl) {
        vid.src = activeVideoUrl;
        vid.play().catch((e) => console.error('Media play error', e));
      }
    } else {
      vid.pause();
      vid.src = '';
    }
  }, [activeVideoUrl]);

  // NOTE: videoVolume is intentionally not applied to the media element
  // here. The audio mixer graph owns the element's level once it attaches
  // the element (see hooks/useAudioPipeline.ts); setting volume/muted on
  // the element would fight the graph. Before attach the element stays
  // muted (set in the init effect above) so it never plays to the
  // speakers directly.

  // Warm the asset cache for the incoming scene (decoding starts in the
  // background; the switch itself only changes what gets drawn).
  useEffect(() => {
    if (!activeScene) return;
    assetCacheRef.current?.preloadScene(activeScene);
  }, [activeScene]);

  // Warm branding / background / overlay images through the same cache.
  useEffect(() => {
    assetCacheRef.current?.preloadImages([branding.logoUrl, backgroundUrl, activeMediaUrl]);
  }, [branding.logoUrl, backgroundUrl, activeMediaUrl]);

  // Push a fresh frame snapshot to the renderer on every props change, and
  // start the stored per-scene transition when the active scene changes.
  useEffect(() => {
    const renderer = rendererRef.current;
    const cache = assetCacheRef.current;
    if (!renderer || !cache) return;

    const sceneId = activeScene?.id ?? null;
    if (lastTakeNonceRef.current !== takeNonce) {
      renderer.beginSceneTransition(takeTransition ?? activeScene?.transition);
    } else if (lastSceneIdRef.current !== null && lastSceneIdRef.current !== sceneId) {
      renderer.beginSceneTransition(activeScene?.transition);
    }
    lastTakeNonceRef.current = takeNonce;
    lastSceneIdRef.current = sceneId;

    const frameState: FrameState = {
      layout,
      scene: activeScene,
      branding,
      activeScream,
      nowPlaying,
      graphics,
      engineGraphics,
      showWatermark: props.showWatermark ?? false,
      mirrorCamera,
      chromaKey,
      portrait,
      caption,
      captionGraphics,
      hasMediaUrl: !!activeMediaUrl,
      hasScreenStream: !!screenStream,
      media: {
        camera: camVideoRef.current,
        screen: screenVideoRef.current,
        media: mediaVideoRef.current,
        background: cache.getImage(backgroundUrl),
        logo: cache.getImage(branding.logoUrl),
        overlay: cache.getImage(activeMediaUrl),
      },
      resolveImage: (url) => cache.getImage(url),
      resolveVideo: (url) => cache.getVideo(url),
      resolveGuest: (source) => {
        const deviceId = source.deviceId ?? '';
        // Avatar sources resolve from the avatar elements (`avatar:<id>`);
        // guest sources resolve from the guest elements (`guest:<id>`).
        // The layers engine calls this resolver for both types.
        if (deviceId.startsWith('avatar:')) {
          return avatarVideoRefs.current.get(deviceId.slice('avatar:'.length)) ?? null;
        }
        const guestId = deviceId.startsWith('guest:') ? deviceId.slice('guest:'.length) : deviceId;
        return guestVideoRefs.current.get(guestId) ?? null;
      },
    };
    renderer.setFrameState(frameState);
  }, [
    layout,
    activeScene,
    activeScream,
    nowPlaying,
    graphics,
    engineGraphics,
    branding,
    mirrorCamera,
    activeMediaUrl,
    backgroundUrl,
    screenStream,
    guestStreams,
    avatarStreams,
    props.showWatermark,
    chromaKey,
    portrait,
    caption,
    captionGraphics,
    takeNonce,
    takeTransition,
  ]);

  useImperativeHandle(ref, () => ({
    getStream: () => {
      if (rendererRef.current) return rendererRef.current.getOutputStream();
      return new MediaStream();
    },
    getRendererStats: () => rendererRef.current?.getStats() ?? null,
    getVideoElement: () => mediaVideoRef.current,
    getSceneVideoElements: () => {
      const cache = assetCacheRef.current;
      const scene = propsRef.current.activeScene;
      if (!cache || !scene) return [];
      const elements: HTMLVideoElement[] = [];
      for (const source of scene.sources) {
        if (source.type === 'video' && source.url) {
          const el = cache.getVideo(source.url);
          if (el) elements.push(el);
        }
      }
      return elements;
    },
  }));

  return (
    <div className="w-full h-full flex items-center justify-center bg-black aspect-video rounded-lg overflow-hidden border border-gray-800 shadow-2xl relative">
      <canvas ref={canvasRef} className="max-w-full max-h-full" />
    </div>
  );
});

export default CanvasCompositor;
