/**
 * WebGL backend for the compositor (ChatScream Assembly Bible Phase 1,
 * item 2).
 *
 * GPU path with Canvas 2D as the compatibility fallback. Design:
 *
 * - Each frame is rendered into an offscreen framebuffer texture (layers
 *   as textured quads: position/scale/rotation/opacity/crop/mirror all in
 *   the vertex stage), then a fullscreen composite pass blends the new
 *   frame with the previous frame's texture per the active transition
 *   (cut / fade-dissolve / slide / wipe / zoom).
 * - Static images are uploaded to GPU textures ONCE and cached (keyed by
 *   element); video frames are re-uploaded per frame because the pixels
 *   change — that is new frame data, not a re-decode.
 * - Text and 2D overlays (branding, ticker, scream alerts, graphics) are
 *   drawn with the shared `drawOverlays2D` pass onto an offscreen 2D
 *   canvas and composited as a single texture, so overlay behavior is
 *   identical on both backends.
 *
 * If context creation or shader compilation fails, the constructor throws
 * and the renderer falls back to the Canvas 2D backend.
 */

import type { RenderLayer } from './layers';
import { drawOverlays2D } from './render2d';
import type { FrameState, OverlayRuntime } from './frame';
import type { TransitionFrame } from './transitions';
import { CHROMA_KEY_FRAG, SOURCE_COLOR_GLSL, hexToRgb, isChromaKeyEnabled } from './chromaKey';

export type GLContext = WebGLRenderingContext | WebGL2RenderingContext;

/** Detect the best available backend for a canvas without side effects. */
export function detectRenderBackend(canvas: HTMLCanvasElement): 'webgl' | 'canvas2d' {
  try {
    const gl =
      canvas.getContext('webgl2') ??
      (canvas.getContext('webgl') as GLContext | null) ??
      (canvas.getContext('experimental-webgl') as GLContext | null);
    if (gl) return 'webgl';
  } catch {
    // getContext can throw on some browsers when contexts are exhausted.
  }
  return 'canvas2d';
}

/** Try to acquire a WebGL context, preferring WebGL2. Null when unavailable. */
export function createGLContext(canvas: HTMLCanvasElement): GLContext | null {
  const opts: WebGLContextAttributes = {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
  };
  try {
    return (
      (canvas.getContext('webgl2', opts) as GLContext | null) ??
      (canvas.getContext('webgl', opts) as GLContext | null) ??
      (canvas.getContext('experimental-webgl', opts) as GLContext | null)
    );
  } catch {
    return null;
  }
}

const LAYER_VERT = `
attribute vec2 a_pos;
uniform vec2 u_res;
uniform vec4 u_rect;      // x, y, w, h in output px
uniform float u_rot;      // radians
uniform vec4 u_cropUV;    // u0, v0, u1, v1
uniform float u_mirror;   // 1 = flip horizontally
varying vec2 v_uv;
void main() {
  vec2 p = a_pos * u_rect.zw + u_rect.xy;
  vec2 c = u_rect.xy + u_rect.zw * 0.5;
  float cosR = cos(u_rot);
  float sinR = sin(u_rot);
  vec2 d = p - c;
  p = vec2(d.x * cosR - d.y * sinR, d.x * sinR + d.y * cosR) + c;
  vec2 clip = (p / u_res) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vec2 uv = a_pos;
  uv.x = mix(u_cropUV.x, u_cropUV.z, uv.x);
  uv.y = mix(u_cropUV.y, u_cropUV.w, uv.y);
  if (u_mirror > 0.5) { uv.x = u_cropUV.x + u_cropUV.z - uv.x; }
  v_uv = uv;
}
`;

