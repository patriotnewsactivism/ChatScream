/**
 * Green screen — GPU chroma-key shader with a Canvas 2D fallback
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools).
 *
 * Two paths, one rule:
 * - WebGL: `CHROMA_KEY_FRAG` runs per pixel on the GPU (see
 *   services/compositor/renderWebgl.ts, which compiles it as a second
 *   layer program and switches to it for keyed layers);
 * - Canvas 2D: `applyChromaKeyToImageData` does the same math on pixels
 *   (see services/compositor/render2d.ts).
 *
 * Keying math (shared by both paths): the distance from the key color is
 * measured in RGB space; pixels closer than `similarity` are fully
 * transparent, pixels beyond `similarity + smoothness` are fully opaque,
 * and the band between fades smoothly. `spill` pulls the key channel
 * toward the other two channels so a green fringe does not survive on
 * hair and edges.
 */

export interface ChromaKeySettings {
  enabled: boolean;
  /** Key color as a hex string, e.g. '#00ff00'. */
  keyColor: string;
  /** 0..1 — distance below this is fully keyed out. */
  similarity: number;
  /** 0..1 — width of the soft edge beyond similarity. */
  smoothness: number;
  /** 0..1 — how much of the key-color fringe to remove. */
  spill: number;
}

export const DEFAULT_CHROMA_KEY: ChromaKeySettings = {
  enabled: false,
  keyColor: '#00ff00',
  similarity: 0.4,
  smoothness: 0.08,
  spill: 0.5,
};

