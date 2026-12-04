/**
 * Compositor services (ChatScream Assembly Bible Phase 1, item 2).
 *
 * The standalone rendering engine lives here; components/CanvasCompositor
 * is the thin React shell that drives it.
 */
export * from './profiles';
export * from './transitions';
export { StaticAssetCache } from './assetCache';
export type { AssetCacheStats } from './assetCache';
export * from './layers';
export * from './frame';
export * from './render2d';
export {
  WebGLCompositor,
  detectRenderBackend,
  createGLContext,
  probeWebGLSupport,
  transitionShaderMode,
} from './renderWebgl';
export type { GLContext, WebGLFrameOptions } from './renderWebgl';
export { ProgramRenderer } from './renderer';
export type {
  RendererBackend,
  BackendPreference,
  PreviewQuality,
  RendererOptions,
  RendererStats,
} from './renderer';
