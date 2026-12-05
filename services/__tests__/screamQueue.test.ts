/**
 * Chat Screamer director queue (item 20) — pure list helpers, intensity
 * scaling, and the on-air lifecycle hook.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScreamAlert, DEFAULT_SCREAM_SETTINGS, ScreamAlert } from '../chatScreamer';
import { getScreamTier } from '../stripe';
import {
  approveQueuedAlert,
  enqueueAlert,
  enqueueRemoteAlert,
  markAlertAired,
  nextApprovedAlert,
  prepareAlertForAir,
  rejectQueuedAlert,
  useScreamDirectorQueue,
} from '../screamQueue';

const makeAlert = (overrides: Partial<ScreamAlert> = {}): ScreamAlert => {
  const alert = createScreamAlert(
    (overrides as { donorName?: string }).donorName || 'Fan',
    (overrides as { amount?: number }).amount ?? 10,
    (overrides as { message?: string }).message || 'Great show!',
    'creator1',
  );
  if (!alert) throw new Error('expected an alert');
  return { ...alert, ...overrides };
};

const baseOpts = {
  mode: 'auto' as const,
  muted: false,
  enabled: true,
  now: 1_000_000,
};

describe('enqueueAlert', () => {
  it('auto-approves a clean donation', () => {
    const { items, item, shouldAir } = enqueueAlert([], makeAlert(), baseOpts);
    expect(items).toHaveLength(1);
    expect(item.status).toBe('approved');
    expect(shouldAir).toBe(true);
  });

  it('holds donations in review mode', () => {
    const { item, shouldAir } = enqueueAlert([], makeAlert(), { ...baseOpts, mode: 'review' });
    expect(item.status).toBe('pending');
    expect(shouldAir).toBe(false);
  });

  it('does not air while muted', () => {
    const { item, shouldAir } = enqueueAlert([], makeAlert(), { ...baseOpts, muted: true });
    expect(item.status).toBe('approved');
    expect(shouldAir).toBe(false);
  });

  it('rejects a fraud-blocked donation', () => {
    const recent = Array.from({ length: 5 }, (_, i) => ({
      donorName: 'Fan',
      amountCents: 500,
      message: `m${i}`,
      createdAtMs: 1_000_000 - i * 5_000,
    }));
    const { item, shouldAir } = enqueueAlert([], makeAlert(), {
      ...baseOpts,
      recentDonations: recent,
    });
    expect(item.status).toBe('rejected');
    expect(item.flags).toContain('velocity_block');
    expect(shouldAir).toBe(false);
  });

  it('holds a profanity-flagged donation with the screened text', () => {
    const { item } = enqueueAlert([], makeAlert({ message: 'This is shit!' }), baseOpts);
    expect(item.status).toBe('pending');
    expect(item.flags).toContain('profanity');
    expect(item.screenedMessage).toBe('This is ****!');
  });

  it('trusts a pre-approved server verdict', () => {
    const { item, shouldAir } = enqueueAlert([], makeAlert({ message: 'This is shit!' }), {
      ...baseOpts,
      preApproved: true,
    });
    expect(item.status).toBe('approved');
    expect(shouldAir).toBe(true);
  });
});

describe('enqueueRemoteAlert', () => {
  it('adopts the server queue item as-is', () => {
    const { item, shouldAir } = enqueueRemoteAlert(
      [],
      {
        id: 'srv_1',
        donorName: 'Fan',
        amount: 25,
        message: 'This is shit!',
        screenedMessage: 'This is ****!',
        tier: 'loud',
        status: 'pending',
        flags: ['profanity'],
        riskScore: 30,
        createdAt: 1_000_000,
        streamerId: 'creator1',
      },
      { muted: false },
    );
    expect(item.status).toBe('pending');
    expect(item.tier.id).toBe('loud');
    expect(item.screenedMessage).toBe('This is ****!');
    expect(shouldAir).toBe(false);
  });
});

describe('queue list helpers', () => {
  it('approves, rejects, and marks aired in order', () => {
    const { items } = enqueueAlert([], makeAlert({ id: 'a1' }), { ...baseOpts, mode: 'review' });
    const approved = approveQueuedAlert(items, 'a1');
    expect(approved[0].status).toBe('approved');
    expect(nextApprovedAlert(approved)?.id).toBe('a1');

    const rejected = rejectQueuedAlert(approved, 'a1', 'director');
    expect(rejected[0].status).toBe('rejected');
    expect(rejected[0].rejectionReason).toBe('director');
    expect(nextApprovedAlert(rejected)).toBeNull();

    const reApproved = approveQueuedAlert(rejected, 'a1');
    const aired = markAlertAired(reApproved, 'a1');
    expect(aired[0].status).toBe('aired');
    expect(nextApprovedAlert(aired)).toBeNull();
  });

  it('never marks an aired alert rejected', () => {
    const { items } = enqueueAlert([], makeAlert({ id: 'a1' }), baseOpts);
    const aired = markAlertAired(items, 'a1');
    expect(rejectQueuedAlert(aired, 'a1')[0].status).toBe('aired');
  });
});

describe('prepareAlertForAir', () => {
  it('calm intensity shortens, quiets, and de-escalates the alert', () => {
    const { items } = enqueueAlert([], makeAlert({ amount: 50 }), baseOpts);
    const aired = prepareAlertForAir(items[0], 'calm');
    expect(aired.tier.effects.duration).toBeLessThan(15);
    expect(aired.tier.effects.volume).toBeLessThan(100);
    expect(aired.tier.effects.animation).not.toBe('explode');
    expect(aired.tier.effects.overlay).not.toBe('fullscreen');
    expect(aired.amount).toBe(50);
    expect(aired.tier.id).toBe('maximum');
  });

  it('high intensity lengthens and escalates the alert', () => {
    const { items } = enqueueAlert([], makeAlert({ amount: 5 }), baseOpts);
    const aired = prepareAlertForAir(items[0], 'high');
    expect(aired.tier.effects.duration).toBeGreaterThan(5);
    expect(aired.tier.effects.volume).toBeGreaterThan(50);
    expect(aired.tier.effects.animation).not.toBe('fade');
  });

  it('standard intensity returns the alert unchanged', () => {
    const alert = makeAlert({ amount: 10 });
    const { items } = enqueueAlert([], alert, baseOpts);
    const aired = prepareAlertForAir(items[0], 'standard');
    expect(aired.tier.effects).toEqual(getScreamTier(10)?.effects);
  });
});

describe('useScreamDirectorQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('airs a clean alert, then advances to the next approved one', () => {
    const { result } = renderHook(() => useScreamDirectorQueue(DEFAULT_SCREAM_SETTINGS));

    act(() => {
      result.current.enqueue(makeAlert({ id: 'q1', amount: 5, message: 'Hi' }));
      result.current.enqueue(makeAlert({ id: 'q2', amount: 10, message: 'Yo' }));
    });
    expect(result.current.activeAlert?.id).toBe('q1');
    expect(result.current.items.find((i) => i.id === 'q1')?.status).toBe('aired');

    // q1: standard tier, 5s + 2 chars * 50ms = 5100ms.
    act(() => {
      vi.advanceTimersByTime(5100);
    });
    expect(result.current.activeAlert?.id).toBe('q2');

    act(() => {
      result.current.dismissActive();
    });
    expect(result.current.activeAlert).toBeNull();
  });

  it('emergency mute clears the on-air alert and holds the rest', () => {
    const { result } = renderHook(() => useScreamDirectorQueue(DEFAULT_SCREAM_SETTINGS));

    act(() => {
      result.current.enqueue(makeAlert({ id: 'q1', amount: 5, message: 'Hi' }));
    });
    expect(result.current.activeAlert?.id).toBe('q1');

    act(() => {
      result.current.muteAll();
    });
    expect(result.current.activeAlert).toBeNull();
    expect(result.current.muted).toBe(true);

    act(() => {
      result.current.enqueue(makeAlert({ id: 'q2', amount: 10, message: 'Yo' }));
    });
    expect(result.current.activeAlert).toBeNull();

    act(() => {
      result.current.unmute();
      vi.advanceTimersByTime(0);
    });
    // q1 was already (partly) aired before the mute, so it stays aired;
    // the next approved alert resumes the show.
    expect(result.current.activeAlert?.id).toBe('q2');
  });

  it('approve airs a held alert when the stage is free', () => {
    const { result } = renderHook(() =>
      useScreamDirectorQueue({ ...DEFAULT_SCREAM_SETTINGS, moderationMode: 'review' }),
    );

    act(() => {
      result.current.enqueue(makeAlert({ id: 'q1', amount: 10, message: 'Hi' }));
    });
    expect(result.current.activeAlert).toBeNull();
    expect(result.current.items[0].status).toBe('pending');

    act(() => {
      result.current.approve('q1');
    });
    expect(result.current.activeAlert?.id).toBe('q1');
  });
});
