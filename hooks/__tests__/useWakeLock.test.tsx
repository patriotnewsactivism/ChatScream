import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useWakeLock } from '../useWakeLock';

describe('useWakeLock', () => {
  const originalWakeLock = (navigator as unknown as { wakeLock?: unknown }).wakeLock;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (originalWakeLock === undefined) {
      delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
    } else {
      (navigator as unknown as { wakeLock?: unknown }).wakeLock = originalWakeLock;
    }
  });

  it('reports unsupported when the API is missing and never throws', () => {
    delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
    const { result } = renderHook(() => useWakeLock(true));
    expect(result.current.supported).toBe(false);
    expect(result.current.active).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('requests a screen lock while active and releases on unmount', async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const sentinel = {
      release,
      addEventListener: vi.fn(),
    };
    const request = vi.fn().mockResolvedValue(sentinel);
    (navigator as unknown as { wakeLock: unknown }).wakeLock = { request };

    const { result, unmount } = renderHook(() => useWakeLock(true));
    await act(async () => {});
    expect(request).toHaveBeenCalledWith('screen');
    expect(request).toHaveBeenCalledTimes(1);
    expect(result.current.supported).toBe(true);
    expect(result.current.active).toBe(true);

    unmount();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('does not request a lock while inactive, and requests when it becomes active', async () => {
    const request = vi.fn().mockResolvedValue({
      release: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
    });
    (navigator as unknown as { wakeLock: unknown }).wakeLock = { request };

    const { rerender } = renderHook(({ active }: { active: boolean }) => useWakeLock(active), {
      initialProps: { active: false },
    });
    await act(async () => {});
    expect(request).not.toHaveBeenCalled();

    rerender({ active: true });
    await act(async () => {});
    expect(request).toHaveBeenCalledWith('screen');
  });

  it('surfaces a request failure as an error, not a crash', async () => {
    const request = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    (navigator as unknown as { wakeLock: unknown }).wakeLock = { request };

    const { result } = renderHook(() => useWakeLock(true));
    await act(async () => {});
    expect(result.current.supported).toBe(true);
    expect(result.current.active).toBe(false);
    expect(result.current.error).toBe('NotAllowedError');
  });
});
