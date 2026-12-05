/**
 * Chat Screamer transaction ledger.
 *
 * The durable record of every scream donation, refund, and payout for a
 * streamer — the source for the Creator Dashboard "Transactions" table and
 * for answering "where did the money go?".
 *
 * Storage is injected (`load`/`save` operate on one JSON record per
 * streamer) so tests use an in-memory map and production uses the store's
 * config table (Postgres in managed mode, runtime.json locally), which is
 * the same persistence the rest of the server already uses.
 *
 * Idempotency: `recordDonation` keys on the Stripe Checkout session id, so
 * a retried webhook (Stripe redelivers events) never double-counts money.
 * `recordRefund` keys on the Stripe refund id.
 *
 * Cap: at most MAX_TRANSACTIONS records are kept per streamer (oldest
 * dropped). The summary is computed from kept records; the cap is high
 * enough that this only matters for very large creators.
 */

export const MAX_TRANSACTIONS = 1000;
export const MAX_PAYOUTS = 200;

const ledgerKey = (streamerUid) => `scream_ledger:${streamerUid}`;

const emptyRecord = () => ({ transactions: [], payouts: [] });

const cleanInt = (value) => Math.max(0, Math.round(Number(value) || 0));

/** Normalize a donation into a stored transaction. */
export const buildTransaction = ({
  streamerUid,
  donorName,
  amountCents,
  platformFeeCents,
  creatorCents,
  payoutRoute,
  stripeSessionId,
  stripePaymentIntentId,
  stripeChargeId,
  message,
  currency = 'usd',
  createdAt,
}) => ({
  id: stripeSessionId || `scream_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
  streamerUid,
  donorName: donorName || 'Anonymous',
  message: String(message || '').slice(0, 200),
  amountCents: cleanInt(amountCents),
  platformFeeCents: cleanInt(platformFeeCents),
  creatorCents: cleanInt(creatorCents),
  currency,
  status: 'paid',
  refundedCents: 0,
  payoutRoute: payoutRoute || 'platform_hold',
  stripeSessionId: stripeSessionId || null,
  stripePaymentIntentId: stripePaymentIntentId || null,
  stripeChargeId: stripeChargeId || null,
  createdAt: createdAt || new Date().toISOString(),
  refundedAt: null,
  refundReason: null,
  refundId: null,
});

export const createScreamLedger = ({ load, save }) => {
  const readRecord = async (streamerUid) => {
    const raw = await load(ledgerKey(streamerUid));
    if (!raw || typeof raw !== 'object') return emptyRecord();
    return {
      transactions: Array.isArray(raw.transactions) ? raw.transactions : [],
      payouts: Array.isArray(raw.payouts) ? raw.payouts : [],
    };
  };

  const writeRecord = async (streamerUid, record) => {
    await save(ledgerKey(streamerUid), record);
    return record;
  };

  return {
    /**
     * Record a paid donation. Returns `{ transaction, duplicate }` —
     * `duplicate: true` when the session id was already recorded.
     */
    async recordDonation(input) {
      const record = await readRecord(input.streamerUid);
      const existing = input.stripeSessionId
        ? record.transactions.find((t) => t.stripeSessionId === input.stripeSessionId)
        : null;
      if (existing) return { transaction: existing, duplicate: true };

      const transaction = buildTransaction(input);
      record.transactions.push(transaction);
      if (record.transactions.length > MAX_TRANSACTIONS) {
        record.transactions.splice(0, record.transactions.length - MAX_TRANSACTIONS);
      }
      await writeRecord(input.streamerUid, record);
      return { transaction, duplicate: false };
    },

    /**
     * Apply a refund to a recorded donation. Matches by Stripe refund id
     * (idempotent), then by payment intent / charge / session id.
     * `amountCents` is the incremental refund by default; pass
     * `amountCentsIsCumulative: true` when it is Stripe's cumulative
     * `charge.amount_refunded` (webhook path). Returns `{ transaction }`
     * or `{ transaction: null }` when unknown.
     */
    async recordRefund({
      streamerUid,
      stripeSessionId,
      stripePaymentIntentId,
      stripeChargeId,
      refundId,
      amountCents,
      amountCentsIsCumulative = false,
      reason,
    }) {
      const record = await readRecord(streamerUid);
      let transaction =
        (refundId && record.transactions.find((t) => t.refundId === refundId)) ||
        (stripePaymentIntentId &&
          record.transactions.find((t) => t.stripePaymentIntentId === stripePaymentIntentId)) ||
        (stripeChargeId &&
          record.transactions.find((t) => t.stripeChargeId === stripeChargeId)) ||
        (stripeSessionId &&
          record.transactions.find((t) => t.stripeSessionId === stripeSessionId)) ||
        null;
      if (!transaction) return { transaction: null };

      // Idempotent: the same refund id applied twice changes nothing.
      if (refundId && transaction.refundId === refundId) {
        return { transaction, duplicate: true, refundedCentsApplied: 0 };
      }

      const previousRefundedCents = transaction.refundedCents || 0;
      const incomingCents = cleanInt(amountCents ?? transaction.amountCents);
      transaction.refundedCents = amountCentsIsCumulative
        ? Math.min(transaction.amountCents, incomingCents)
        : Math.min(
            transaction.amountCents,
            (transaction.refundedCents || 0) + incomingCents,
          );
      transaction.status =
        transaction.refundedCents >= transaction.amountCents ? 'refunded' : 'partially_refunded';
      transaction.refundedAt = new Date().toISOString();
      transaction.refundReason = reason || null;
      if (refundId) transaction.refundId = refundId;
      await writeRecord(streamerUid, record);
      return {
        transaction,
        duplicate: false,
        refundedCentsApplied: transaction.refundedCents - previousRefundedCents,
      };
    },

    /** Record a Stripe payout (paid or failed) against the streamer. */
    async recordPayout({ streamerUid, payoutId, amountCents, status, arrivalDate, failureCode }) {
      const record = await readRecord(streamerUid);
      const existing = payoutId ? record.payouts.find((p) => p.id === payoutId) : null;
      if (existing) {
        existing.status = status || existing.status;
        await writeRecord(streamerUid, record);
        return { payout: existing, duplicate: true };
      }
      const payout = {
        id: payoutId || `payout_${Date.now()}`,
        amountCents: cleanInt(amountCents),
        status: status || 'paid',
        arrivalDate: arrivalDate || null,
        failureCode: failureCode || null,
        recordedAt: new Date().toISOString(),
      };
      record.payouts.unshift(payout);
      if (record.payouts.length > MAX_PAYOUTS) record.payouts.length = MAX_PAYOUTS;
      await writeRecord(streamerUid, record);
      return { payout, duplicate: false };
    },

    async listTransactions(streamerUid, { limit = 50, status } = {}) {
      const record = await readRecord(streamerUid);
      const filtered = status
        ? record.transactions.filter((t) => t.status === status)
        : record.transactions;
      return [...filtered].reverse().slice(0, Math.max(0, limit));
    },

    async listPayouts(streamerUid, { limit = 20 } = {}) {
      const record = await readRecord(streamerUid);
      return [...record.payouts].slice(0, Math.max(0, limit));
    },

    /** Recent donations for fraud velocity checks (newest last). */
    async recentDonations(streamerUid, { limit = 50 } = {}) {
      const record = await readRecord(streamerUid);
      return record.transactions.slice(-limit).map((t) => ({
        donorName: t.donorName,
        amountCents: t.amountCents,
        message: t.message || '',
        createdAtMs: new Date(t.createdAt).getTime(),
      }));
    },

    async getSummary(streamerUid) {
      const record = await readRecord(streamerUid);
      const summary = {
        count: 0,
        refundCount: 0,
        grossCents: 0,
        platformFeeCents: 0,
        creatorCents: 0,
        refundedCents: 0,
        netCreatorCents: 0,
        paidOutCents: 0,
        pendingPayoutCents: 0,
        heldCents: 0,
      };
      for (const t of record.transactions) {
        summary.count += 1;
        summary.grossCents += t.amountCents;
        summary.platformFeeCents += t.platformFeeCents;
        summary.creatorCents += t.creatorCents;
        summary.refundedCents += t.refundedCents || 0;
        if (t.status === 'refunded' || t.status === 'partially_refunded') summary.refundCount += 1;
        if (t.payoutRoute === 'platform_hold' && t.status === 'paid') {
          summary.heldCents += t.creatorCents;
        }
      }
      summary.netCreatorCents = Math.max(
        0,
        summary.creatorCents - summary.refundedCents,
      );
      for (const p of record.payouts) {
        if (p.status === 'paid' || p.status === 'in_transit') summary.paidOutCents += p.amountCents;
      }
      summary.pendingPayoutCents = Math.max(
        0,
        summary.netCreatorCents - summary.paidOutCents,
      );
      return summary;
    },
  };
};

/**
 * Production ledger backed by the server store's config table.
 * Lazily imported so unit tests can inject a fake store instead.
 */
let sharedLedger = null;
export const getSharedScreamLedger = () => {
  if (!sharedLedger) {
    sharedLedger = createScreamLedger({
      load: async (key) => {
        const { getConfig } = await import('./store.js');
        return getConfig(key);
      },
      save: async (key, value) => {
        const { setConfig } = await import('./store.js');
        await setConfig(key, value, 'scream-ledger');
      },
    });
  }
  return sharedLedger;
};