const LAYER_FRAG = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_alpha;
${SOURCE_COLOR_GLSL}
void main() {
  vec4 c = texture2D(u_tex, v_uv);
  gl_FragColor = vec4(directorColor(c.rgb), c.a * u_alpha);
}
`;

const COMPOSITE_VERT = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos;
  gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

const COMPOSITE_FRAG = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_prev;
uniform sampler2D u_curr;
uniform float u_progress;
uniform int u_mode; // 0 cut/none, 1 fade, 2 slide, 3 wipe, 4 zoom
vec4 over(vec4 top, vec4 bottom) {
  return top + bottom * (1.0 - top.a);
}
void main() {
  // Orientation: v_uv.y is 0 at the bottom of the canvas and 1 at the top
  // (COMPOSITE_VERT maps a_pos straight to clip space). The frame textures
  // are framebuffer attachments, so their v=0 row is the BOTTOM row of the
  // rendered frame and v=1 is the top. Sampling with uv = v_uv therefore
  // puts frame bottom at canvas bottom. Do NOT flip v here: the layer pass
  // already accounts for texture row order (source top row at v=0 drawn at
  // the rect top), so flipping v again here renders the whole program
  // upside down vs the Canvas 2D backend.
  vec2 uv = v_uv;
  vec4 prevC = texture2D(u_prev, uv);
  vec4 currC = texture2D(u_curr, uv);
  if (u_mode == 0) {
    gl_FragColor = currC;
  } else if (u_mode == 1) {
    gl_FragColor = mix(prevC, currC, u_progress);
  } else if (u_mode == 2) {
    // Slide: previous exits left, current enters from the right.
    vec2 puv = vec2(uv.x + u_progress, uv.y);
    vec2 cuv = vec2(uv.x - (1.0 - u_progress), uv.y);
    vec4 p = puv.x > 1.0 ? vec4(0.0) : texture2D(u_prev, puv);
    vec4 c = cuv.x < 0.0 ? vec4(0.0) : texture2D(u_curr, cuv);
    gl_FragColor = over(c, p);
  } else if (u_mode == 3) {
    // Wipe: current reveals left-to-right over the previous frame.
    gl_FragColor = uv.x < u_progress ? currC : prevC;
  } else {
    // Zoom: current scales 1.25x -> 1x while fading in.
    float s = 1.25 - 0.25 * u_progress;
    vec2 cuv = (uv - 0.5) / s + 0.5;
    vec4 c = (cuv.x < 0.0 || cuv.x > 1.0 || cuv.y < 0.0 || cuv.y > 1.0)
      ? vec4(0.0) : texture2D(u_curr, cuv);
    gl_FragColor = mix(prevC, c, u_progress);
  }
}
`;

function compileShader(gl: GLContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('WebGL: createShader failed');
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`WebGL: shader compile failed: ${log}`);
  }
  return shader;
}

function createProgram(gl: GLContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error('WebGL: createProgram failed');
  gl.attachShader(program, compileShader(gl, gl.VERTEX_SHADER, vertSrc));
  gl.attachShader(program, compileShader(gl, gl.FRAGMENT_SHADER, fragSrc));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`WebGL: program link failed: ${log}`);
  }
  return program;
}

/**
 * Probe WebGL support on a throwaway canvas, including shader compile.
 * Probing on a scratch canvas matters: once a display canvas gets a GL
 * context, `getContext('2d')` on it returns null forever, so a failed
 * probe must never touch the real canvas — otherwise a shader-compile
 * failure would destroy the Canvas 2D fallback too.
 */
export function probeWebGLSupport(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = createGLContext(probe);
    if (!gl) return false;
    try {
      const layer = createProgram(gl, LAYER_VERT, LAYER_FRAG);
      const composite = createProgram(gl, COMPOSITE_VERT, COMPOSITE_FRAG);
      gl.deleteProgram(layer);
      gl.deleteProgram(composite);
    } finally {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    return true;
  } catch {
    return false;
  }
}

export interface WebGLFrameOptions {
  transition: (TransitionFrame & { mode: number; progress: number }) | null;
}

export class WebGLCompositor {
  private gl: GLContext;
  private width: number;
  private height: number;
  private layerProgram: WebGLProgram;
  private compositeProgram: WebGLProgram;
  /**
   * Chroma-key layer program (Phase 3, item 14). Compiled best-effort:
   * null when the shader fails to compile, in which case keyed layers
   * fall back to the plain layer program (no keying) instead of breaking
   * the frame.
   */
  private chromaProgram: WebGLProgram | null = null;
  private quadBuffer: WebGLBuffer | null;
  private framebuffer: WebGLFramebuffer | null;
  private frameTextures: [WebGLTexture, WebGLTexture];
  private frameIndex = 0;
  private overlayCanvas: HTMLCanvasElement;
  private overlayCtx: CanvasRenderingContext2D | null;
  private overlayTexture: WebGLTexture | null = null;
  private gradientTexture: WebGLTexture | null = null;
  private staticTextures = new WeakMap<HTMLImageElement | HTMLCanvasElement, WebGLTexture>();
  private videoTextures = new WeakMap<HTMLVideoElement, WebGLTexture>();
  private destroyed = false;

