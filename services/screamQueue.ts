// Chat Screamer director queue (studio side).
//
// The queue sits between a paid scream arriving (WebSocket `scream_alert` /
// `scream_queued`, or a demo fire) and the alert going on air. It gives the
// director three controls the old direct-to-overlay path lacked:
//   - moderation: fraud-flagged or review-mode alerts wait for approve/reject
//   - emergency mute: nothing airs or sounds while muted, even approved alerts
//   - intensity: the tier effects are scaled before airing (see
//     applyAlertIntensity in chatScreamer.ts)
//
// Fraud decisions come from the shared rules in shared/screamFraud.js —
// the same module the server runs, so a local demo and a paid donation are
// judged identically. For paid screams the server's verdict (carried on the
// `scream_queued` payload) is authoritative; the local assessment only runs
// for alerts the server has not already decided (demo fires).
//
// Pure list helpers are exported for unit tests; the React hook owns timers,
// sound, and the currently-airing alert.

import { useCallback, useEffect, useRef, useState } from 'react';
import { assessDonationRisk, screenMessage } from '../shared/screamFraud.js';
import {
  ScreamAlert,
  ScreamSettings,
  applyAlertIntensity,
  calculateScreamDuration,
  playScreamSound,
} from './chatScreamer';
import { getScreamTier } from './stripe';

export type QueuedAlertStatus = 'pending' | 'approved' | 'rejected' | 'aired';

export interface QueuedScreamAlert extends ScreamAlert {
  status: QueuedAlertStatus;
  flags: string[];
  riskScore: number;
  screenedMessage: string;
  queuedAt: number;
  rejectionReason?: string | null;
}

export type AlertIntensity = ScreamSettings['alertIntensity'];
export type ModerationMode = ScreamSettings['moderationMode'];

export interface EnqueueOptions {
  mode: ModerationMode;
  muted: boolean;
  enabled: boolean;
  now?: number;
  /** Prior donations for this streamer (fraud velocity checks). */
  recentDonations?: Array<{
    donorName: string;
    amountCents: number;
    message: string;
    createdAtMs: number;
  }>;
}

export interface EnqueueResult {
  items: QueuedScreamAlert[];
  item: QueuedScreamAlert;
  /** True when the alert may go on air right away (approved + not muted). */
  shouldAir: boolean;
}

interface RiskAssessment {
  riskScore: number;
  flags: string[];
  action: 'allow' | 'review' | 'block';
}

const toQueuedAlert = (
  alert: ScreamAlert,
  assessment: RiskAssessment,
  status: QueuedAlertStatus,
  now: number,
): QueuedScreamAlert => {
  const screened = screenMessage(alert.message);
  return {
    ...alert,
    status,
    flags: assessment.flags,
    riskScore: assessment.riskScore,
    screenedMessage: screened.text,
    queuedAt: now,
    rejectionReason: null,
  };
};

/**
 * Enqueue a locally-created alert (demo fire, or a `scream_alert` the
 * server already approved — pass `preApproved: true` for those so the
 * local rules cannot overrule the server).
 */
export const enqueueAlert = (
  items: QueuedScreamAlert[],
  alert: ScreamAlert,
  opts: EnqueueOptions & { preApproved?: boolean },
): EnqueueResult => {
  const now = opts.now ?? Date.now();
  const assessment: RiskAssessment = opts.preApproved
    ? { riskScore: 0, flags: [], action: 'allow' }
    : assessDonationRisk({
        donorName: alert.donorName,
        amountCents: Math.round(alert.amount * 100),
        message: alert.message,
        recentDonations: opts.recentDonations ?? [],
        now,
      });

  let status: QueuedAlertStatus;
  let rejectionReason: string | null = null;
  if (assessment.action === 'block') {
    status = 'rejected';
    rejectionReason = `fraud: ${assessment.flags.join(', ') || 'high risk'}`;
  } else if (assessment.action === 'review' || opts.mode === 'review' || !opts.enabled) {
    status = 'pending';
  } else {
    status = 'approved';
  }

  const item = toQueuedAlert(alert, assessment, status, now);
  item.rejectionReason = rejectionReason;
  const next = [...items, item];
  return { items: next, item, shouldAir: status === 'approved' && !opts.muted };
};

/**
 * Enqueue an alert the server already decided (a `scream_queued` payload:
 * full queue item with status/flags/riskScore, tier carried as a tier id).
 * The server's verdict is trusted as-is.
 */
