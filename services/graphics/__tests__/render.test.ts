/**
 * Graphics renderer tests (Assembly Bible Phase 3, item 12).
 *
 * Drives `drawEngineGraphics` through the stub 2D context shared with the
 * compositor tests and asserts each graphic type issues draw calls (and
 * that hidden / expired items issue none). Chroma-key math is tested
 * directly on pixel buffers, since jsdom has no real canvas.
 */
import { describe, it, expect } from 'vitest';
import {
  addGraphicItem,
  createEngineState,
  setGraphicItemVisible,
  startCountdown,
  triggerStinger,
} from '../engine';
import {
  anchorPosition,
  animationProgress,
  applyChromaKeyToImageData,
  createGraphicsRuntime,
  drawEngineGraphics,
} from '../render';
import type { GraphicsEngineState } from '../types';
import { createStub2DContext, makeReadyImage } from '../../compositor/__tests__/fakes';

const NO_IMAGE = () => null;
const NO_VIDEO = () => null;

function visibleState(
  build: (state: GraphicsEngineState) => GraphicsEngineState,
): GraphicsEngineState {
  return build(createEngineState());
}

function drawCalls(state: GraphicsEngineState, now = 100000) {
  const { ctx, calls } = createStub2DContext();
  const runtime = createGraphicsRuntime();
  drawEngineGraphics(ctx, state, runtime, 1920, 1080, NO_IMAGE, NO_VIDEO, now);
  return { calls, runtime };
}

function fillTexts(calls: { method: string; args: unknown[] }[]): string[] {
  return calls.filter((c) => c.method === 'fillText').map((c) => String(c.args[0]));
}

describe('anchorPosition', () => {
  it('resolves all anchors against the reference frame', () => {
    expect(anchorPosition('top-left', 10, 20, 100, 50, 1920, 1080)).toEqual({ x: 10, y: 20 });
    expect(anchorPosition('top-right', 10, 20, 100, 50, 1920, 1080)).toEqual({
      x: 1810,
      y: 20,
    });
    expect(anchorPosition('bottom-right', 10, 20, 100, 50, 1920, 1080)).toEqual({
      x: 1810,
      y: 1010,
    });
    expect(anchorPosition('center', 0, 0, 100, 50, 1920, 1080)).toEqual({ x: 910, y: 515 });
    // Scales offsets to the output size (1280x720 = 2/3 of reference).
    expect(anchorPosition('top-left', 30, 30, 100, 50, 1280, 720)).toEqual({ x: 20, y: 20 });
  });
});

describe('animationProgress', () => {
  it('fades in over the animation duration', () => {
    const item = addGraphicItem(createEngineState(), 'lower-third').items[0];
    const shown = { ...item, animationDurationMs: 400, shownAt: 1000 };
    expect(animationProgress(shown, 1000)).toBe(0);
    expect(animationProgress(shown, 1200)).toBe(0.5);
    expect(animationProgress(shown, 1400)).toBe(1);
    expect(animationProgress(shown, 2000)).toBe(1);
    // 'none' and unshown items are instantly fully visible.
    expect(animationProgress({ ...item, animation: 'none', shownAt: null }, 1000)).toBe(1);
  });
});

