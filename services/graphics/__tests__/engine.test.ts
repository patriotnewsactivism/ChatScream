/**
 * Engine tests (Assembly Bible Phase 3, item 12): create/edit/save/reuse
 * of graphic items and branding kits, plus countdown / stinger / comment
 * runtime math and defensive deserialization.
 */
import { describe, it, expect } from 'vitest';
import {
  addGraphicItem,
  applyKit,
  applyKitById,
  countdownRemaining,
  createEngineState,
  createGraphicItem,
  deserializeEngineState,
  duplicateGraphicItem,
  formatCountdown,
  isCommentActive,
  moveGraphicItem,
  removeCustomKit,
  removeGraphicItem,
  saveCustomKit,
  serializeEngineState,
  setGraphicItemVisible,
  startCountdown,
  stingerProgress,
  stopCountdown,
  triggerStinger,
  updateGraphicItem,
} from '../engine';
import { BUILTIN_KITS } from '../kits';
import type { CountdownItem } from '../types';

describe('createGraphicItem', () => {
  it('creates a lower-third with defaults', () => {
    const item = createGraphicItem('lower-third', 0);
    expect(item.kind).toBe('lower-third');
    expect(item.visible).toBe(false);
    expect(item.zIndex).toBe(0);
    expect(item.id).toBeTruthy();
    if (item.kind === 'lower-third') {
      expect(item.line1).toBe('');
    }
  });

  it('creates one of every kind with a unique id', () => {
    const kinds = [
      'lower-third',
      'breaking-banner',
      'ticker',
      'logo',
      'countdown',
      'scoreboard',
      'comment',
      'image',
      'stinger',
      'chroma-key',
    ] as const;
    const items = kinds.map((kind, i) => createGraphicItem(kind, i));
    const ids = new Set(items.map((i) => i.id));
    expect(ids.size).toBe(kinds.length);
  });

  it('throws on an unknown kind', () => {
    expect(() => createGraphicItem('nope' as never)).toThrow();
  });
});

describe('item CRUD', () => {
  it('adds, updates, moves, duplicates and removes items', () => {
    let state = createEngineState();
    state = addGraphicItem(state, 'lower-third', { name: 'Host L3' });
    state = addGraphicItem(state, 'ticker', { name: 'Ticker' });
    state = addGraphicItem(state, 'logo', { name: 'Logo' });
    expect(state.items).toHaveLength(3);
    expect(state.items.map((i) => i.zIndex)).toEqual([0, 1, 2]);

    const l3 = state.items[0];
    state = updateGraphicItem(state, l3.id, { name: 'Host L3 v2' });
    expect(state.items[0].name).toBe('Host L3 v2');
    // Unknown id leaves the state untouched (same reference).
    expect(updateGraphicItem(state, 'missing', { name: 'x' })).toBe(state);

    // Move the first item up: it swaps with the ticker.
    state = moveGraphicItem(state, l3.id, 'up');
    expect(state.items[1].id).toBe(l3.id);
    expect(state.items.map((i) => i.zIndex)).toEqual([0, 1, 2]);
    // Moving the top item up is a no-op.
    expect(moveGraphicItem(state, state.items[2].id, 'up')).toBe(state);

    const before = state.items.length;
    state = duplicateGraphicItem(state, l3.id);
    expect(state.items).toHaveLength(before + 1);
    const copy = state.items.find((i) => i.name === 'Host L3 v2 (copy)');
    expect(copy).toBeDefined();
    expect(copy?.visible).toBe(false);
    expect(copy?.id).not.toBe(l3.id);

    state = removeGraphicItem(state, l3.id);
    expect(state.items.some((i) => i.id === l3.id)).toBe(false);
    expect(state.items.map((i) => i.zIndex)).toEqual([0, 1, 2]);
    expect(removeGraphicItem(state, 'missing')).toBe(state);
  });

  it('visibility stamps shownAt so in-animations can run', () => {
    let state = addGraphicItem(createEngineState(), 'lower-third');
    const id = state.items[0].id;
    state = setGraphicItemVisible(state, id, true, 123456789);
    expect(state.items[0].visible).toBe(true);
    expect(state.items[0].shownAt).toBe(123456789);
    state = setGraphicItemVisible(state, id, false, 123456799);
    expect(state.items[0].visible).toBe(false);
    expect(state.items[0].shownAt).toBeNull();
  });
});

describe('countdown math', () => {
  function countdown(overrides: Partial<CountdownItem> = {}): CountdownItem {
    return createGraphicItem('countdown', 0, overrides) as CountdownItem;
  }

  it('idle timer shows its full duration', () => {
    expect(countdownRemaining(countdown({ durationSeconds: 300 }), 1000)).toBe(300);
  });

  it('counts down from start and holds at zero', () => {
    const item = countdown({ durationSeconds: 60, running: true, startedAt: 1000 });
    expect(countdownRemaining(item, 31000)).toBe(30);
    expect(countdownRemaining(item, 70000)).toBe(0);
  });

  it('count-up holds at the duration', () => {
    const item = countdown({
      mode: 'countup',
      durationSeconds: 60,
      running: true,
      startedAt: 1000,
    });
    expect(countdownRemaining(item, 16000)).toBe(15);
    expect(countdownRemaining(item, 70000)).toBe(60);
  });

  it('start/stop flip the running flag', () => {
    let state = addGraphicItem(createEngineState(), 'countdown');
    const id = state.items[0].id;
    state = startCountdown(state, id, 5000);
    const started = state.items[0] as CountdownItem;
    expect(started.running).toBe(true);
    expect(started.startedAt).toBe(5000);
    expect(started.visible).toBe(true);
    state = stopCountdown(state, id);
    expect((state.items[0] as CountdownItem).running).toBe(false);
    // startCountdown on a non-countdown item is a no-op.
    state = addGraphicItem(state, 'ticker');
    expect(startCountdown(state, state.items[1].id)).toBe(state);
  });

  it('formats M:SS and H:MM:SS', () => {
    expect(formatCountdown(90)).toBe('1:30');
    expect(formatCountdown(5)).toBe('0:05');
    expect(formatCountdown(3661)).toBe('1:01:01');
    expect(formatCountdown(-10)).toBe('0:00');
  });
});

