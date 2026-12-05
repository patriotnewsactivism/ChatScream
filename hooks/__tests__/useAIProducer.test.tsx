import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAIProducer, type UseAIProducerOptions } from '../useAIProducer';
import type { AIProducerInputs } from '../../services/aiProducer/engine';
import { defaultAIProducerSettings } from '../../services/aiProducer/settings';
import type { Scene } from '../../types';

const scene = (id: string, name: string, deviceIds: string[] = []): Scene =>
  ({
    id,
    name,
    transition: { type: 'cut', duration: 0, easing: 'linear' },
    sources: deviceIds.map((deviceId, i) => ({
      id: `src-${id}-${i}`,
      type: 'camera',
      deviceId,
      x: 0,
      y: 0,
      width: 1280,
      height: 720,
      zIndex: 1,
      opacity: 1,
      isVisible: true,
    })),
    createdAt: '',
    updatedAt: '',
  }) as Scene;

const inputs = (overrides: Partial<AIProducerInputs> = {}): AIProducerInputs => ({
  isLive: true,
  scenes: [
    scene('camera-only', 'Camera Only', ['host-mic']),
    scene('guest-cam', 'Guest Cam', ['guest-1']),
  ],
  activeSceneId: 'camera-only',
  activeSpeakers: ['guest-1'],
  secondsSinceCut: 10,
  audioLevels: { mic: 0.5, screen: 0, music: 0.4, video: 0, master: 0.6 },
  chatMessages: [],
  rundown: null,
  captionActive: true,
  captionText: 'hello',
  secondsSinceCaption: 1,
  ...overrides,
});

const settingsWithOnAir = () => {
  const settings = defaultAIProducerSettings();
  settings.capabilities.director.permissions = ['suggest', 'on-air'];
  return settings;
};

describe('useAIProducer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('evaluates on mount and surfaces the sensitive cut in the approval queue', () => {
    const switchScene = vi.fn(() => true);
    const { result } = renderHook(() =>
      useAIProducer({
        inputs: inputs(),
        executors: { 'director.switch-scene': switchScene },
        initialSettings: settingsWithOnAir(),
        persistSettings: false,
      } satisfies UseAIProducerOptions),
    );
    act(() => {
      vi.runOnlyPendingTimers();
    });
    expect(result.current.suggestions).toHaveLength(1);
    expect(result.current.suggestions[0].actionId).toBe('director.switch-scene');
    expect(result.current.approvals).toHaveLength(1);
    expect(result.current.providerAvailable).toBe(false);
    expect(switchScene).not.toHaveBeenCalled();
  });

  it('approving through the hook executes the queued action once', () => {
    const switchScene = vi.fn(() => true);
    const { result } = renderHook(() =>
      useAIProducer({
        inputs: inputs(),
        executors: { 'director.switch-scene': switchScene },
        initialSettings: settingsWithOnAir(),
        persistSettings: false,
      }),
    );
    const suggestionId = result.current.suggestions[0].id;
    let ok = false;
    act(() => {
      ok = result.current.approve(suggestionId);
    });
    expect(ok).toBe(true);
    expect(switchScene).toHaveBeenCalledTimes(1);
    expect(result.current.suggestions[0].status).toBe('executed');
  });

  it('disabling a capability stops new suggestions for it', () => {
    const { result } = renderHook(() =>
      useAIProducer({
        inputs: inputs(),
        initialSettings: settingsWithOnAir(),
        persistSettings: false,
      }),
    );
    expect(result.current.suggestions).toHaveLength(1);
    act(() => {
      result.current.updateCapability('director', { enabled: false });
    });
    // Cooldown would suppress a repeat anyway; advance past it and re-evaluate.
    act(() => {
      vi.advanceTimersByTime(60_000);
      result.current.evaluateNow();
    });
    expect(result.current.suggestions).toHaveLength(1);
  });

  it('reports the provider as unavailable with no provider configured', () => {
    const { result } = renderHook(() =>
      useAIProducer({ inputs: inputs(), persistSettings: false }),
    );
    expect(result.current.provider.id).toBe('none');
    expect(result.current.providerAvailable).toBe(false);
  });
});