describe('drawEngineGraphics', () => {
  it('draws nothing for a null state or no visible items', () => {
    const { ctx, calls } = createStub2DContext();
    drawEngineGraphics(ctx, null, createGraphicsRuntime(), 1920, 1080, NO_IMAGE, NO_VIDEO);
    expect(calls).toEqual([]);
    const hidden = drawCalls(addGraphicItem(createEngineState(), 'lower-third'));
    expect(hidden.calls.filter((c) => c.method === 'fillText')).toEqual([]);
  });

  it('draws a lower-third with both lines', () => {
    const state = visibleState((s) => {
      let next = addGraphicItem(s, 'lower-third', {
        line1: 'Marcus Cole',
        line2: 'Lead Anchor',
      } as never);
      next = setGraphicItemVisible(next, next.items[0].id, true, 100000);
      return next;
    });
    const texts = fillTexts(drawCalls(state).calls);
    expect(texts).toContain('Marcus Cole');
    expect(texts).toContain('Lead Anchor');
  });

  it('draws a breaking banner headline and subhead', () => {
    const state = visibleState((s) => {
      let next = addGraphicItem(s, 'breaking-banner', {
        headline: 'BREAKING: VERDICT REACHED',
        subhead: 'Live from the courthouse',
      } as never);
      return setGraphicItemVisible(next, next.items[0].id, true, 100000);
    });
    const texts = fillTexts(drawCalls(state).calls);
    expect(texts).toContain('BREAKING: VERDICT REACHED');
    expect(texts).toContain('Live from the courthouse');
  });

  it('draws a countdown timer at the running value', () => {
    let state = addGraphicItem(createEngineState(), 'countdown', {
      durationSeconds: 300,
      label: 'Starting Soon',
    } as never);
    state = startCountdown(state, state.items[0].id, 90000);
    // 10s in: 4:50 remaining.
    const texts = fillTexts(drawCalls(state, 100000).calls);
    expect(texts).toContain('4:50');
    expect(texts).toContain('Starting Soon');
  });

  it('draws a scoreboard with team names and scores', () => {
    const state = visibleState((s) => {
      let next = addGraphicItem(s, 'scoreboard', {
        team1: { name: 'HOME', score: 21, color: '#dc2626' },
        team2: { name: 'AWAY', score: 17, color: '#2563eb' },
        period: 'Q4',
        clock: '02:14',
      } as never);
      return setGraphicItemVisible(next, next.items[0].id, true, 100000);
    });
    const texts = fillTexts(drawCalls(state).calls);
    expect(texts).toContain('HOME');
    expect(texts).toContain('AWAY');
    expect(texts).toContain('21');
    expect(texts).toContain('17');
    expect(texts).toContain('Q4');
    expect(texts).toContain('02:14');
  });

  it('advances a ticker and scrolls it across frames', () => {
    const state = visibleState((s) => {
      let next = addGraphicItem(s, 'ticker', {
        items: ['First story', 'Second story'],
        label: 'NEWS',
      } as never);
      return setGraphicItemVisible(next, next.items[0].id, true, 100000);
    });
    const { ctx, calls } = createStub2DContext();
    const runtime = createGraphicsRuntime();
    drawEngineGraphics(ctx, state, runtime, 1920, 1080, NO_IMAGE, NO_VIDEO, 100000);
    const firstOffset = runtime.tickerX[state.items[0].id];
    expect(firstOffset).toBeLessThan(1920);
    drawEngineGraphics(ctx, state, runtime, 1920, 1080, NO_IMAGE, NO_VIDEO, 100016);
    expect(runtime.tickerX[state.items[0].id]).toBeLessThan(firstOffset);
    expect(fillTexts(calls)).toContain('First story  •  Second story');
  });

  it('draws a comment inside its window and hides it after expiry', () => {
    let state = addGraphicItem(createEngineState(), 'comment', {
      author: 'Viewer42',
      text: 'Great coverage!',
      durationSeconds: 10,
    } as never);
    state = setGraphicItemVisible(state, state.items[0].id, true, 100000);
    expect(fillTexts(drawCalls(state, 105000).calls)).toContain('Great coverage!');
    expect(fillTexts(drawCalls(state, 111000).calls)).not.toContain('Great coverage!');
  });

  it('draws a stinger only while its sweep is in flight', () => {
    let state = addGraphicItem(createEngineState(), 'stinger', {
      text: 'WTP NEWS',
      durationMs: 1000,
    } as never);
    state = triggerStinger(state, state.items[0].id, 100000);
    expect(fillTexts(drawCalls(state, 100500).calls)).toContain('WTP NEWS');
    expect(fillTexts(drawCalls(state, 102000).calls)).not.toContain('WTP NEWS');
  });

  it('draws logo and PNG image items when their source is ready', () => {
    const img = makeReadyImage(200, 100);
    const resolve = () => img;
    let state = addGraphicItem(createEngineState(), 'logo', { imageUrl: 'logo.png' } as never);
    state = setGraphicItemVisible(state, state.items[0].id, true, 100000);
    state = addGraphicItem(state, 'image', { imageUrl: 'bug.png', scale: 0.5 } as never);
    state = setGraphicItemVisible(state, state.items[1].id, true, 100000);
    const { ctx, calls } = createStub2DContext();
    drawEngineGraphics(ctx, state, createGraphicsRuntime(), 1920, 1080, resolve, NO_VIDEO, 100000);
    const draws = calls.filter((c) => c.method === 'drawImage');
    expect(draws.length).toBe(2);
  });

  it('respects z-order: later items draw after earlier ones', () => {
    let state = addGraphicItem(createEngineState(), 'lower-third', { line1: 'First' } as never);
    state = setGraphicItemVisible(state, state.items[0].id, true, 100000);
    state = addGraphicItem(state, 'lower-third', { line1: 'Second' } as never);
    state = setGraphicItemVisible(state, state.items[1].id, true, 100000);
    const texts = fillTexts(drawCalls(state).calls);
    expect(texts.indexOf('First')).toBeLessThan(texts.indexOf('Second'));
  });
});

describe('applyChromaKeyToImageData', () => {
  it('removes key-coloured pixels and fades the blend band', () => {
    // 3 pixels: pure green (key), near-green (blend band), red (kept).
    const data = new Uint8ClampedArray([
      0, 255, 0, 255,
      0, 200, 0, 255,
      255, 0, 0, 255,
    ]);
    applyChromaKeyToImageData(data, '#00ff00', 0.1, 0.1);
    expect(data[3]).toBe(0);
    expect(data[7]).toBeGreaterThan(0);
    expect(data[7]).toBeLessThan(255);
    expect(data[11]).toBe(255);
  });

  it('accepts shorthand hex key colours', () => {
    const data = new Uint8ClampedArray([0, 255, 0, 255]);
    applyChromaKeyToImageData(data, '#0f0', 0.1, 0.1);
    expect(data[3]).toBe(0);
  });
});
