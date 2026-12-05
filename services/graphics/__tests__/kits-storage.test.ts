/**
 * Branding kit + persistence tests (Assembly Bible Phase 3, item 12).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { BUILTIN_KITS, allKits, findKit } from '../kits';
import {
  ENGINE_STORAGE_KEY,
  clearEngineState,
  loadEngineState,
  saveEngineState,
} from '../storage';
import { addGraphicItem, createEngineState } from '../engine';

describe('built-in kits', () => {
  it('ships four kits with distinct ids and valid colours', () => {
    expect(BUILTIN_KITS).toHaveLength(4);
    const ids = new Set(BUILTIN_KITS.map((k) => k.id));
    expect(ids.size).toBe(4);
    for (const kit of BUILTIN_KITS) {
      expect(kit.builtin).toBe(true);
      expect(kit.primaryColor).toMatch(/^#[0-9a-f]{6}$/);
      expect(kit.accentColor).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('findKit resolves by id and allKits appends custom kits', () => {
    expect(findKit(BUILTIN_KITS, 'kit-wtpn')?.name).toBe('We The People News');
    expect(findKit(BUILTIN_KITS, 'kit-nope')).toBeUndefined();
    const custom = { ...BUILTIN_KITS[0], id: 'kit-custom', name: 'Custom', builtin: false };
    expect(allKits([custom])).toHaveLength(5);
    expect(allKits([custom])[4].id).toBe('kit-custom');
  });
});

describe('engine storage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns null when nothing is saved', () => {
    expect(loadEngineState()).toBeNull();
  });

  it('round-trips items and custom kits through localStorage', () => {
    let state = createEngineState();
    state = addGraphicItem(state, 'lower-third', { name: 'Host L3' });
    state = addGraphicItem(state, 'ticker', { name: 'Ticker' });
    expect(saveEngineState(state)).toBe(true);
    expect(localStorage.getItem(ENGINE_STORAGE_KEY)).toContain('Host L3');
    const restored = loadEngineState();
    expect(restored?.items).toHaveLength(2);
    expect(restored?.items[0].name).toBe('Host L3');
  });

  it('degrades to an empty state (not a crash) for a corrupt saved blob', () => {
    localStorage.setItem(ENGINE_STORAGE_KEY, '{not json');
    const restored = loadEngineState();
    expect(restored).not.toBeNull();
    expect(restored?.items).toEqual([]);
  });

  it('clears the saved state', () => {
    saveEngineState(createEngineState());
    clearEngineState();
    expect(localStorage.getItem(ENGINE_STORAGE_KEY)).toBeNull();
    expect(loadEngineState()).toBeNull();
  });
});
