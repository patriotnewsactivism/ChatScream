import { describe, it, expect } from 'vitest';
import { buildContentLayers } from '../layers';
import { LayoutMode, type Scene } from '../../../types';
import { DEFAULT_CHROMA_KEY } from '../chromaKey';

const scene = (sources: Scene['sources']): Scene => ({
  id: 'scene-1',
  name: 'Test',
  sources,
});

const baseInputs = {
  layout: LayoutMode.FULL_CAM,
  cameraElement: null,
  screenElement: null,
  mediaElement: null,
  hasMediaUrl: false,
  hasScreenStream: false,
  resolveImage: () => null,
  resolveVideo: () => null,
  mirrorCamera: false,
} as const;

describe('layers — pro tools (Phase 3, item 14)', () => {
  it('applies the studio-wide camera key to camera layers', () => {
    const layers = buildContentLayers(
      {
        ...baseInputs,
        scene: scene([
          {
            id: 'cam',
            type: 'camera',
            x: 0,
            y: 0,
            width: 640,
            height: 360,
            zIndex: 1,
            opacity: 1,
            isVisible: true,
          },
        ]),
        chromaKey: { ...DEFAULT_CHROMA_KEY, enabled: true },
      },
      1280,
      720,
    );
    expect(layers).toHaveLength(1);
    expect(layers[0].chromaKey?.enabled).toBe(true);
  });

  it('keeps a per-source key over the studio-wide key', () => {
    const perSource = { ...DEFAULT_CHROMA_KEY, enabled: true, keyColor: '#0000ff' };
    const layers = buildContentLayers(
      {
        ...baseInputs,
        scene: scene([
          {
            id: 'cam',
            type: 'camera',
            x: 0,
            y: 0,
            width: 640,
            height: 360,
            zIndex: 1,
            opacity: 1,
            isVisible: true,
            chromaKey: perSource,
          },
        ]),
        chromaKey: { ...DEFAULT_CHROMA_KEY, enabled: true, keyColor: '#00ff00' },
      },
      1280,
      720,
    );
    expect(layers[0].chromaKey?.keyColor).toBe('#0000ff');
  });

  it('does not key when the studio key is disabled', () => {
    const layers = buildContentLayers(
      {
        ...baseInputs,
        scene: scene([
          {
            id: 'cam',
            type: 'camera',
            x: 0,
            y: 0,
            width: 640,
            height: 360,
            zIndex: 1,
            opacity: 1,
            isVisible: true,
          },
        ]),
        chromaKey: DEFAULT_CHROMA_KEY,
      },
      1280,
      720,
    );
    expect(layers[0].chromaKey).toBeUndefined();
  });

  it('re-stages scene layers into the portrait composition', () => {
    const layers = buildContentLayers(
      {
        ...baseInputs,
        scene: scene([
          {
            id: 'cam',
            type: 'camera',
            x: 0,
            y: 0,
            width: 1280,
            height: 720,
            zIndex: 1,
            opacity: 1,
            isVisible: true,
          },
          {
            id: 'screen',
            type: 'screen',
            x: 0,
            y: 0,
            width: 1280,
            height: 720,
            zIndex: 0,
            opacity: 1,
            isVisible: true,
          },
        ]),
        portrait: true,
      },
      1080,
      1920,
    );
    const cam = layers.find((l) => l.id === 'cam');
    const screen = layers.find((l) => l.id === 'screen');
    expect(cam).toMatchObject({ x: 0, y: 0, width: 1080, height: 1920 });
    expect(screen?.width).toBe(1080);
    expect(screen?.height).toBe(Math.round((1080 * 9) / 16));
  });
});