export function isChromaKeyEnabled(settings: ChromaKeySettings | null | undefined): boolean {
  return !!settings?.enabled;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Normalize user-supplied settings into their valid ranges. */
export function normalizeChromaKey(settings: Partial<ChromaKeySettings>): ChromaKeySettings {
  const merged = { ...DEFAULT_CHROMA_KEY, ...settings };
  return {
    ...merged,
    similarity: clamp01(merged.similarity),
    smoothness: clamp01(merged.smoothness),
    spill: clamp01(merged.spill),
  };
}

/** Parse '#rrggbb' (or '#rgb') into 0..255 channels. Null on bad input. */
export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return null;
  let h = match[1];
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/**
 * Alpha (0..1) for one pixel against the key color: 0 when the pixel is
 * the key color, 1 when it is clearly not. Smoothstep over the
 * [similarity, similarity + smoothness] band.
 */
export function chromaKeyAlpha(
  r: number,
  g: number,
  b: number,
  key: { r: number; g: number; b: number },
  similarity: number,
  smoothness: number,
): number {
  const dr = (r - key.r) / 255;
  const dg = (g - key.g) / 255;
  const db = (b - key.b) / 255;
  const dist = Math.sqrt(dr * dr + dg * dg + db * db);
  const edge0 = similarity;
  const edge1 = similarity + Math.max(smoothness, 0.001);
  if (dist <= edge0) return 0;
  if (dist >= edge1) return 1;
  const t = (dist - edge0) / (edge1 - edge0);
  return t * t * (3 - 2 * t);
}

/**
 * Spill suppression: pull the dominant key channel toward the max of the
 * other two channels, scaled by `spill` and by how keyed-out the pixel
 * is not (fully keyed pixels are transparent anyway). Returns the
 * corrected channels.
 */
export function suppressSpill(
  r: number,
  g: number,
  b: number,
  key: { r: number; g: number; b: number },
  spill: number,
  alpha: number,
): { r: number; g: number; b: number } {
  if (spill <= 0 || alpha <= 0) return { r, g, b };
  // The key channel is whichever channel is strongest in the key color.
  const keyChannel = key.g >= key.r && key.g >= key.b ? 'g' : key.b >= key.r ? 'b' : 'r';
  const others = keyChannel === 'g' ? [r, b] : keyChannel === 'b' ? [r, g] : [g, b];
  const maxOther = Math.max(...others);
  const amount = spill * alpha;
  // Only pull the key channel DOWN toward the other channels — a channel
  // already below them needs no correction (raising it would tint the
  // pixel toward the key color).
  if (keyChannel === 'g') return { r, g: g - Math.max(0, g - maxOther) * amount, b };
  if (keyChannel === 'b') return { r, g, b: b - Math.max(0, b - maxOther) * amount };
  return { r: r - Math.max(0, r - maxOther) * amount, g, b };
}

/**
 * Key one pixel. Returns [r, g, b, a] with a in 0..255. Used by the
 * Canvas 2D fallback and unit-tested directly; the GLSL below mirrors
 * this math.
 */
export function keyPixel(
  r: number,
  g: number,
  b: number,
  settings: ChromaKeySettings,
): [number, number, number, number] {
  const key = hexToRgb(settings.keyColor) ?? { r: 0, g: 255, b: 0 };
  const alpha = chromaKeyAlpha(r, g, b, key, settings.similarity, settings.smoothness);
  const corrected = suppressSpill(r, g, b, key, settings.spill, alpha);
  return [
    Math.round(Math.min(255, Math.max(0, corrected.r))),
    Math.round(Math.min(255, Math.max(0, corrected.g))),
    Math.round(Math.min(255, Math.max(0, corrected.b))),
    Math.round(alpha * 255),
  ];
}

/** Apply the key in place to RGBA image data (the Canvas 2D fallback). */
export function applyChromaKeyToImageData(
  data: Uint8ClampedArray,
  settings: ChromaKeySettings,
): void {
  if (!settings.enabled) return;
  for (let i = 0; i + 3 < data.length; i += 4) {
    const [r, g, b, a] = keyPixel(data[i], data[i + 1], data[i + 2], settings);
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
}

/**
 * GLSL fragment shader for a keyed layer. Same uniforms and math as the
 * CPU path: `u_keyColor` (0..1 RGB), `u_similarity`, `u_smoothness`,
 * `u_spill`, `u_alpha` (layer opacity). The vertex shader is shared with
 * the plain layer program (see renderWebgl.ts LAYER_VERT).
 */
// The keyed and unkeyed shaders use the same color correction after keying.
export const SOURCE_COLOR_GLSL = `
uniform vec3 u_colorAdjustments;
vec3 directorColor(vec3 rgb) {
  vec3 adjusted = clamp((rgb * u_colorAdjustments.x - 0.5) * u_colorAdjustments.y + 0.5, 0.0, 1.0);
  float luma = dot(adjusted, vec3(0.213, 0.715, 0.072));
  return clamp(mix(vec3(luma), adjusted, u_colorAdjustments.z), 0.0, 1.0);
}
`;

export const CHROMA_KEY_FRAG = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_alpha;
uniform vec3 u_keyColor;
uniform float u_similarity;
uniform float u_smoothness;
uniform float u_spill;
${SOURCE_COLOR_GLSL}
void main() {
  vec4 c = texture2D(u_tex, v_uv);
  float dist = distance(c.rgb, u_keyColor);
  float edge1 = u_similarity + max(u_smoothness, 0.001);
  float a = smoothstep(u_similarity, edge1, dist);
  // Spill: pull the dominant key channel toward the max of the others.
  vec3 corrected = c.rgb;
  if (u_keyColor.g >= u_keyColor.r && u_keyColor.g >= u_keyColor.b) {
    float m = max(c.r, c.b);
    corrected.g = mix(c.g, min(c.g, m), u_spill * a);
  } else if (u_keyColor.b >= u_keyColor.r) {
    float m = max(c.r, c.g);
    corrected.b = mix(c.b, min(c.b, m), u_spill * a);
  } else {
    float m = max(c.g, c.b);
    corrected.r = mix(c.r, min(c.r, m), u_spill * a);
  }
  gl_FragColor = vec4(directorColor(corrected), c.a * a * u_alpha);
}
`;
