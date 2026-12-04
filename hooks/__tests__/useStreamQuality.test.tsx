import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useStreamQuality } from '../useStreamQuality';
import type { QualitySignals } from '../../services/streamQuality';

const goodSignals = (overrides: Partial<QualitySignals> = {}): QualitySignals => ({
  throughputKbps: 12_000,
  encoderFrameMs: 5,
  droppedFrames: 0,
  queueBytes: 0,
  droppedChunksDelta: 0,
  memoryPressure: 0.2,
  level: 'green',
  fps: 60,
  ...overrides,
});

describe('useStreamQuality (item 5 wiring)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const render = (opts: {
    enabled?: boolean;
    initialProfile?: 'emergency' | 'low' | 'mobile' | 'professional' | 'high';
    signals?: QualitySignals;
    onApply?: (change: any) => boolean;
  } = {}) => {
    let signals = opts.signals ?? goodSignals();
    const onApply = opts.onApply ?? vi.fn(() => true);
    const hook = renderHook(() =>
      useStreamQuality({
        enabled: opts.enabled ?? true,
        initialProfile: opts.initialProfile ?? 'professional',
        tickMs: 3000,
        getSignals: () => signals,
        onApply,
      }),
    );
    return {
      hook,
      onApply: onApply as any,
      setSignals: (next: QualitySignals) => {
        signals = next;
      },
      tick: (n = 1) => {
        act(() => {
          for (let i = 0; i < n; i++) vi.advanceTimersByTime(3000);
        });
      },
    };
  };

  it('drives a step-down from guard/network signals to the engine apply callback', () => {
    const { hook, onApply, setSignals, tick } = render();
    expect(hook.result.current.profile.id).toBe('professional');

    // Upload collapses below what Professional needs.
    setSignals(goodSignals({ throughputKbps: 3000 }));
    tick(1);
    expect(onApply).not.toHaveBeenCalled(); // 1st confirmation: hold

    tick(1);
    expect(onApply).toHaveBeenCalledTimes(1);
    const change = onApply.mock.calls[0][0];
    expect(change).toMatchObject({
      direction: 'down',
      signal: 'throughput',
      profile: { id: 'mobile' },
    });
    expect(hook.result.current.profile.id).toBe('mobile');
    expect(hook.result.current.lastChange?.reason).toMatch(/kbps/);
  });

  it('steps down on device pressure from the ResourceGuard snapshot', () => {
    const { hook, onApply, setSignals, tick } = render();
    setSignals(goodSignals({ level: 'red' }));
    tick(2);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toMatchObject({
      signal: 'device-pressure',
      profile: { id: 'emergency' },
    });
    expect(hook.result.current.profile.id).toBe('emergency');
  });

  it('does not flap: no step-up inside the dwell after a step-down', () => {
    const { hook, onApply, setSignals, tick } = render();
    setSignals(goodSignals({ throughputKbps: 3000 }));
    tick(2); // down to Mobile
    expect(hook.result.current.profile.id).toBe('mobile');

    setSignals(goodSignals());
    tick(3); // 9 s of good signals, still inside the 30 s dwell
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(hook.result.current.profile.id).toBe('mobile');
  });

  it('steps back up once recovered and the dwell has passed', () => {
    const { hook, onApply, setSignals, tick } = render();
    setSignals(goodSignals({ throughputKbps: 3000 }));
    tick(2);
    expect(hook.result.current.profile.id).toBe('mobile');

    setSignals(goodSignals());
    act(() => {
      vi.advanceTimersByTime(31_000);
    });
    tick(1);
    expect(onApply).toHaveBeenCalledTimes(2);
    expect(onApply.mock.calls[1][0]).toMatchObject({
      direction: 'up',
      signal: 'recovered',
      profile: { id: 'professional' },
    });
    expect(hook.result.current.profile.id).toBe('professional');
  });

  it('retries a deferred apply on the next tick instead of dropping the change', () => {
    const onApply = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const { hook, setSignals, tick } = render({ onApply });
    setSignals(goodSignals({ throughputKbps: 3000 }));
    tick(2); // decision made; apply deferred
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(hook.result.current.applyPending).toBe(true);
    expect(hook.result.current.profile.id).toBe('mobile');

    tick(1); // retry
    expect(onApply).toHaveBeenCalledTimes(2);
    expect(hook.result.current.applyPending).toBe(false);
    // No second decision was made while the first was pending.
    expect(onApply.mock.calls[1][0].profile.id).toBe('mobile');
  });

  it('applies a manual override immediately', () => {
    const { hook, onApply } = render();
    act(() => {
      hook.result.current.setManual('high');
    });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toMatchObject({
      direction: 'manual',
      signal: 'manual',
      profile: { id: 'high' },
    });
    expect(hook.result.current.profile.id).toBe('high');
  });

  it('does nothing while disabled', () => {
    const { onApply, tick } = render({
      enabled: false,
      signals: goodSignals({ level: 'red' }),
    });
    tick(5);
    expect(onApply).not.toHaveBeenCalled();
  });
});
