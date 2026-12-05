import { describe, it, expect, afterEach, vi } from 'vitest';
import { LayoutMode } from '../../../types';
import {
  WebGLCompositor,
  createGLContext,
  detectRenderBackend,
  probeWebGLSupport,
  transitionShaderMode,
} from '../renderWebgl';
import type { FrameState } from '../frame';
import {
  createFakeCanvas,
  createStub2DContext,
  createStubGL,
  installFakeCanvasElements,
  makeReadyImage,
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WebGL detection', () => {
  it('detects WebGL when a context is available', () => {
    const { gl } = createStubGL();
    const canvas = createFakeCanvas({ gl });
    expect(detectRenderBackend(canvas)).toBe('webgl');
    expect(createGLContext(canvas)).toBe(gl);
  });

  it('falls back to Canvas 2D when no GL context exists', () => {
    const { ctx } = createStub2DContext();
    const canvas = createFakeCanvas({ ctx2d: ctx, gl: null });
    expect(detectRenderBackend(canvas)).toBe('canvas2d');
    expect(createGLContext(canvas)).toBeNull();
  });

  it('falls back to Canvas 2D when getContext throws', () => {
    const canvas = createFakeCanvas({ throwOnGetContext: true });
    expect(detectRenderBackend(canvas)).toBe('canvas2d');
    expect(createGLContext(canvas)).toBeNull();
  });

  it('probe succeeds when shader compile works, fails without GL', () => {
    const { gl } = createStubGL();
    const installed = installFakeCanvasElements({ gl });
    try {
      expect(probeWebGLSupport()).toBe(true);
    } finally {
      installed.restore();
    }
    const noGl = installFakeCanvasElements({ gl: null });
    try {
      expect(probeWebGLSupport()).toBe(false);
    } finally {
      noGl.restore();
    }
  });

  it('maps transition types to composite shader modes', () => {
    expect(transitionShaderMode('fade')).toBe(1);
    expect(transitionShaderMode('dissolve')).toBe(1);
    expect(transitionShaderMode('slide')).toBe(2);
    expect(transitionShaderMode('wipe')).toBe(3);
    expect(transitionShaderMode('zoom')).toBe(4);
    expect(transitionShaderMode('cut')).toBe(0);
    expect(transitionShaderMode(undefined)).toBe(0);
  });
});

