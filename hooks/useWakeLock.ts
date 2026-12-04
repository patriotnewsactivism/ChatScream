import { useEffect, useState } from 'react';

/**
 * Screen Wake Lock for the studio.
 *
 * Assembly Bible Phase 2, item 7. While `active` (a live broadcast or a
 * local recording), keeps the Android / laptop screen awake so the
 * director's phone does not sleep mid-stream. The lock is released
 * automatically by the OS when the tab is hidden and re-requested when
 * it becomes visible again — that re-acquire is the part most
 * implementations forget.
 *
 * Guarded throughout: browsers without `navigator.wakeLock` (older
 * Safari, Firefox) simply report `supported: false` and nothing breaks.
 */

interface WakeLockSentinelLike {
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

export interface WakeLockState {
  /** False on browsers without the API (or where it is unavailable). */
  supported: boolean;
  /** True while a lock is currently held. */
  active: boolean;
  /** Last request failure, if any (e.g. permission denied). */
  error: string | null;
}

export const useWakeLock = (shouldLock: boolean): WakeLockState => {
  const [supported] = useState<boolean>(
    () => typeof navigator !== 'undefined' && 'wakeLock' in navigator,
  );
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!supported || !shouldLock) {
      setActive(false);
      return;
    }
    let sentinel: WakeLockSentinelLike | null = null;
    let cancelled = false;

    const acquire = async () => {
      try {
        const lock = (await (navigator as Navigator & {
          wakeLock: { request(type: 'screen'): Promise<WakeLockSentinelLike> };
        }).wakeLock.request('screen')) as WakeLockSentinelLike;
        if (cancelled) {
          await lock.release().catch(() => {});
          return;
        }
        sentinel = lock;
        setActive(true);
        setError(null);
        lock.addEventListener('release', () => {
          if (!cancelled) setActive(false);
        });
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Wake lock request failed');
        }
      }
    };

    // The OS releases the lock when the tab hides; re-acquire on return.
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !sentinel) {
        void acquire();
      }
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (sentinel) {
        void sentinel.release().catch(() => {});
        sentinel = null;
      }
      setActive(false);
    };
  }, [supported, shouldLock]);

  return { supported, active, error };
};
