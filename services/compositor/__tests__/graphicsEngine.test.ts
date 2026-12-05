/**
 * Compositor integration tests (Assembly Bible Phase 3, item 12):
 * engine graphics render into the program output through the shared
 * `drawOverlays2D` pass — the same pass the WebGL backend reuses for its
 * overlay texture — so preview and program show the same composition.
 */
import { describe, it, expect } from 'vitest';
import { LayoutMode } from '../../../types';
import type { FrameState } from '../frame';
import { createOverlayRuntime } from '../frame';
import { drawOverlays2D } from '../render2d';
import { addGraphicItem, createEngineState, setGraphicItemVisible } from '../../graphics/engine';
import { createStub2DContext } from './fakes';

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

describe('drawOverlays2D with engine graphics', () => {
  it('draws visible engine items into the program overlay pass', () => {
    let engine = addGraphicItem(createEngineState(), 'lower-third', {
      line1: 'Engine L3',
      line2: 'On Program',
    } as never);
    engine = setGraphicItemVisible(engine, engine.items[0].id, true, 100000);

    const { ctx, calls } = createStub2DContext();
    drawOverlays2D(ctx, frameState({ engineGraphics: engine }), createOverlayRuntime(1920), 1920, 1080);
    const texts = calls.filter((c) => c.method === 'fillText').map((c) => String(c.args[0]));
    expect(texts).toContain('Engine L3');
    expect(texts).toContain('On Program');
  });

  it('draws nothing from the engine when no engine state is present', () => {
    const { ctx, calls } = createStub2DContext();
    drawOverlays2D(ctx, frameState(), createOverlayRuntime(1920), 1920, 1080);
    expect(calls.filter((c) => c.method === 'fillText')).toEqual([]);
  });

  it('engine graphics draw after (on top of) legacy graphics', () => {
    let engine = addGraphicItem(createEngineState(), 'lower-third', {
      line1: 'Engine L3',
    } as never);
    engine = setGraphicItemVisible(engine, engine.items[0].id, true, 100000);
    const legacy = {
      scoreboard: {
        visible: true,
        team1: { name: 'LEGACY', score: 0, color: '#dc2626' },
        team2: { name: 'AWAY', score: 0, color: '#2563eb' },
        period: 'Q1',
        clock: '12:00',
      },
      timer: { visible: false, mode: 'countdown' as const, seconds: 0, running: false, label: '' },
      lowerThird: { visible: false, name: '', title: '', bgColor: '', accentColor: '' },
      images: [],
    };
    const { ctx, calls } = createStub2DContext();
    drawOverlays2D(
      ctx,
      frameState({ graphics: legacy, engineGraphics: engine }),
      createOverlayRuntime(1920),
      1920,
      1080,
    );
    const texts = calls.filter((c) => c.method === 'fillText').map((c) => String(c.args[0]));
    expect(texts).toContain('LEGACY');
    expect(texts).toContain('Engine L3');
    expect(texts.indexOf('LEGACY')).toBeLessThan(texts.indexOf('Engine L3'));
  });
});