describe('stinger and comment windows', () => {
  it('stinger progress runs 0..1 then expires', () => {
    let state = addGraphicItem(createEngineState(), 'stinger', { durationMs: 1000 });
    const id = state.items[0].id;
    state = triggerStinger(state, id, 10000);
    const item = state.items[0];
    expect(item.kind).toBe('stinger');
    if (item.kind !== 'stinger') return;
    expect(stingerProgress(item, 10000)).toBe(0);
    expect(stingerProgress(item, 10500)).toBe(0.5);
    expect(stingerProgress(item, 11000)).toBe(1);
    expect(stingerProgress(item, 11001)).toBeNull();
  });

  it('comments are active only inside their window', () => {
    let state = addGraphicItem(createEngineState(), 'comment', {
      durationSeconds: 10,
      text: 'Great show!',
    });
    const id = state.items[0].id;
    state = setGraphicItemVisible(state, id, true, 1000);
    const item = state.items[0];
    expect(item.kind).toBe('comment');
    if (item.kind !== 'comment') return;
    expect(isCommentActive(item, 5000)).toBe(true);
    expect(isCommentActive(item, 11000)).toBe(true);
    expect(isCommentActive(item, 11001)).toBe(false);
  });
});

describe('branding kits', () => {
  it('applying a kit re-skins items and marks it active', () => {
    let state = createEngineState();
    state = addGraphicItem(state, 'lower-third', { name: 'L3' });
    state = addGraphicItem(state, 'ticker', { name: 'Ticker' });
    state = addGraphicItem(state, 'breaking-banner', { name: 'Banner' });
    const kit = BUILTIN_KITS[0];
    state = applyKit(state, kit);
    expect(state.activeKitId).toBe(kit.id);
    const l3 = state.items[0];
    expect(l3.fontFamily).toBe(kit.fontFamily);
    expect(l3.accentColor).toBe(kit.accentColor);
    expect(l3.primaryColor).toBe(kit.lowerThirdBg);
    expect(state.items[1].primaryColor).toBe(kit.tickerBg);
    expect(state.items[2].primaryColor).toBe(kit.bannerBg);
  });

  it('applyKitById ignores unknown ids', () => {
    const state = createEngineState();
    expect(applyKitById(state, 'kit-nope')).toBe(state);
    expect(applyKitById(state, 'kit-sports').activeKitId).toBe('kit-sports');
  });

  it('custom kits save, replace and delete', () => {
    let state = createEngineState();
    const kit = {
      ...BUILTIN_KITS[0],
      id: 'kit-custom-1',
      name: 'Election Night',
      builtin: false,
    };
    state = saveCustomKit(state, kit);
    expect(state.kits).toHaveLength(1);
    state = saveCustomKit(state, { ...kit, name: 'Election Night v2' });
    expect(state.kits).toHaveLength(1);
    expect(state.kits[0].name).toBe('Election Night v2');
    state = applyKitById(state, 'kit-custom-1');
    expect(state.activeKitId).toBe('kit-custom-1');
    state = removeCustomKit(state, 'kit-custom-1');
    expect(state.kits).toHaveLength(0);
    expect(state.activeKitId).toBeNull();
    // Deleting a missing kit is a no-op.
    expect(removeCustomKit(state, 'kit-custom-1')).toBe(state);
  });
});

describe('serialization', () => {
  it('round-trips through JSON', () => {
    let state = createEngineState();
    state = addGraphicItem(state, 'lower-third', { name: 'L3' });
    state = addGraphicItem(state, 'countdown', { name: 'Timer' });
    const { state: restored, errors } = deserializeEngineState(serializeEngineState(state));
    expect(errors).toEqual([]);
    expect(restored.items).toHaveLength(2);
    expect(restored.items[0].name).toBe('L3');
  });

  it('drops unknown kinds and malformed entries instead of crashing', () => {
    const raw = JSON.stringify({
      version: 1,
      items: [
        { id: 'a', kind: 'lower-third', name: 'Good' },
        { id: 'b', kind: 'hologram', name: 'Bad kind' },
        { kind: 'ticker' },
        'not-an-item',
      ],
      kits: [{ id: 'k1', name: 'Kit' }, 'bad-kit'],
      activeKitId: 'k1',
    });
    const { state, errors } = deserializeEngineState(raw);
    expect(state.items).toHaveLength(1);
    expect(state.items[0].id).toBe('a');
    expect(state.kits).toHaveLength(1);
    expect(errors.length).toBeGreaterThanOrEqual(3);
  });

  it('handles invalid JSON and non-objects', () => {
    expect(deserializeEngineState('not json').state.items).toEqual([]);
    expect(deserializeEngineState('[]').state.items).toEqual([]);
    expect(deserializeEngineState('null').errors.length).toBeGreaterThan(0);
  });
});