export const enqueueRemoteAlert = (
  items: QueuedScreamAlert[],
  payload: {
    id: string;
    donorName: string;
    amount: number;
    message: string;
    screenedMessage?: string;
    tier: string;
    status: QueuedAlertStatus;
    flags?: string[];
    riskScore?: number;
    rejectionReason?: string | null;
    createdAt?: number;
    streamerId?: string;
  },
  opts: { muted: boolean },
): EnqueueResult => {
  const tier = getScreamTier(Number(payload.amount) || 5) ?? undefined;
  const alert: ScreamAlert = {
    id: payload.id,
    donorName: payload.donorName,
    amount: Number(payload.amount) || 0,
    message: payload.message || '',
    tier: tier!,
    timestamp: new Date(payload.createdAt ?? Date.now()),
    streamerId: payload.streamerId || '',
    processed: false,
  };
  const item: QueuedScreamAlert = {
    ...alert,
    status: payload.status,
    flags: payload.flags ?? [],
    riskScore: payload.riskScore ?? 0,
    screenedMessage: payload.screenedMessage ?? screenMessage(payload.message || '').text,
    queuedAt: payload.createdAt ?? Date.now(),
    rejectionReason: payload.rejectionReason ?? null,
  };
  const next = [...items, item];
  return { items: next, item, shouldAir: item.status === 'approved' && !opts.muted };
};

export const approveQueuedAlert = (
  items: QueuedScreamAlert[],
  id: string,
): QueuedScreamAlert[] =>
  items.map((item) =>
    item.id === id && (item.status === 'pending' || item.status === 'rejected')
      ? { ...item, status: 'approved', rejectionReason: null }
      : item,
  );

export const rejectQueuedAlert = (
  items: QueuedScreamAlert[],
  id: string,
  reason = 'director',
): QueuedScreamAlert[] =>
  items.map((item) =>
    item.id === id && item.status !== 'aired'
      ? { ...item, status: 'rejected', rejectionReason: reason }
      : item,
  );

export const markAlertAired = (items: QueuedScreamAlert[], id: string): QueuedScreamAlert[] =>
  items.map((item) => (item.id === id ? { ...item, status: 'aired' } : item));

export const nextApprovedAlert = (items: QueuedScreamAlert[]): QueuedScreamAlert | null =>
  items.find((item) => item.status === 'approved') || null;

export const pendingAlerts = (items: QueuedScreamAlert[]): QueuedScreamAlert[] =>
  items.filter((item) => item.status === 'pending');

/** What the alert that actually airs looks like: screened text + intensity. */
export const prepareAlertForAir = (
  item: QueuedScreamAlert,
  intensity: AlertIntensity,
): ScreamAlert => applyAlertIntensity({ ...item, message: item.screenedMessage }, intensity);

// ── React hook ────────────────────────────────────────────────────────────

export interface ScreamDirectorQueue {
  items: QueuedScreamAlert[];
  activeAlert: ScreamAlert | null;
  muted: boolean;
  mode: ModerationMode;
  intensity: AlertIntensity;
  enqueue: (alert: ScreamAlert, preApproved?: boolean) => void;
  enqueueRemote: (payload: Parameters<typeof enqueueRemoteAlert>[1]) => void;
  approve: (id: string) => void;
  reject: (id: string, reason?: string) => void;
  dismissActive: () => void;
  muteAll: () => void;
  unmute: () => void;
  setMode: (mode: ModerationMode) => void;
  setIntensity: (intensity: AlertIntensity) => void;
}

/**
 * Owns the on-air alert lifecycle: one alert airs at a time for its
 * (intensity-scaled) duration, then the next approved alert airs.
 * Muting clears the on-air alert immediately and silences TTS; unmuting
 * resumes with the oldest approved alert.
 */
