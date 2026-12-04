/**
 * useStreamQuality — wires measured signals into the production engine
 * (Assembly Bible Phase 1, item 5).
 *
 * Every tick (default 3 s, aligned with the ResourceGuard snapshot) the
 * hook asks the caller for one QualitySignals reading — upload throughput
 * (relay stats), encoder performance (renderer stats), dropped frames,
 * queue depth and device pressure (ResourceGuard) — and runs it through
 * the StreamQualityController. When the controller decides a change, the
 * hook hands it to `onApply`, which owns the engine side: the renderer
 * profile (canvas resize, same output stream) and the encoder bitrate
 * (controlled MediaRecorder restart, session preserved).
 *
 * `onApply` returns whether the change was fully applied. The encoder
 * restart can legitimately defer — e.g. the relay socket is down mid
 * reconnect — so a change that returns false is kept as pending and
 * retried on the next tick instead of being silently dropped. A profile
 * change is never re-decided while one is pending.
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import {
  StreamQualityController,
} from '../services/streamQuality';
import type {
  QualityChange,
  QualityProfile,
  QualityProfileId,
  QualitySignals,
} from '../services/streamQuality';

export interface UseStreamQualityOptions {
  /** Only evaluate while a broadcast is live. */
  enabled: boolean;
  initialProfile?: QualityProfileId;
  /** Evaluation interval, ms. */
  tickMs?: number;
  /** Fresh measured signals; called once per tick. */
  getSignals: () => QualitySignals;
  /**
   * Apply a decided change to the production engine. Return true when
   * fully applied (renderer + encoder); false defers it to the next tick.
   */
  onApply: (change: QualityChange) => boolean;
}

export interface StreamQualityState {
  profile: QualityProfile;
  lastChange: QualityChange | null;
  /** True while a decided change is waiting on a deferred apply. */
  applyPending: boolean;
  /** Director override: applies immediately, bypassing hysteresis. */
  setManual: (profileId: QualityProfileId) => void;
}

export function useStreamQuality(options: UseStreamQualityOptions): StreamQualityState {
  const { enabled, initialProfile, tickMs = 3000 } = options;
  const controllerRef = useRef<StreamQualityController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new StreamQualityController({ initialProfile });
  }
  const [profile, setProfile] = useState<QualityProfile>(controllerRef.current.current);
  const [lastChange, setLastChange] = useState<QualityChange | null>(null);
  const [applyPending, setApplyPending] = useState(false);
  const pendingRef = useRef<QualityChange | null>(null);

  // Latest callbacks in refs: the interval is keyed only on enabled/tickMs
  // so a re-render never resets the evaluation cadence.
  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  const applyChange = useCallback((change: QualityChange): boolean => {
    const applied = callbacksRef.current.onApply(change);
    if (applied) {
      pendingRef.current = null;
      setApplyPending(false);
    } else {
      pendingRef.current = change;
      setApplyPending(true);
    }
    return applied;
  }, []);

  const publish = useCallback(
    (change: QualityChange) => {
      setProfile(change.profile);
      setLastChange(change);
      applyChange(change);
    },
    [applyChange],
  );

  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => {
      // Retry a deferred apply before deciding anything new.
      if (pendingRef.current) {
        applyChange(pendingRef.current);
        if (pendingRef.current) return;
      }
      const controller = controllerRef.current;
      if (!controller) return;
      const change = controller.evaluate(callbacksRef.current.getSignals());
      if (change) publish(change);
    }, tickMs);
    return () => window.clearInterval(id);
  }, [enabled, tickMs, applyChange, publish]);

  const setManual = useCallback(
    (profileId: QualityProfileId) => {
      const controller = controllerRef.current;
      if (!controller) return;
      // Manual override uses the freshest signals for its reason text.
      const change = controller.setProfile(profileId, callbacksRef.current.getSignals());
      if (change) publish(change);
    },
    [publish],
  );

  return {
    profile,
    lastChange,
    applyPending,
    setManual,
  };
}
