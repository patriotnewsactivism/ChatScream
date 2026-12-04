import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import React from 'react';
import {
  DIRECTOR_ENABLED_STORAGE_KEY,
  DIRECTOR_LOCKED_STORAGE_KEY,
  DIRECTOR_TAP_MODE_STORAGE_KEY,
  DIRECTOR_TRANSITION_STORAGE_KEY,
  useDirectorMode,
  type UseDirectorModeResult,
} from '../useDirectorMode';

const Harness: React.FC<{ onReady: (value: UseDirectorModeResult) => void }> = ({ onReady }) => {
  const state = useDirectorMode();
  onReady(state);
  return null;
};

describe('useDirectorMode', () => {
  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', {
      writable: true,
      configurable: true,
      value: 844,
    });
  });

  afterEach(() => {
    cleanup();
  });

  const renderHook = () => {
    let latest: UseDirectorModeResult | null = null;
    render(<Harness onReady={(value) => (latest = value)} />);
    return () => latest as unknown as UseDirectorModeResult;
  };

  it('starts disabled, unlocked, preview-first, cut, portrait', () => {
    const get = renderHook();
    const state = get();
    expect(state.enabled).toBe(false);
    expect(state.locked).toBe(false);
    expect(state.tapMode).toBe('preview-first');
    expect(state.transition).toBe('cut');
    expect(state.previewSceneId).toBeNull();
    expect(state.orientation).toBe('portrait');
    expect(state.isLandscape).toBe(false);
  });

  it('toggles enabled and persists it', () => {
    const get = renderHook();
    act(() => {
      get().setEnabled(true);
    });
    expect(get().enabled).toBe(true);
    expect(localStorage.getItem(DIRECTOR_ENABLED_STORAGE_KEY)).toBe('1');

    act(() => {
      get().toggleEnabled();
    });
    expect(get().enabled).toBe(false);
    expect(localStorage.getItem(DIRECTOR_ENABLED_STORAGE_KEY)).toBe('0');
  });

  it('locks and unlocks, persisting the lock', () => {
    const get = renderHook();
    act(() => {
      get().lock();
    });
    expect(get().locked).toBe(true);
    expect(localStorage.getItem(DIRECTOR_LOCKED_STORAGE_KEY)).toBe('1');

    act(() => {
      get().unlock();
    });
    expect(get().locked).toBe(false);
    expect(localStorage.getItem(DIRECTOR_LOCKED_STORAGE_KEY)).toBe('0');
  });

  it('tracks preview scene, tap mode and transition', () => {
    const get = renderHook();
    act(() => {
      get().setPreviewSceneId('scene-brb');
      get().setTapMode('direct-take');
      get().setTransition('mix');
    });
    expect(get().previewSceneId).toBe('scene-brb');
    expect(get().tapMode).toBe('direct-take');
    expect(get().transition).toBe('mix');
    expect(localStorage.getItem(DIRECTOR_TAP_MODE_STORAGE_KEY)).toBe('direct-take');
    expect(localStorage.getItem(DIRECTOR_TRANSITION_STORAGE_KEY)).toBe('mix');
    // Preview selection is session-only and must not persist.
    expect(localStorage.getItem('chatscream.director.preview.v1')).toBeNull();
  });

  it('restores persisted enabled/locked state on mount', () => {
    localStorage.setItem(DIRECTOR_ENABLED_STORAGE_KEY, '1');
    localStorage.setItem(DIRECTOR_LOCKED_STORAGE_KEY, '1');
    const get = renderHook();
    expect(get().enabled).toBe(true);
    expect(get().locked).toBe(true);
  });

  it('falls back to safe defaults on corrupt stored values', () => {
    localStorage.setItem(DIRECTOR_ENABLED_STORAGE_KEY, 'maybe');
    localStorage.setItem(DIRECTOR_TAP_MODE_STORAGE_KEY, 'banana');
    localStorage.setItem(DIRECTOR_TRANSITION_STORAGE_KEY, 'wipe');
    const get = renderHook();
    expect(get().enabled).toBe(false);
    expect(get().tapMode).toBe('preview-first');
    expect(get().transition).toBe('cut');
  });

  it('updates orientation on resize', () => {
    const get = renderHook();
    expect(get().orientation).toBe('portrait');

    act(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 844 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 390 });
      window.dispatchEvent(new Event('resize'));
    });

    expect(get().orientation).toBe('landscape');
    expect(get().isLandscape).toBe(true);
  });
});
