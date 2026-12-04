import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LayoutMode } from '../../../types';
import type { Scene } from '../../../types';
import { ProgramRenderer } from '../renderer';
import type { FrameState } from '../frame';
import {
  createFakeCanvas,
  createStub2DContext,
  installFakeCanvasElements,
  makeReadyVideo,
} from './fakes';

const branding = {
  showLowerThird: false,
  showTicker: false,
  showLogo: false,
  showNowPlaying: false,
  logoPosition: 'top-left' as const,
  logoOpacity: 1,
  primaryColor: '#000',
  accentColor: '#fff',
  presenterName: '',
  presenterTitle: '',
  tickerText: '',
};

function frameState(overrides: Partial<FrameState> = {}): FrameState {
  return {
    layout: LayoutMode.FULL_CAM,
    scene: null,
    branding,
    activeScream: null,
    nowPlaying: null,
    graphics: null,
    showWatermark: false,
    mirrorCamera: false,
    hasMediaUrl: false,
    hasScreenStream: false,
    media: {
      camera: null,
      screen: null,
      media: null,
      background: null,
      logo: null,
      overlay: null,
    },
    resolveImage: () => null,
    resolveVideo: () => null,
    ...overrides,
  };
}

describe('ProgramRenderer', () => {
  let nowValue = 1000;
  let nowSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    nowValue = 1000;
    nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowValue);
  });

  afterEach(() => {
    nowSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('defaults to the 720p profile and sizes the canvas', () => {
    const { ctx } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx });
    const renderer = new ProgramRenderer(canvas, { backend: 'canvas2d' });
    expect(renderer.getBackend()).toBe('canvas2d');
    expect(renderer.getProfile()).toMatchObject({ id: '720p', width: 1280, height: 720 });
    expect(canvas.width).toBe(1280);
    expect(canvas.height).toBe(720);
    renderer.destroy();
  });

  it('falls back to Canvas 2D when WebGL is unavailable', () => {
    const { ctx } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx, gl: null });
    const renderer = new ProgramRenderer(canvas, { backend: 'auto' });
    expect(renderer.getBackend()).toBe('canvas2d');
    renderer.destroy();
  });

  it('reports unavailable when no context exists at all', () => {
    const canvas = createFakeCanvas({ ctx2d: null, gl: null });
    const renderer = new ProgramRenderer(canvas, { backend: 'auto' });
    expect(renderer.getBackend()).toBe('unavailable');
    expect(() => renderer.drawNow()).not.toThrow();
    renderer.destroy();
  });

  it('keeps ONE output stream across calls, profile changes and scene switches', () => {
    const { ctx } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx });
    const renderer = new ProgramRenderer(canvas, { backend: 'canvas2d' });
    renderer.setFrameState(frameState());

    const first = renderer.getOutputStream();
    expect(renderer.getOutputStream()).toBe(first);

    renderer.setProfile('1080p');
    expect(canvas.width).toBe(1920);
    expect(renderer.getOutputStream()).toBe(first);
    expect(canvas.captureStreamMock).toHaveBeenCalledTimes(1);

    renderer.setProfile('360p');
    expect(canvas.width).toBe(640);
    expect(renderer.getOutputStream()).toBe(first);

    // Scene switch with a transition must not recreate the stream either.
    renderer.beginSceneTransition({ type: 'fade', duration: 400, easing: 'linear' });
    renderer.drawNow(1100);
    renderer.drawNow(1500);
    expect(renderer.getOutputStream()).toBe(first);
    expect(canvas.captureStreamMock).toHaveBeenCalledTimes(1);
    renderer.destroy();
  });

  it('clamps frame rates to the profile and falls back for unknown profiles', () => {
    const { ctx } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx });
    const renderer = new ProgramRenderer(canvas, { backend: 'canvas2d' });
    renderer.setProfile('360p', 60);
    expect(renderer.getProfile()).toMatchObject({ id: '360p', frameRate: 30 });
    renderer.setProfile('1080p', 60);
    expect(renderer.getProfile()).toMatchObject({ id: '1080p', frameRate: 60 });
    renderer.setProfile('bogus-profile');
    expect(renderer.getProfile().id).toBe('720p');
    renderer.destroy();
  });

  it('draws frames through the 2D backend (background + overlays)', () => {
    const { ctx, calls } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx });
    const renderer = new ProgramRenderer(canvas, { backend: 'canvas2d' });
    renderer.setFrameState(
      frameState({
        branding: { ...branding, showLowerThird: true, presenterName: 'Don', presenterTitle: 'Host' },
      }),
    );
    renderer.drawNow();
    expect(renderer.getStats().framesRendered).toBe(1);
    // Background gradient fill + lower-third rect.
    expect(calls.filter((c) => c.method === 'fillRect').length).toBeGreaterThanOrEqual(2);
    expect(calls.some((c) => c.method === 'fillText' && String(c.args[0]).includes('Don'))).toBe(true);
    renderer.destroy();
  });

  it('draws a NO CAMERA placeholder when the camera has no frames yet', () => {
    const { ctx, calls } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx });
    const renderer = new ProgramRenderer(canvas, { backend: 'canvas2d' });
    renderer.setFrameState(frameState());
    renderer.drawNow();
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'NO CAMERA')).toBe(true);
    renderer.destroy();
  });

  it('draws a ready camera layer with drawImage', () => {
    const { ctx, calls } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx });
    const renderer = new ProgramRenderer(canvas, { backend: 'canvas2d' });
    const cam = makeReadyVideo(1280, 720);
    renderer.setFrameState(frameState({ media: {
      camera: cam,
      screen: null,
      media: null,
      background: null,
      logo: null,
      overlay: null,
    } }));
    renderer.drawNow();
    const draws = calls.filter((c) => c.method === 'drawImage');
    expect(draws.length).toBeGreaterThanOrEqual(1);
    expect(draws[0].args[0]).toBe(cam);
    renderer.destroy();
  });

  it('runs a fade transition across its duration, then reports it done', () => {
    const { installed } = (() => {
      const installed = installFakeCanvasElements();
      return { installed };
    })();
    try {
      const { ctx } = createStub2DContext();
      const canvas = createFakeCanvas({ ctx2d: ctx });
      const renderer = new ProgramRenderer(canvas, { backend: 'canvas2d' });
      renderer.setFrameState(frameState());
      renderer.drawNow(1000);

      nowValue = 1000;
      renderer.beginSceneTransition({ type: 'fade', duration: 400, easing: 'linear' });
      renderer.drawNow(1200);
      expect(renderer.getStats().transitionActive).toBe(true);
      renderer.drawNow(1399);
      expect(renderer.getStats().transitionActive).toBe(true);
      renderer.drawNow(1400);
      expect(renderer.getStats().transitionActive).toBe(false);
      renderer.destroy();
    } finally {
      installed.restore();
    }
  });

  it('a cut transition never activates', () => {
    const { ctx } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx });
    const renderer = new ProgramRenderer(canvas, { backend: 'canvas2d' });
    renderer.setFrameState(frameState());
    renderer.beginSceneTransition({ type: 'cut', duration: 400, easing: 'linear' });
    renderer.drawNow(1100);
    expect(renderer.getStats().transitionActive).toBe(false);
    renderer.destroy();
  });

  it('scene switches use the incoming scene transition and draw its sources', () => {
    const { ctx, calls } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx });
    const renderer = new ProgramRenderer(canvas, { backend: 'canvas2d' });
    const scene: Scene = {
      id: 's1',
      name: 'S1',
      transition: { type: 'slide', duration: 300, easing: 'linear' },
      sources: [
        { id: 't', type: 'text', x: 10, y: 20, width: 200, height: 32, zIndex: 0, opacity: 1, isVisible: true },
      ],
    };
    renderer.setFrameState(frameState({ scene }));
    renderer.beginSceneTransition(scene.transition);
    renderer.drawNow(1100);
    expect(renderer.getStats().transitionActive).toBe(true);
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'Scene Text')).toBe(true);
    renderer.destroy();
  });

  it('reduced preview quality halves the draw rate', () => {
    const { ctx } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx });
    const renderer = new ProgramRenderer(canvas, { backend: 'canvas2d' });
    renderer.setPreviewQuality('reduced');
    expect(renderer.getStats().skipFactor).toBe(2);
    renderer.setPreviewQuality('full');
    expect(renderer.getStats().skipFactor).toBe(1);
    renderer.destroy();
  });

  it('exposes stats including the backend and profile', () => {
    const { ctx } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx });
    const renderer = new ProgramRenderer(canvas, { backend: 'canvas2d' });
    renderer.setFrameState(frameState());
    renderer.getOutputStream();
    renderer.drawNow();
    const stats = renderer.getStats();
    expect(stats).toMatchObject({
      backend: 'canvas2d',
      profile: '720p',
      width: 1280,
      height: 720,
      frameRate: 30,
      framesRendered: 1,
      outputStreamActive: true,
    });
    renderer.destroy();
  });
});
