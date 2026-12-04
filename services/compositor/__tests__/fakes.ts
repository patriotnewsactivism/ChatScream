/**
 * Shared fakes for compositor tests. jsdom ships no real canvas
 * implementation, so tests drive the renderer through stub contexts.
 */
import { vi } from 'vitest';

export interface RecordedCall {
  method: string;
  args: unknown[];
}

export function createStub2DContext(): {
  ctx: CanvasRenderingContext2D;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const target: Record<string, unknown> = {};
  const ctx = new Proxy(target, {
    get(_t, prop: string | symbol) {
      if (typeof prop !== 'string') return undefined;
      if (prop === 'measureText') return () => ({ width: 100 });
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return () => ({ addColorStop: () => {} });
      }
      if (prop === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
      return (...args: unknown[]) => {
        calls.push({ method: prop, args });
      };
    },
    set(_t, prop: string | symbol, value: unknown) {
      target[prop as string] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

export function createStubGL(): {
  gl: WebGLRenderingContext;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const target: Record<string, unknown> = {};
  const gl = new Proxy(target, {
    get(_t, prop: string | symbol) {
      if (typeof prop !== 'string') return undefined;
      // GL enum constants are UPPER_SNAKE_CASE.
      if (/^[A-Z][A-Z0-9_]*$/.test(prop)) return 1;
      if (prop === 'getShaderParameter' || prop === 'getProgramParameter') {
        return () => true;
      }
      if (
        prop === 'createShader' ||
        prop === 'createProgram' ||
        prop === 'createTexture' ||
        prop === 'createFramebuffer' ||
        prop === 'createBuffer'
      ) {
        return (...args: unknown[]) => {
          calls.push({ method: prop, args });
          return {};
        };
      }
      if (prop === 'getAttribLocation') return () => 0;
      if (prop === 'getUniformLocation') return () => ({});
      if (prop === 'getExtension') return () => null;
      if (prop === 'getShaderInfoLog' || prop === 'getProgramInfoLog') return () => '';
      return (...args: unknown[]) => {
        calls.push({ method: prop, args });
      };
    },
    set(_t, prop: string | symbol, value: unknown) {
      target[prop as string] = value;
      return true;
    },
  });
  return { gl: gl as unknown as WebGLRenderingContext, calls };
}

export interface FakeCanvasOptions {
  ctx2d?: CanvasRenderingContext2D | null;
  gl?: WebGLRenderingContext | null;
  stream?: MediaStream;
  /** Throw from getContext (simulates exhausted contexts). */
  throwOnGetContext?: boolean;
}

export function createFakeCanvas(
  options: FakeCanvasOptions = {},
): HTMLCanvasElement & {
  captureStreamMock: ReturnType<typeof vi.fn>;
  getContextMock: ReturnType<typeof vi.fn>;
} {
  const stream =
    options.stream ?? ({ getTracks: () => [] } as unknown as MediaStream);
  const canvas = {
    width: 0,
    height: 0,
    captureStreamMock: vi.fn(() => stream),
    getContextMock: vi.fn((type: string) => {
      if (options.throwOnGetContext) throw new Error('context failed');
      if (type === '2d') return options.ctx2d ?? null;
      if (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl') {
        return options.gl ?? null;
      }
      return null;
    }),
  } as unknown as HTMLCanvasElement & {
    captureStreamMock: ReturnType<typeof vi.fn>;
    getContextMock: ReturnType<typeof vi.fn>;
  };
  canvas.getContext = canvas.getContextMock as unknown as typeof canvas.getContext;
  canvas.captureStream = canvas.captureStreamMock as unknown as typeof canvas.captureStream;
  return canvas;
}

/**
 * Make `document.createElement('canvas')` return fake canvases with a
 * fresh stub 2D context (and optionally a stub GL context) each time.
 * Other tags pass through to the real implementation.
 */
export function installFakeCanvasElements(options: FakeCanvasOptions = {}): {
  restore: () => void;
  created: Array<HTMLCanvasElement & { ctx2dCalls: RecordedCall[] }>;
} {
  const created: Array<HTMLCanvasElement & { ctx2dCalls: RecordedCall[] }> = [];
  const realCreateElement = document.createElement.bind(document);
  const spy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    if (tag.toLowerCase() !== 'canvas') {
      return realCreateElement(tag as never) as never;
    }
    const { ctx, calls } = createStub2DContext();
    const fake = createFakeCanvas({ ...options, ctx2d: ctx });
    (fake as unknown as { ctx2dCalls: RecordedCall[] }).ctx2dCalls = calls;
    created.push(fake as unknown as HTMLCanvasElement & { ctx2dCalls: RecordedCall[] });
    return fake as never;
  }) as never);
  return {
    restore: () => spy.mockRestore(),
    created,
  };
}

/** A real jsdom video element forced into the "has frames" state. */
export function makeReadyVideo(width = 640, height = 360): HTMLVideoElement {
  const video = document.createElement('video');
  Object.defineProperty(video, 'readyState', { value: 2, configurable: true });
  Object.defineProperty(video, 'videoWidth', { value: width, configurable: true });
  Object.defineProperty(video, 'videoHeight', { value: height, configurable: true });
  return video;
}

/** A real jsdom image element forced into the "decoded" state. */
export function makeReadyImage(width = 200, height = 100): HTMLImageElement {
  const img = document.createElement('img');
  Object.defineProperty(img, 'complete', { value: true, configurable: true });
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true });
  return img;
}