export const useScreamDirectorQueue = (settings: ScreamSettings): ScreamDirectorQueue => {
  // The ref is the source of truth for the queue: successive enqueues in
  // one React batch (two donations landing together, an approve right after
  // an enqueue) must all see each other's items, which batched setState
  // alone cannot guarantee. The state copy exists only to re-render.
  const itemsRef = useRef<QueuedScreamAlert[]>([]);
  const [items, setItemsState] = useState<QueuedScreamAlert[]>([]);
  const [activeAlert, setActiveAlert] = useState<ScreamAlert | null>(null);
  const [muted, setMuted] = useState(settings.emergencyMuted);
  const [mode, setModeState] = useState<ModerationMode>(settings.moderationMode);
  const [intensity, setIntensityState] = useState<AlertIntensity>(settings.alertIntensity);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Synchronous mirrors of the airing/muted state: timeouts and back-to-back
  // calls in one React batch must see the latest values, which the render
  // ref alone cannot guarantee (renders flush at the end of the batch).
  const activeIdRef = useRef<string | null>(null);
  const mutedRef = useRef(settings.emergencyMuted);
  const stateRef = useRef({ activeAlert, muted, mode, intensity });
  stateRef.current = { activeAlert, muted, mode, intensity };
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const setItems = useCallback((next: QueuedScreamAlert[]) => {
    itemsRef.current = next;
    setItemsState(next);
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const air = useCallback(
    (item: QueuedScreamAlert) => {
      const aired = prepareAlertForAir(item, stateRef.current.intensity);
      activeIdRef.current = item.id;
      setItems(markAlertAired(itemsRef.current, item.id));
      setActiveAlert(aired);
      playScreamSound(aired.tier);
      clearTimer();
      timerRef.current = setTimeout(() => {
        activeIdRef.current = null;
        setActiveAlert(null);
        const next = nextApprovedAlert(itemsRef.current);
        if (next && !mutedRef.current) {
          air(next);
        }
      }, calculateScreamDuration(aired.tier, aired.message.length));
    },
    [clearTimer, setItems],
  );

  const maybeAirNext = useCallback(() => {
    if (activeIdRef.current || mutedRef.current) return;
    const next = nextApprovedAlert(itemsRef.current);
    if (next) air(next);
  }, [air]);

  const enqueue = useCallback(
    (alert: ScreamAlert, preApproved = false) => {
      const { mode: currentMode } = stateRef.current;
      const isMuted = mutedRef.current;
      const recentDonations = itemsRef.current
        .filter((i) => i.status !== 'rejected')
        .map((i) => ({
          donorName: i.donorName,
          amountCents: Math.round(i.amount * 100),
          message: i.message,
          createdAtMs: i.queuedAt,
        }));
      const { items: next, item, shouldAir } = enqueueAlert(itemsRef.current, alert, {
        mode: currentMode,
        muted: isMuted,
        enabled: settingsRef.current.enabled,
        recentDonations,
        preApproved,
      });
      setItems(next);
      if (shouldAir && !activeIdRef.current) {
        air(item);
      }
    },
    [air, setItems],
  );

  const enqueueRemoteAlertCb = useCallback(
    (payload: Parameters<typeof enqueueRemoteAlert>[1]) => {
      const { items: next, item, shouldAir } = enqueueRemoteAlert(itemsRef.current, payload, {
        muted: mutedRef.current,
      });
      setItems(next);
      if (shouldAir && !activeIdRef.current) {
        air(item);
      }
    },
    [air, setItems],
  );

  const approve = useCallback(
    (id: string) => {
      const next = approveQueuedAlert(itemsRef.current, id);
      setItems(next);
      const target = next.find((i) => i.id === id);
      if (target && !activeIdRef.current && !mutedRef.current) {
        air(target);
      }
    },
    [air, setItems],
  );

  const reject = useCallback(
    (id: string, reason = 'director') => {
      setItems(rejectQueuedAlert(itemsRef.current, id, reason));
    },
    [setItems],
  );

  const dismissActive = useCallback(() => {
    clearTimer();
    if (typeof speechSynthesis !== 'undefined') {
      try {
        speechSynthesis.cancel();
      } catch {
        // TTS not available
      }
    }
    const currentId = activeIdRef.current;
    activeIdRef.current = null;
    if (currentId) {
      setItems(markAlertAired(itemsRef.current, currentId));
    }
    setActiveAlert(null);
    // Air the next approved alert on the next tick, after state settles.
    setTimeout(maybeAirNext, 0);
  }, [clearTimer, maybeAirNext, setItems]);

  const muteAll = useCallback(() => {
    clearTimer();
    activeIdRef.current = null;
    mutedRef.current = true;
    if (typeof speechSynthesis !== 'undefined') {
      try {
        speechSynthesis.cancel();
      } catch {
        // TTS not available
      }
    }
    setActiveAlert(null);
    setMuted(true);
  }, [clearTimer]);

  const unmute = useCallback(() => {
    mutedRef.current = false;
    setMuted(false);
    setTimeout(maybeAirNext, 0);
  }, [maybeAirNext]);

  const setMode = useCallback((nextMode: ModerationMode) => {
    setModeState(nextMode);
  }, []);

  const setIntensity = useCallback((nextIntensity: AlertIntensity) => {
    setIntensityState(nextIntensity);
  }, []);

  return {
    items,
    activeAlert,
    muted,
    mode,
    intensity,
    enqueue,
    enqueueRemote: enqueueRemoteAlertCb,
    approve,
    reject,
    dismissActive,
    muteAll,
    unmute,
    setMode,
    setIntensity,
  };
};