describe('WebGLCompositor', () => {
  it('throws when no GL context is available', () => {
    const canvas = createFakeCanvas({ gl: null });
    expect(() => new WebGLCompositor(canvas, 1280, 720)).toThrow(/WebGL is not available/);
  });

  it('renders a frame and presents it with the composite pass', () => {
    const { gl, calls } = createStubGL();
    const installed = installFakeCanvasElements({ gl });
    try {
      const canvas = createFakeCanvas({ gl });
      const compositor = new WebGLCompositor(canvas, 1280, 720);
      compositor.renderFrame(frameState(), { tickerX: 1280 }, [], { transition: null });
      // Pass 1 renders into the FBO, pass 2 composites to the canvas.
      expect(calls.some((c) => c.method === 'framebufferTexture2D')).toBe(true);
      expect(calls.filter((c) => c.method === 'drawArrays').length).toBeGreaterThanOrEqual(1);
      compositor.destroy();
    } finally {
      installed.restore();
    }
  });

  it('keeps WebGL orientation identical to Canvas 2D (no vertical flip)', () => {
    // Regression pin for the upside-down Program window: the layer pass
    // draws source top row (texture v=0, no UNPACK_FLIP_Y) at the rect top
    // and negates clip.y into the framebuffer; the composite pass samples
    // the framebuffer texture (v=0 = frame bottom) with v_uv.y=0 at canvas
    // bottom. Any extra v flip in either shader inverts the program.
    const { gl, calls } = createStubGL();
    const installed = installFakeCanvasElements({ gl });
    try {
      const canvas = createFakeCanvas({ gl });
      const compositor = new WebGLCompositor(canvas, 1280, 720);
      const shaders = calls
        .filter((c) => c.method === 'shaderSource')
        .map((c) => String(c.args[1]));
      const layerVert = shaders.find((s) => s.includes('u_cropUV'));
      const compositeFrag = shaders.find((s) => s.includes('u_prev'));
      expect(layerVert).toBeDefined();
      expect(compositeFrag).toBeDefined();
      // Layer pass: canvas-coords rect top -> framebuffer top, crop top at
      // the quad top vertex (a_pos.y=0), mirror flips u only.
      expect(layerVert).toContain('gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);');
      expect(layerVert).toContain('uv.y = mix(u_cropUV.y, u_cropUV.w, uv.y);');
      expect(layerVert).not.toContain('1.0 - uv.y');
      // Composite pass: sample frame textures unflipped.
      expect(compositeFrag).toContain('vec2 uv = v_uv;');
      expect(compositeFrag).not.toContain('1.0 - v_uv.y');
      // Source textures upload unflipped; a FLIP_Y here would invert every
      // camera/screen/image/video layer.
      expect(calls.some((c) => c.method === 'pixelStorei')).toBe(false);
      compositor.destroy();
    } finally {
      installed.restore();
    }
  });

  it('uploads a static image texture once across frames', () => {
    const { gl, calls } = createStubGL();
    const installed = installFakeCanvasElements({ gl });
    try {
      const canvas = createFakeCanvas({ gl });
      const compositor = new WebGLCompositor(canvas, 1280, 720);
      const img = makeReadyImage(200, 100);
      const layers = [
        {
          id: 'img',
          kind: 'image' as const,
          element: img,
          x: 0,
          y: 0,
          width: 200,
          height: 100,
          zIndex: 0,
          opacity: 1,
          rotation: 0,
          crop: null,
          cover: false,
          mirror: false,
        },
      ];
      compositor.renderFrame(frameState(), { tickerX: 1280 }, layers, { transition: null });
      compositor.renderFrame(frameState(), { tickerX: 1280 }, layers, { transition: null });
      const uploads = calls.filter(
        (c) => c.method === 'texImage2D' && c.args.includes(img),
      );
      expect(uploads.length).toBe(1);
      compositor.destroy();
    } finally {
      installed.restore();
    }
  });

  it('re-uploads video frames every frame (pixels change)', () => {
    const { gl, calls } = createStubGL();
    const installed = installFakeCanvasElements({ gl });
    try {
      const canvas = createFakeCanvas({ gl });
      const compositor = new WebGLCompositor(canvas, 1280, 720);
      const video = makeReadyVideo(640, 360);
      const layers = [
        {
          id: 'vid',
          kind: 'video' as const,
          element: video,
          x: 0,
          y: 0,
          width: 640,
          height: 360,
          zIndex: 0,
          opacity: 1,
          rotation: 0,
          crop: null,
          cover: false,
          mirror: false,
        },
      ];
      compositor.renderFrame(frameState(), { tickerX: 1280 }, layers, { transition: null });
      compositor.renderFrame(frameState(), { tickerX: 1280 }, layers, { transition: null });
      const uploads = calls.filter(
        (c) => c.method === 'texImage2D' && c.args.includes(video),
      );
      expect(uploads.length).toBe(2);
      compositor.destroy();
    } finally {
      installed.restore();
    }
  });

  it('passes transition progress and mode to the composite shader', () => {
    const { gl, calls } = createStubGL();
    const installed = installFakeCanvasElements({ gl });
    try {
      const canvas = createFakeCanvas({ gl });
      const compositor = new WebGLCompositor(canvas, 1280, 720);
      compositor.renderFrame(
        frameState(),
        { tickerX: 1280 },
        [],
        {
          transition: {
            previous: { alpha: 0.5, translateX: 0, translateY: 0, scale: 1, clip: null },
            current: { alpha: 1, translateX: 0, translateY: 0, scale: 1, clip: null },
            done: false,
            mode: 1,
            progress: 0.5,
          },
        },
      );
      expect(calls.some((c) => c.method === 'drawArrays')).toBe(true);
      compositor.destroy();
    } finally {
      installed.restore();
    }
  });

  it('compiles the chroma-key program and keys a green-screen layer on GPU', () => {
    const { gl, calls } = createStubGL();
    const installed = installFakeCanvasElements({ gl });
    try {
      const canvas = createFakeCanvas({ gl });
      const compositor = new WebGLCompositor(canvas, 1280, 720);
      expect(compositor.hasChromaProgram()).toBe(true);
      const video = makeReadyVideo(640, 360);
      const layers = [
        {
          id: 'cam',
          kind: 'camera' as const,
          element: video,
          x: 0,
          y: 0,
          width: 1280,
          height: 720,
          zIndex: 0,
          opacity: 1,
          rotation: 0,
          crop: null,
          cover: true,
          mirror: false,
          chromaKey: {
            enabled: true,
            keyColor: '#00ff00',
            similarity: 0.4,
            smoothness: 0.08,
            spill: 0.5,
          },
        },
      ];
      compositor.renderFrame(frameState(), { tickerX: 1280 }, layers, { transition: null });
      // The keyed path sets the key-color uniform (uniform3f 0,1,0 = green).
      expect(
        calls.some((c) => c.method === 'uniform3f' && c.args[1] === 0 && c.args[2] === 1 && c.args[3] === 0),
      ).toBe(true);
      expect(calls.some((c) => c.method === 'drawArrays')).toBe(true);
      compositor.destroy();
    } finally {
      installed.restore();
    }
  });
});
