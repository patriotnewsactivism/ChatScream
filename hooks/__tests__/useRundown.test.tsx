import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRundown } from '../useRundown';
import { formatDuration, formatRemaining } from '../useRundown';

describe('useRundown', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });

  const renderRundown = () => {
    const switchScene = vi.fn(() => true);
    const hook = renderHook(() => useRundown(switchScene));
    return { ...hook, switchScene };
  };

  it('seeds the spec example rundown on first run', () => {
    const { result } = renderRundown();
    expect(result.current.rundown?.name).toBe('Evening News Rundown');
    expect(result.current.rundown?.segments).toHaveLength(6);
    expect(result.current.status).toBe('idle');
    expect(result.current.problems).toEqual([]);
  });

  it('starts the rundown and switches scenes through the scene system', () => {
    const { result, switchScene } = renderRundown();
    act(() => {
      expect(result.current.start()).toBe(true);
    });
    expect(result.current.status).toBe('running');
    expect(result.current.snapshot.currentSegment?.title).toBe('Opening');
    expect(switchScene).toHaveBeenCalledWith('starting-soon');
  });

  it('director next() jumps a manual segment and switches its scene', () => {
    const { result, switchScene } = renderRundown();
    act(() => {
      result.current.start();
    });
    // Opening is 15s auto; fast-forward past it to the manual Introduction.
    act(() => {
      vi.advanceTimersByTime(16_000);
    });
    expect(result.current.snapshot.currentSegment?.title).toBe('Introduction');
    expect(switchScene).toHaveBeenCalledWith('camera-only');
    act(() => {
      expect(result.current.next()).toBe(true);
    });
    expect(result.current.snapshot.currentSegment?.title).toBe('News report');
  });

  it('interrupt cuts to the emergency scene and resume returns to the show', () => {
    const { result, switchScene } = renderRundown();
    act(() => {
      result.current.start();
    });
    act(() => {
      expect(result.current.interrupt()).toBe(true);
    });
    expect(result.current.status).toBe('interrupted');
    expect(switchScene).toHaveBeenLastCalledWith('brb');
    act(() => {
      expect(result.current.resumeFromInterrupt()).toBe(true);
    });
    expect(result.current.status).toBe('running');
    expect(switchScene).toHaveBeenLastCalledWith('starting-soon');
  });

  it('adds, moves and removes segments, and persists the library', () => {
    const { result } = renderRundown();
    let addedId = '';
    act(() => {
      const added = result.current.addSegment({
        title: 'Weather',
        type: 'package',
        durationSeconds: 45,
        advance: 'auto',
        sceneId: 'camera-only',
      });
      addedId = added?.id ?? '';
    });
    expect(addedId).toBeTruthy();
    expect(result.current.rundown?.segments).toHaveLength(7);
    expect(result.current.rundown?.segments[6].title).toBe('Weather');

    act(() => {
      result.current.moveSegment(addedId, -1);
    });
    expect(result.current.rundown?.segments[5].title).toBe('Weather');

    act(() => {
      result.current.removeSegment(addedId);
    });
    expect(result.current.rundown?.segments).toHaveLength(6);

    const stored = JSON.parse(
      localStorage.getItem('chatscream.rundowns.v1') ?? '[]',
    ) as { name: string }[];
    expect(stored).toHaveLength(1);
    expect(stored[0].name).toBe('Evening News Rundown');
  });

  it('duplicate and delete manage the playlist library', () => {
    const { result } = renderRundown();
    const originalId = result.current.rundown!.id;
    let copyId = '';
    act(() => {
      copyId = result.current.duplicateRundown(originalId)?.id ?? '';
    });
    expect(result.current.rundowns).toHaveLength(2);
    expect(result.current.rundown?.id).toBe(copyId);
    act(() => {
      result.current.deleteRundown(copyId);
    });
    expect(result.current.rundowns).toHaveLength(1);
    expect(result.current.rundown?.id).toBe(originalId);
  });

  it('refuses to start a rundown with an invalid segment', () => {
    const { result } = renderRundown();
    act(() => {
      result.current.createRundown('Broken');
      result.current.addSegment({
        title: 'No clock',
        type: 'custom',
        durationSeconds: null,
        advance: 'auto',
      });
    });
    expect(result.current.problems).toContain(
      'Segment 1 (No clock): auto-advance needs a duration.',
    );
    act(() => {
      expect(result.current.start()).toBe(false);
    });
    expect(result.current.status).toBe('idle');
  });
});

describe('rundown formatting', () => {
  it('formats durations as m:ss', () => {
    expect(formatDuration(15)).toBe('0:15');
    expect(formatDuration(150)).toBe('2:30');
    expect(formatDuration(null)).toBe('—');
  });

  it('formats remaining milliseconds, rounding up to the shown second', () => {
    expect(formatRemaining(14_500)).toBe('0:15');
    expect(formatRemaining(1000)).toBe('0:01');
    expect(formatRemaining(null)).toBe('—');
  });
});
