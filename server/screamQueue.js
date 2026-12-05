/**
 * Server-side Chat Screamer moderation queue.
 *
 * Every paid scream lands here first (from the Stripe webhook). The queue
 * runs the shared fraud rules, then decides:
 *   - fraud action 'block'  -> status 'rejected', never airs, money stays
 *     in the ledger (a refund is a separate, human decision).
 *   - fraud action 'review' -> status 'pending', held for the director.
 *   - fraud action 'allow'  -> status 'approved' in `auto` mode (airs
 *     immediately, preserving today's behavior), 'pending' in `review` mode.
 *
 * The director controls the queue from the studio: approve / reject /
 * emergency mute / moderation mode. While muted, nothing airs even if
 * approved — the mute is the emergency kill-switch for disruptive or
 * inappropriate donations.
 *
 * In-memory by design: pending alerts are live-show state, not money.
 * The ledger (server/screamLedger.js) is the durable money record; a
 * server restart drops pending alerts, never donations.
 */

import { assessDonationRisk, screenMessage } from '../shared/screamFraud.js';

export const createScreamQueue = ({ now = () => Date.now() } = {}) => {
  /** streamerUid -> { mode: 'auto' | 'review', muted: boolean, items: QueuedAlert[] } */
  const queues = new Map();

  const getQueue = (streamerUid) => {
    if (!queues.has(streamerUid)) {
      queues.set(streamerUid, { mode: 'auto', muted: false, items: [] });
    }
    return queues.get(streamerUid);
  };

  return {
    /**
     * Enqueue a paid scream. Returns the queued item; the caller decides
     * whether to broadcast it now (`item.status === 'approved'` and the
     * streamer is not muted) or hold it for the director.
     */
    enqueue(streamerUid, alert, recentDonations = []) {
      const queue = getQueue(streamerUid);
      const assessment = assessDonationRisk({
        donorName: alert.donorName,
        amountCents: Math.round(Number(alert.amount || 0) * 100),
        message: alert.message,
        recentDonations,
        now: now(),
      });
      const screened = screenMessage(alert.message);

      let status;
      let rejectionReason = null;
      if (assessment.action === 'block') {
        status = 'rejected';
        rejectionReason = `fraud: ${assessment.flags.join(', ') || 'high risk'}`;
      } else if (assessment.action === 'review' || queue.mode === 'review') {
        status = 'pending';
      } else {
        status = 'approved';
      }

      const item = {
        id: alert.id,
        streamerUid,
        donorName: alert.donorName,
        amount: alert.amount,
        message: alert.message,
        screenedMessage: screened.text,
        tier: alert.tier,
        status,
        flags: assessment.flags,
        riskScore: assessment.riskScore,
        rejectionReason,
        createdAt: now(),
        airedAt: null,
      };
      queue.items.push(item);
      return item;
    },

    list(streamerUid, { status } = {}) {
      const queue = getQueue(streamerUid);
      const items = status ? queue.items.filter((i) => i.status === status) : queue.items;
      return [...items];
    },

    get(streamerUid, id) {
      return getQueue(streamerUid).items.find((i) => i.id === id) || null;
    },

    approve(streamerUid, id) {
      const item = this.get(streamerUid, id);
      if (!item || (item.status !== 'pending' && item.status !== 'rejected')) return null;
      item.status = 'approved';
      item.rejectionReason = null;
      return item;
    },

    reject(streamerUid, id, reason = 'director') {
      const item = this.get(streamerUid, id);
      if (!item || item.status === 'aired') return null;
      item.status = 'rejected';
      item.rejectionReason = reason;
      return item;
    },

    markAired(streamerUid, id) {
      const item = this.get(streamerUid, id);
      if (!item) return null;
      item.status = 'aired';
      item.airedAt = now();
      return item;
    },

    /** Next approved alert waiting to go on air (oldest first). */
    nextApproved(streamerUid) {
      return getQueue(streamerUid).items.find((i) => i.status === 'approved') || null;
    },

    setMode(streamerUid, mode) {
      const queue = getQueue(streamerUid);
      queue.mode = mode === 'review' ? 'review' : 'auto';
      return queue.mode;
    },

    getMode(streamerUid) {
      return getQueue(streamerUid).mode;
    },

    setMuted(streamerUid, muted) {
      getQueue(streamerUid).muted = muted === true;
      return getQueue(streamerUid).muted;
    },

    isMuted(streamerUid) {
      return getQueue(streamerUid).muted;
    },

    getState(streamerUid) {
      const queue = getQueue(streamerUid);
      return {
        mode: queue.mode,
        muted: queue.muted,
        pendingCount: queue.items.filter((i) => i.status === 'pending').length,
      };
    },
  };
};

/** Process-wide queue shared by the webhook and the /api/scream routes. */
let sharedQueue = null;
export const getSharedScreamQueue = () => {
  if (!sharedQueue) sharedQueue = createScreamQueue();
  return sharedQueue;
};