  constructor(
    private canvas: HTMLCanvasElement,
    width: number,
    height: number,
  ) {
    const gl = createGLContext(canvas);
    if (!gl) throw new Error('WebGL is not available on this canvas');
    this.gl = gl;
    this.width = width;
    this.height = height;

    this.layerProgram = createProgram(gl, LAYER_VERT, LAYER_FRAG);
    this.compositeProgram = createProgram(gl, COMPOSITE_VERT, COMPOSITE_FRAG);
    try {
      this.chromaProgram = createProgram(gl, LAYER_VERT, CHROMA_KEY_FRAG);
    } catch (err) {
      console.warn('WebGL: chroma-key shader unavailable, keyed layers draw unkeyed', err);
      this.chromaProgram = null;
    }

    // Unit quad (0..1), two triangles.
    this.quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]),
      gl.STATIC_DRAW,
    );

    this.framebuffer = gl.createFramebuffer();
    this.frameTextures = [
      this.createFrameTexture(width, height),
      this.createFrameTexture(width, height),
    ];
    // Prime both frame textures opaque black so the first composite has a
    // valid previous frame.
    for (const tex of this.frameTextures) this.clearTexture(tex);

    this.overlayCanvas = document.createElement('canvas');
    this.overlayCanvas.width = width;
    this.overlayCanvas.height = height;
    this.overlayCtx = this.overlayCanvas.getContext('2d');

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  private createFrameTexture(width: number, height: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error('WebGL: createTexture failed');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return tex;
  }

  private clearTexture(tex: WebGLTexture): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  resize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    const gl = this.gl;
    for (const tex of this.frameTextures) gl.deleteTexture(tex);
    this.frameTextures = [
      this.createFrameTexture(width, height),
      this.createFrameTexture(width, height),
    ];
    for (const tex of this.frameTextures) this.clearTexture(tex);
    if (this.overlayTexture) {
      gl.deleteTexture(this.overlayTexture);
      this.overlayTexture = null;
    }
    if (this.gradientTexture) {
      gl.deleteTexture(this.gradientTexture);
      this.gradientTexture = null;
    }
    this.overlayCanvas.width = width;
    this.overlayCanvas.height = height;
  }

  private getGradientTexture(): WebGLTexture {
    if (this.gradientTexture) return this.gradientTexture;
    const gl = this.gl;
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 256;
    const ctx = c.getContext('2d');
    if (ctx) {
      const grad = ctx.createLinearGradient(0, 0, 0, 256);
      grad.addColorStop(0, '#111827');
      grad.addColorStop(1, '#000000');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 1, 256);
    }
    const tex = gl.createTexture();
    if (!tex) throw new Error('WebGL: createTexture failed');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    this.gradientTexture = tex;
    return tex;
  }

  /** Upload a static image once; subsequent calls reuse the GPU texture. */
  private getStaticTexture(img: HTMLImageElement | HTMLCanvasElement): WebGLTexture | null {
    const cached = this.staticTextures.get(img);
    if (cached) return cached;
    const ready =
      img instanceof HTMLCanvasElement
        ? img.width > 0 && img.height > 0
        : img.complete && img.naturalWidth > 0;
    if (!ready) return null;
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    this.staticTextures.set(img, tex);
    return tex;
  }

  /** Upload the current video frame (pixels change every frame). */
  private getVideoTexture(video: HTMLVideoElement): WebGLTexture | null {
    if (video.readyState < 2 || video.videoWidth === 0) return null;
    const gl = this.gl;
    let tex = this.videoTextures.get(video);
    if (!tex) {
      tex = gl.createTexture();
      if (!tex) return null;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.videoTextures.set(video, tex);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, tex);
    }
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch {
      return null;
    }
    return tex;
  }

  private drawLayerQuad(layer: RenderLayer, texture: WebGLTexture): void {
    const gl = this.gl;
    const el = layer.element;
    if (!el) return;
    // Video reports videoWidth/Height; images naturalWidth/Height; a
    // canvas element (gradient/overlay) reports width/height.
    const naturalW =
      el instanceof HTMLVideoElement
        ? el.videoWidth || el.clientWidth
        : (el as HTMLImageElement).naturalWidth || (el as HTMLCanvasElement).width;
    const naturalH =
      el instanceof HTMLVideoElement
        ? el.videoHeight || el.clientHeight
        : (el as HTMLImageElement).naturalHeight || (el as HTMLCanvasElement).height;
    if (!naturalW || !naturalH) return;

    const crop = layer.crop ?? { top: 0, bottom: 0, left: 0, right: 0 };
    const sx = Math.min(crop.left, naturalW - 1);
    const sy = Math.min(crop.top, naturalH - 1);
    const sw = Math.max(1, naturalW - sx - crop.right);
    const sh = Math.max(1, naturalH - sy - crop.bottom);

    // No UNPACK_FLIP_Y: texture v=0 is the top row of the source, matching
    // the quad's a_pos.y=0 (rect top in canvas coords; LAYER_VERT negates
    // clip.y so rect top lands at the framebuffer top). Crop UVs are
    // therefore unflipped, v0 = crop top. The composite pass must not flip
    // v again — see COMPOSITE_FRAG.
    let u0 = sx / naturalW;
    let u1 = (sx + sw) / naturalW;
    let v0 = sy / naturalH;
    let v1 = (sy + sh) / naturalH;

    // Cover-fit crops the source to the destination rectangle.
    const rect = [layer.x, layer.y, layer.width, layer.height] as const;
    if (layer.cover && layer.width > 0 && layer.height > 0) {
      const sourceAspect = sw / sh;
      const frameAspect = layer.width / layer.height;
      if (sourceAspect > frameAspect) {
        const inset = (u1 - u0) * (1 - frameAspect / sourceAspect) / 2;
        u0 += inset;
        u1 -= inset;
      } else {
        const inset = (v1 - v0) * (1 - sourceAspect / frameAspect) / 2;
        v0 += inset;
        v1 -= inset;
      }
    }

    gl.useProgram(this.layerProgram);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    const aPos = gl.getAttribLocation(this.layerProgram, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    gl.uniform2f(gl.getUniformLocation(this.layerProgram, 'u_res'), this.width, this.height);
    gl.uniform4f(
      gl.getUniformLocation(this.layerProgram, 'u_rect'),
      rect[0],
      rect[1],
      rect[2],
      rect[3],
    );
    gl.uniform1f(
      gl.getUniformLocation(this.layerProgram, 'u_rot'),
      ((layer.rotation ?? 0) * Math.PI) / 180,
    );
    gl.uniform4f(
      gl.getUniformLocation(this.layerProgram, 'u_cropUV'),
      u0,
      v0,
      u1,
      v1,
    );
    gl.uniform1f(gl.getUniformLocation(this.layerProgram, 'u_mirror'), layer.mirror ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.layerProgram, 'u_alpha'), layer.opacity);
    const color = layer.colorAdjustments;
    gl.uniform3f(gl.getUniformLocation(this.layerProgram, 'u_colorAdjustments'),
      color?.brightness ?? 1, color?.contrast ?? 1, color?.saturation ?? 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(gl.getUniformLocation(this.layerProgram, 'u_tex'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /**
   * Draw one layer with the chroma-key program (Phase 3, item 14). The
   * vertex stage is shared with the plain layer program; only the
   * fragment shader differs. Callers check `hasChromaProgram()` first.
   */
  private drawKeyedLayerQuad(
    layer: RenderLayer,
    texture: WebGLTexture,
    key: { r: number; g: number; b: number },
  ): void {
    const program = this.chromaProgram;
    if (!program) return;
    const gl = this.gl;
    const el = layer.element;
    if (!el) return;
    const naturalW =
      el instanceof HTMLVideoElement
        ? el.videoWidth || el.clientWidth
        : (el as HTMLImageElement).naturalWidth || (el as HTMLCanvasElement).width;
    const naturalH =
      el instanceof HTMLVideoElement
        ? el.videoHeight || el.clientHeight
        : (el as HTMLImageElement).naturalHeight || (el as HTMLCanvasElement).height;
    if (!naturalW || !naturalH) return;

    const crop = layer.crop ?? { top: 0, bottom: 0, left: 0, right: 0 };
    const sx = Math.min(crop.left, naturalW - 1);
    const sy = Math.min(crop.top, naturalH - 1);
    const sw = Math.max(1, naturalW - sx - crop.right);
    const sh = Math.max(1, naturalH - sy - crop.bottom);
    let u0 = sx / naturalW;
    let u1 = (sx + sw) / naturalW;
    let v0 = sy / naturalH;
    let v1 = (sy + sh) / naturalH;

    const rect = [layer.x, layer.y, layer.width, layer.height] as const;
    if (layer.cover && layer.width > 0 && layer.height > 0) {
      const sourceAspect = sw / sh;
      const frameAspect = layer.width / layer.height;
      if (sourceAspect > frameAspect) {
        const inset = (u1 - u0) * (1 - frameAspect / sourceAspect) / 2;
        u0 += inset;
        u1 -= inset;
      } else {
        const inset = (v1 - v0) * (1 - sourceAspect / frameAspect) / 2;
        v0 += inset;
        v1 -= inset;
      }
    }

    const settings = layer.chromaKey as NonNullable<RenderLayer['chromaKey']>;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    const aPos = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(gl.getUniformLocation(program, 'u_res'), this.width, this.height);
    gl.uniform4f(gl.getUniformLocation(program, 'u_rect'), rect[0], rect[1], rect[2], rect[3]);
    gl.uniform1f(
      gl.getUniformLocation(program, 'u_rot'),
      ((layer.rotation ?? 0) * Math.PI) / 180,
    );
    gl.uniform4f(gl.getUniformLocation(program, 'u_cropUV'), u0, v0, u1, v1);
    gl.uniform1f(gl.getUniformLocation(program, 'u_mirror'), layer.mirror ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(program, 'u_alpha'), layer.opacity);
    const color = layer.colorAdjustments;
    gl.uniform3f(gl.getUniformLocation(program, 'u_colorAdjustments'),
      color?.brightness ?? 1, color?.contrast ?? 1, color?.saturation ?? 1);
    gl.uniform3f(
      gl.getUniformLocation(program, 'u_keyColor'),
      key.r / 255,
      key.g / 255,
      key.b / 255,
    );
    gl.uniform1f(gl.getUniformLocation(program, 'u_similarity'), settings.similarity);
    gl.uniform1f(gl.getUniformLocation(program, 'u_smoothness'), settings.smoothness);
    gl.uniform1f(gl.getUniformLocation(program, 'u_spill'), settings.spill);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(gl.getUniformLocation(program, 'u_tex'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /** True when the chroma-key shader compiled (keyed layers key on GPU). */
  hasChromaProgram(): boolean {
    return this.chromaProgram !== null;
  }

  /**
   * Render one full frame into the current frame texture, then composite
   * it over the previous frame per the transition and present to canvas.
   */
  renderFrame(
    state: FrameState,
    runtime: OverlayRuntime,
    layers: RenderLayer[],
    opts: WebGLFrameOptions,
  ): void {
    if (this.destroyed) return;
    const gl = this.gl;
    const w = this.width;
    const h = this.height;
    const current = this.frameTextures[this.frameIndex];
    const previous = this.frameTextures[1 - this.frameIndex];

    // ── Pass 1: render the new frame into the current texture. ──
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, current, 0);
    gl.viewport(0, 0, w, h);

    // Background: custom image or the default gradient.
    const bg = state.media.background;
    const bgTex =
      bg && bg.complete && bg.naturalWidth > 0 ? this.getStaticTexture(bg) : null;
    if (bgTex) {
      this.drawLayerQuad(
        {
          id: '__bg',
          kind: 'image',
          element: bg,
          x: 0,
          y: 0,
          width: w,
          height: h,
          zIndex: -1,
          opacity: 1,
          rotation: 0,
          crop: null,
          cover: false,
          mirror: false,
        },
        bgTex,
      );
    } else {
      const gradTex = this.getGradientTexture();
      this.drawLayerQuad(
        {
          id: '__bg',
          kind: 'image',
          element: bg ?? this.overlayCanvas,
          x: 0,
          y: 0,
          width: w,
          height: h,
          zIndex: -1,
          opacity: 1,
          rotation: 0,
          crop: null,
          cover: false,
          mirror: false,
        },
        gradTex,
      );
    }

    for (const layer of layers) {
      if (layer.kind === 'text') continue; // text is drawn in the overlay pass
      const el = layer.element;
      if (!el) continue;
      const tex =
        el instanceof HTMLVideoElement ? this.getVideoTexture(el) : this.getStaticTexture(el);
      if (!tex) continue;
      // Green-screen key (Phase 3, item 14): keyed layers take the GPU
      // chroma shader; when it is unavailable they draw unkeyed.
      if (isChromaKeyEnabled(layer.chromaKey) && this.chromaProgram) {
        const key = hexToRgb(layer.chromaKey?.keyColor ?? '#00ff00') ?? { r: 0, g: 255, b: 0 };
        this.drawKeyedLayerQuad(layer, tex, key);
      } else {
        this.drawLayerQuad(layer, tex);
      }
    }

    // Overlay pass: 2D text/overlays composited as one texture.
    if (this.overlayCtx) {
      this.overlayCtx.clearRect(0, 0, w, h);
      drawOverlays2D(this.overlayCtx, state, runtime, w, h);
      // Scene text layers ride along with the overlay pass.
      for (const layer of layers) {
        if (layer.kind !== 'text') continue;
        this.overlayCtx.save();
        this.overlayCtx.globalAlpha = layer.opacity;
        this.overlayCtx.fillStyle = 'white';
        this.overlayCtx.font = `${layer.fontSize ?? layer.height}px sans-serif`;
        this.overlayCtx.fillText(
          layer.text ?? 'Scene Text',
          layer.x,
          layer.y + (layer.fontSize ?? layer.height),
        );
        this.overlayCtx.restore();
      }
      if (!this.overlayTexture) {
        this.overlayTexture = gl.createTexture();
        if (this.overlayTexture) {
          gl.bindTexture(gl.TEXTURE_2D, this.overlayTexture);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        }
      }
      if (this.overlayTexture) {
        gl.bindTexture(gl.TEXTURE_2D, this.overlayTexture);
        try {
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            this.overlayCanvas,
          );
        } catch {
          // Overlay upload failure must not kill the frame.
        }
        this.drawLayerQuad(
          {
            id: '__overlay',
            kind: 'image',
            element: this.overlayCanvas,
            x: 0,
            y: 0,
            width: w,
            height: h,
            zIndex: 9999,
            opacity: 1,
            rotation: 0,
            crop: null,
            cover: false,
            mirror: false,
          },
          this.overlayTexture,
        );
      }
    }

    // ── Pass 2: composite current over previous onto the canvas. ──
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.compositeProgram);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    const aPos = gl.getAttribLocation(this.compositeProgram, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, previous);
    gl.uniform1i(gl.getUniformLocation(this.compositeProgram, 'u_prev'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, current);
    gl.uniform1i(gl.getUniformLocation(this.compositeProgram, 'u_curr'), 1);
    const t = opts.transition;
    gl.uniform1f(gl.getUniformLocation(this.compositeProgram, 'u_progress'), t?.progress ?? 1);
    gl.uniform1i(gl.getUniformLocation(this.compositeProgram, 'u_mode'), t?.mode ?? 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    this.frameIndex = 1 - this.frameIndex;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    const gl = this.gl;
    const ext = gl.getExtension('WEBGL_lose_context');
    if (this.framebuffer) gl.deleteFramebuffer(this.framebuffer);
    if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer);
    for (const tex of this.frameTextures) gl.deleteTexture(tex);
    if (this.overlayTexture) gl.deleteTexture(this.overlayTexture);
    if (this.gradientTexture) gl.deleteTexture(this.gradientTexture);
    gl.deleteProgram(this.layerProgram);
    gl.deleteProgram(this.compositeProgram);
    if (this.chromaProgram) gl.deleteProgram(this.chromaProgram);
    if (ext) ext.loseContext();
  }
}

/** Map a transition type to the composite shader mode. */
export function transitionShaderMode(type: string | undefined | null): number {
  switch (type) {
    case 'fade':
    case 'dissolve':
      return 1;
    case 'slide':
      return 2;
    case 'wipe':
      return 3;
    case 'zoom':
      return 4;
    default:
      return 0;
  }
}

// Re-exported for the renderer: keeps the TransitionFrame shape plus the
// shader mode the composite pass needs.
export type { TransitionFrame };
