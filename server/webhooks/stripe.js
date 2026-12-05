/**
 * ChatScream Stripe Webhook Handler
 *
 * Keeps subscriptions and the affiliate residual ledger synchronized with Stripe.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  accrueAffiliateCommission,
  reverseAffiliateCommission,
} from '../commercial/affiliate.js';
import { audit } from '../services/auditLog.js';

/**
 * Idempotency for webhook deliveries (Assembly Bible Phase 5, item 18).
 *
 * Stripe retries a delivery until it gets a 2xx, and can deliver the
 * same event twice. Without dedup the ChatScream donation path would
 * double-count the leaderboard, post the scream twice, and fire the
 * alert twice; subscription handlers would re-apply (mostly harmless,
 * but still wrong). The affiliate ledger already dedups by eventId
 * internally; this store covers every other handler.
 *
 * In-memory, single-process: adequate for the current one-instance
 * deploy. A multi-instance deploy must back this with a shared store
 * (Postgres/Redis) or Stripe redeliveries can land on different
 * instances and double-apply. Entries expire after 24h (Stripe stops
 * retrying long before that).
 */
export const createProcessedEventStore = ({ ttlMs = 24 * 60 * 60 * 1000, now = () => Date.now() } = {}) => {
  const seen = new Map();
  const prune = () => {
    const cutoff = now() - ttlMs;
    for (const [id, at] of seen) {
      if (at < cutoff) seen.delete(id);
    }
  };
  return {
    has: (eventId) => {
      if (!eventId) return false;
      prune();
      return seen.has(eventId);
    },
    mark: (eventId) => {
      if (!eventId) return;
      prune();
      seen.set(eventId, now());
    },
    size: () => seen.size,
  };
};

const defaultProcessedEvents = createProcessedEventStore();

const STRIPE_WEBHOOK_SECRET = () => String(process.env.STRIPE_WEBHOOK_SECRET || '').trim();

// Internal plan IDs are intentionally stable so grandfathered subscribers keep their entitlements.
// Exported so the billing routes use the same price -> plan map (single source of truth).
export const LIVE_PRICE_TO_PLAN = Object.freeze({
  // Starter $19
  price_1U4uH8Q38lVRBBaogRLIp28w: 'pro',
  // Creator legacy $29 + current $39
  price_1U4uH9Q38lVRBBaoUmGHtu4p: 'expert',
  price_1U7PZkQ38lVRBBao8s6AHo1O: 'expert',
  // Pro legacy $59 + current $79
  price_1U4uH9Q38lVRBBaoARXrq46a: 'enterprise',
  price_1U7PZpQ38lVRBBao4VjArshi: 'enterprise',
  // Business $149
  price_1U7PZuQ38lVRBBaoUb0prwoJ: 'business',
});

const objectId = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return String(value.id || '').trim();
};

const getInvoiceSubscriptionId = (invoice) =>
  objectId(invoice?.subscription) ||
  objectId(invoice?.parent?.subscription_details?.subscription) ||
  objectId(invoice?.subscription_details?.subscription);

// Lazily constructed Stripe client (the webhook itself verifies signatures
// with hand-rolled HMAC and does not need the SDK; plan resolution does).
let stripeClient = null;
const getStripeClient = async () => {
  const secret = String(process.env.STRIPE_SECRET_KEY || '').trim();
  if (!secret) return null;
  if (!stripeClient) {
    const { default: Stripe } = await import('stripe');
    stripeClient = new Stripe(secret);
  }
  return stripeClient;
};

/**
 * Resolve the purchased plan for a checkout.session.completed event.
 * The webhook payload does NOT include line_items unless expanded, so the
 * previous code read session.line_items (almost always empty) and left paid
 * users on the Free plan. Prefer the subscription object (it carries its
 * items); otherwise re-fetch the session with line_items expanded.
 */
const resolvePlanFromCheckoutSession = async (session) => {
  const fromPriceId = (priceId) => getPlanFromPriceId(priceId);

  const stripe = await getStripeClient();
  if (stripe) {
    try {
      const subscriptionId = objectId(session.subscription);
      if (subscriptionId) {
        const subscription = await stripe.subscriptions.retrieve(subscriptionId);
        const plan = fromPriceId(subscription?.items?.data?.[0]?.price?.id);
        if (plan) return plan;
      }
      const fullSession = await stripe.checkout.sessions.retrieve(session.id, {
        expand: ['line_items'],
      });
      for (const item of fullSession?.line_items?.data || []) {
        const plan = fromPriceId(item.price?.id);
        if (plan) return plan;
      }
    } catch (error) {
      console.error('[Stripe Webhook] Failed to resolve plan from Stripe API:', error.message);
    }
  }

  // Fallback: whatever line items the payload itself carried (usually none).
  for (const item of session.line_items?.data || []) {
    const plan = fromPriceId(item.price?.id);
    if (plan) return plan;
  }
  return null;
};

// Map Stripe price IDs to ChatScream plan tiers.
const getPlanFromPriceId = (priceId) => {
  if (!priceId) return null;
  if (LIVE_PRICE_TO_PLAN[priceId]) return LIVE_PRICE_TO_PLAN[priceId];

  const envMap = {
    [process.env.VITE_STRIPE_STARTER_PRICE_ID]: 'pro',
    [process.env.VITE_STRIPE_CREATOR_PRICE_ID]: 'expert',
    [process.env.VITE_STRIPE_EXPERT_PRICE_ID]: 'expert',
    [process.env.VITE_STRIPE_PRO_PRICE_ID]: 'enterprise',
    [process.env.VITE_STRIPE_ENTERPRISE_PRICE_ID]: 'enterprise',
    [process.env.VITE_STRIPE_BUSINESS_PRICE_ID]: 'business',
    // Item 21 purchasable tiers (price IDs configured in Stripe; see
    // shared/planCatalog.js). Until they exist the webhook cannot see
    // these plans, and checkout refuses them — no placeholder ever
    // resolves to a plan here.
    [process.env.STRIPE_PRICE_CREATOR_999]: 'creator',
    [process.env.VITE_STRIPE_CREATOR_999_PRICE_ID]: 'creator',
    [process.env.STRIPE_PRICE_PROFESSIONAL]: 'professional',
    [process.env.VITE_STRIPE_PROFESSIONAL_PRICE_ID]: 'professional',
    [process.env.STRIPE_PRICE_BROADCAST]: 'broadcast',
    [process.env.VITE_STRIPE_BROADCAST_PRICE_ID]: 'broadcast',
  };
  return envMap[priceId] || null;
};

export const verifyWebhookSignature = (payload, sigHeader) => {
  const secret = STRIPE_WEBHOOK_SECRET();
  if (!secret) {
    console.error('[Stripe Webhook] STRIPE_WEBHOOK_SECRET is not configured');
    return null;
  }

  try {
    // Parse the header without collapsing duplicates: Stripe may send
    // several v1 signatures (key rotation); any one matching is valid.
    let timestamp = '';
    const signatures = [];
    for (const part of String(sigHeader || '').split(',')) {
      const eq = part.indexOf('=');
      if (eq === -1) continue;
      const key = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      if (key === 't' && !timestamp) timestamp = value;
      else if (key === 'v1' && value) signatures.push(value);
    }
    if (!timestamp || signatures.length === 0) return null;

    const timestampSeconds = Number(timestamp);
    if (!Number.isFinite(timestampSeconds)) return null;
    const diff = Math.abs(Date.now() / 1000 - timestampSeconds);
    if (diff > 300) {
      console.error('[Stripe Webhook] Timestamp too old:', diff, 'seconds');
      return null;
    }

    const signedPayload = `${timestamp}.${payload.toString()}`;
    const expectedSignature = createHmac('sha256', secret).update(signedPayload).digest('hex');
    const expectedBuffer = Buffer.from(expectedSignature, 'hex');
    const matched = signatures.some((signature) => {
      let sigBuffer;
      try {
        sigBuffer = Buffer.from(signature, 'hex');
      } catch {
        return false;
      }
      return sigBuffer.length === expectedBuffer.length && timingSafeEqual(sigBuffer, expectedBuffer);
    });
    if (!matched) {
      console.error('[Stripe Webhook] Signature mismatch');
      return null;
    }

    return JSON.parse(payload.toString());
  } catch (error) {
    console.error('[Stripe Webhook] Verification error:', error.message);
    return null;
  }
};

export const createStripeWebhookHandler = ({ getUserByUid, putUser, processedEvents = defaultProcessedEvents }) => {
  return async (req, res) => {
    const sig = req.headers['stripe-signature'];
    if (!sig) return res.status(400).json({ error: 'Missing stripe-signature header' });

    const event = verifyWebhookSignature(req.body, sig);
    if (!event) return res.status(400).json({ error: 'Invalid signature' });

    // Idempotency: a redelivered event is acknowledged, not re-applied.
    if (event.id && processedEvents.has(event.id)) {
      audit('stripe.webhook_duplicate', { eventId: event.id, type: event.type });
      return res.json({ received: true, duplicate: true });
    }

    console.log(`[Stripe Webhook] Received: ${event.type} (${event.id})`);

    try {
      switch (event.type) {
        case 'checkout.session.completed':
          await handleCheckoutCompleted(event.data.object, { getUserByUid, putUser });
          break;
        case 'customer.subscription.updated':
          await handleSubscriptionUpdated(event.data.object, { getUserByUid, putUser });
          break;
        case 'customer.subscription.deleted':
          await handleSubscriptionDeleted(event.data.object, { getUserByUid, putUser });
          break;
        case 'invoice.paid':
          await handleInvoicePaid(event.data.object, event.id);
          break;
        case 'invoice.payment_failed':
          await handlePaymentFailed(event.data.object, { getUserByUid, putUser });
          break;
        case 'charge.refunded':
          await handleChargeRefunded(event.data.object, event.id);
          break;
        case 'credit_note.created':
          await handleCreditNoteCreated(event.data.object, event.id);
          break;
        case 'account.updated':
          await handleConnectAccountUpdated(event.data.object, { getUserByUid, putUser });
          break;
        case 'payout.paid':
        case 'payout.failed':
          await handleConnectPayout(event.data.object, event.account);
          break;
        default:
          console.log(`[Stripe Webhook] Unhandled event type: ${event.type}`);
      }

      res.json({ received: true });
      if (event.id) {
        processedEvents.mark(event.id);
        audit('stripe.webhook_processed', { eventId: event.id, type: event.type });
      }
    } catch (error) {
      // Not marked processed: Stripe will redeliver, which is correct —
      // a half-applied handler must be retried, not silently dropped.
      console.error(`[Stripe Webhook] Error handling ${event.type}:`, error);
      res.status(500).json({ error: 'Webhook handler failed' });
    }
  };
};

async function handleCheckoutCompleted(session, { getUserByUid, putUser }) {
  // Handle ChatScream one-time donations separately from SaaS subscriptions.
  if (session.metadata?.type === 'chatscream') {
    const { streamerUid, donorName, message, amountCents } = session.metadata;
    const amount = Number(amountCents) / 100;
    console.log(`[Stripe Webhook] ChatScream payment: $${amount} from ${donorName} to ${streamerUid}`);

    try {
      const {
        updateLeaderboardEntry,
        addChatMessage,
        flushState,
        broadcastScreamAlert,
        broadcastScreamQueued,
      } = await import('../store.js');
      const { getSharedScreamLedger } = await import('../screamLedger.js');
      const { getSharedScreamQueue } = await import('../screamQueue.js');
      const { computeRevenueSplit } = await import('../screamRevenue.js');
      const { randomUUID } = await import('node:crypto');

      // ── Money first: the ledger is the durable record ──────────────
      const ledger = getSharedScreamLedger();
      const split = computeRevenueSplit(Number(amountCents));
      // Prefer the split the checkout route computed (stored in metadata);
      // fall back to recomputing from the amount.
      const platformFeeCents =
        Number(session.metadata?.platformFeeCents) >= 0
          ? Number(session.metadata.platformFeeCents)
          : split.platformFeeCents;
      const creatorCents =
        Number(session.metadata?.creatorCents) >= 0
          ? Number(session.metadata.creatorCents)
          : split.creatorCents;
      const payoutRoute = session.metadata?.payoutRoute === 'connect' ? 'connect' : 'platform_hold';
      const paymentIntentId =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent?.id || null;

      const { duplicate } = await ledger.recordDonation({
        streamerUid,
        donorName,
        message: message || '',
        amountCents: Number(amountCents),
        platformFeeCents,
        creatorCents,
        payoutRoute,
        stripeSessionId: session.id,
        stripePaymentIntentId: paymentIntentId,
        stripeChargeId: null,
      });
      if (duplicate) {
        // Stripe redelivered this event; money is already recorded and the
        // alert already aired/queued. Do not double-credit or double-air.
        console.log(`[Stripe Webhook] Duplicate chatscream session ${session.id}; skipped.`);
        return;
      }

      // ── Moderation: fraud-screen, then queue ────────────────────────
      const queue = getSharedScreamQueue();
      const recentDonations = await ledger.recentDonations(streamerUid);
      const screamId = randomUUID();
      const tier = amount >= 50 ? 'maximum' : amount >= 10 ? 'loud' : 'standard';
      const queued = queue.enqueue(
        streamerUid,
        {
          id: screamId,
          donorName,
          amount,
          message: message || '',
          tier,
          streamerId: streamerUid,
          timestamp: new Date().toISOString(),
        },
        recentDonations,
      );

      if (queued.status === 'rejected') {
        // Paid but fraud-blocked: money stays in the ledger (a refund is a
        // separate human decision); nothing airs, nothing is credited.
        console.log(
          `[Stripe Webhook] Scream ${screamId} fraud-blocked (${queued.rejectionReason}); no alert aired.`,
        );
        return;
      }

      if (queued.status === 'pending' || queue.isMuted(streamerUid)) {
        // Held for the director (review mode / fraud review / muted show).
        broadcastScreamQueued(streamerUid, {
          ...queued,
          streamerId: streamerUid,
          timestamp: new Date(queued.createdAt).toISOString(),
        });
        return;
      }

      // Approved: credit the leaderboard, post the chat message, air it.
      updateLeaderboardEntry(streamerUid, amount);
      addChatMessage({
        id: screamId,
        userId: 'system',
        username: 'ChatScream',
        text: `🔥 ${donorName} sent a $${amount.toFixed(2)} ChatScream: "${queued.screenedMessage || ''}"`,
        isScream: true,
        screamTier: amount >= 50 ? 'maximum' : amount >= 10 ? 'loud' : 'normal',
        donorName,
        amount,
        createdAt: new Date().toISOString(),
        roomId: streamerUid,
      });
      queue.markAired(streamerUid, screamId);

      broadcastScreamAlert(streamerUid, {
        id: screamId,
        donorName,
        amount,
        message: queued.screenedMessage,
        tier,
        streamerId: streamerUid,
        timestamp: new Date().toISOString(),
      });
      flushState();
      console.log(
        `[Stripe Webhook] Scream ${screamId} recorded: $${amount.toFixed(2)} ` +
          `(fee $${(platformFeeCents / 100).toFixed(2)}, creator $${(creatorCents / 100).toFixed(2)}, route ${payoutRoute})`,
      );
    } catch (error) {
      console.error('[Stripe Webhook] Failed to process scream payment:', error);
      throw error;
    }
    return;
  }

  const uid = session.client_reference_id || session.metadata?.uid;
  if (!uid) {
    console.error('[Stripe Webhook] checkout.session.completed: missing uid');
    return;
  }

  const record = await getUserByUid(uid);
  if (!record) {
    console.error(`[Stripe Webhook] User not found: ${uid}`);
    return;
  }

  let plan = await resolvePlanFromCheckoutSession(session);
  // checkout.session.completed events do not include line_items unless
  // expanded, so fall back to the plan the create-checkout endpoint stored
  // in the session metadata (validated against the known plan ids).
  if (!plan && ['pro', 'expert', 'enterprise', 'business'].includes(session.metadata?.plan)) {
    plan = session.metadata.plan;
  }

  const profile = {
    ...record.profile,
    stripeCustomerId: objectId(session.customer) || record.profile?.stripeCustomerId,
    stripeSubscriptionId: objectId(session.subscription) || record.profile?.stripeSubscriptionId,
    subscription: {
      ...record.profile?.subscription,
      plan: plan || record.profile?.subscription?.plan || 'free',
      status: 'active',
      stripeSubscriptionId: objectId(session.subscription),
      checkoutCompletedAt: new Date().toISOString(),
    },
  };

  await putUser({ ...record, profile });
  console.log(`[Stripe Webhook] User ${uid} checkout completed; plan=${plan || 'pending'}`);
}

async function handleSubscriptionUpdated(subscription, { putUser }) {
  const record = await findUserByStripeId(subscription.customer, subscription.id);
  if (!record) {
    console.log(`[Stripe Webhook] subscription.updated: no user for customer ${objectId(subscription.customer)}`);
    return;
  }

  const priceId = subscription.items?.data?.[0]?.price?.id;
  const plan = getPlanFromPriceId(priceId);
  const status = subscription.status;
  const mappedStatus = ['active', 'trialing'].includes(status) ? 'active' : status;

  const profile = {
    ...record.profile,
    stripeCustomerId: objectId(subscription.customer) || record.profile?.stripeCustomerId,
    stripeSubscriptionId: subscription.id || record.profile?.stripeSubscriptionId,
    subscription: {
      ...record.profile?.subscription,
      plan: plan || record.profile?.subscription?.plan || 'free',
      status: mappedStatus,
      stripeSubscriptionId: subscription.id,
      currentPeriodEnd: subscription.current_period_end
        ? new Date(subscription.current_period_end * 1000).toISOString()
        : record.profile?.subscription?.currentPeriodEnd,
    },
  };

  await putUser({ ...record, profile });
  console.log(`[Stripe Webhook] Subscription updated for ${record.uid}: plan=${plan}, status=${mappedStatus}`);
}

async function handleSubscriptionDeleted(subscription, { putUser }) {
  const record = await findUserByStripeId(subscription.customer, subscription.id);
  if (!record) return;

  const profile = {
    ...record.profile,
    subscription: {
      ...record.profile?.subscription,
      plan: 'free',
      status: 'canceled',
      canceledAt: new Date().toISOString(),
    },
  };
  await putUser({ ...record, profile });
  console.log(`[Stripe Webhook] Subscription canceled for ${record.uid}`);
}

async function handleInvoicePaid(invoice, eventId) {
  const subscriptionId = getInvoiceSubscriptionId(invoice);
  const record = await findUserByStripeId(invoice.customer, subscriptionId);
  if (!record) {
    console.warn(`[Stripe Webhook] invoice.paid: no ChatScream user for invoice ${invoice.id}`);
    return;
  }

  const result = await accrueAffiliateCommission({
    subscriberRecord: record,
    invoice,
    eventId,
  });
  if (result.accrued) {
    console.log(
      `[Stripe Webhook] Affiliate commission accrued for invoice ${invoice.id}: ${result.commissionCents} cents at ${result.commissionRate}`,
    );
  }
}

async function handleChargeRefunded(charge, eventId) {
  // ── Scream donation refund: reverse the ledger + leaderboard ────────
  // A scream charge carries the payment intent the checkout route stored in
  // the ledger. Refunds made from the dashboard call the same ledger path
  // directly, so this handler is idempotent on the refund id.
  try {
    const { getSharedScreamLedger } = await import('../screamLedger.js');
    const ledger = getSharedScreamLedger();
    const paymentIntentId =
      typeof charge.payment_intent === 'string'
        ? charge.payment_intent
        : charge.payment_intent?.id || null;
    // The ledger is keyed per streamer; the refund event does not carry the
    // streamer uid, so search by payment intent across known users is not
    // possible here — instead the dashboard refund path records first and
    // this handler covers refunds issued in the Stripe dashboard by
    // matching on the charge's metadata when present.
    const streamerUid = charge.metadata?.streamerUid || null;
    if (streamerUid && charge.amount_refunded) {
      // The real refund id when Stripe includes it (dedupe against
      // dashboard-issued refunds); otherwise the event id (dedupe against
      // redelivery of this same event).
      const refundId = charge.refunds?.data?.[0]?.id || eventId;
      const { transaction, duplicate, refundedCentsApplied } = await ledger.recordRefund({
        streamerUid,
        stripePaymentIntentId: paymentIntentId,
        stripeChargeId: charge.id,
        refundId,
        amountCents: Number(charge.amount_refunded) || 0,
        amountCentsIsCumulative: true,
        reason: 'stripe_refund',
      });
      if (transaction && !duplicate && refundedCentsApplied > 0) {
        const { reverseLeaderboardDonation } = await import('../store.js');
        reverseLeaderboardDonation(streamerUid, refundedCentsApplied / 100);
        const { getSharedScreamQueue } = await import('../screamQueue.js');
        getSharedScreamQueue().reject(streamerUid, transaction.id, 'refunded');
        console.log(
          `[Stripe Webhook] Scream refund recorded for ${streamerUid}: $${(refundedCentsApplied / 100).toFixed(2)}`,
        );
        return;
      }
      if (transaction) return;
    }
  } catch (error) {
    console.warn('[Stripe Webhook] Scream refund lookup failed:', error?.message || error);
  }

  // ── Subscription refund: reverse the affiliate commission ───────────
  const invoiceId = objectId(charge.invoice);
  if (!invoiceId) return;
  const record = await findUserByStripeId(charge.customer, '');
  if (!record) return;

  const result = await reverseAffiliateCommission({
    subscriberRecord: record,
    invoiceId,
    adjustmentCents: Math.max(0, Number(charge.amount_refunded) || 0),
    eventId,
    reason: 'refund',
    cumulativeAdjustment: true,
  });
  if (result.reversed) {
    console.log(`[Stripe Webhook] Affiliate refund reversal for ${invoiceId}: ${result.commissionCents} cents`);
  }
}

async function handleCreditNoteCreated(creditNote, eventId) {
  const invoiceId = objectId(creditNote.invoice);
  if (!invoiceId) return;
  const record = await findUserByStripeId(creditNote.customer, '');
  if (!record) return;

  const result = await reverseAffiliateCommission({
    subscriberRecord: record,
    invoiceId,
    adjustmentCents: Math.max(0, Number(creditNote.amount) || 0),
    eventId,
    reason: 'credit_note',
    cumulativeAdjustment: false,
  });
  if (result.reversed) {
    console.log(`[Stripe Webhook] Affiliate credit-note reversal for ${invoiceId}: ${result.commissionCents} cents`);
  }
}

async function handlePaymentFailed(invoice, { putUser }) {
  const record = await findUserByStripeId(invoice.customer, getInvoiceSubscriptionId(invoice));
  if (!record) return;

  const profile = {
    ...record.profile,
    subscription: {
      ...record.profile?.subscription,
      status: 'past_due',
      lastPaymentFailedAt: new Date().toISOString(),
    },
  };
  await putUser({ ...record, profile });
  console.log(`[Stripe Webhook] Payment failed for user ${record.uid}`);
}

/**
 * Connect account.updated: refresh the stored onboarding snapshot so the
 * donation route's payout-route decision tracks reality (a creator who
 * finishes onboarding starts receiving destination charges immediately).
 */
async function handleConnectAccountUpdated(account, { putUser }) {
  const record = await findUserByConnectAccountId(account.id);
  if (!record) return;
  const chargesEnabled = account.charges_enabled === true;
  const payoutsEnabled = account.payouts_enabled === true;
  const detailsSubmitted = account.details_submitted === true;
  const profile = {
    ...record.profile,
    stripeConnectStatus: {
      accountId: account.id,
      onboardingComplete: detailsSubmitted && chargesEnabled && payoutsEnabled,
      chargesEnabled,
      payoutsEnabled,
      detailsSubmitted,
      requirementsDue: Array.isArray(account.requirements?.currently_due)
        ? account.requirements.currently_due
        : [],
      updatedAt: new Date().toISOString(),
    },
  };
  await putUser({ ...record, profile });
  console.log(
    `[Stripe Webhook] Connect account ${account.id} updated for ${record.uid}: ` +
      `charges=${chargesEnabled} payouts=${payoutsEnabled}`,
  );
}

/**
 * Connect payout.paid / payout.failed: record the payout in the ledger.
 * Connect payout events carry the connected account id on `event.account`.
 */
async function handleConnectPayout(payout, connectedAccountId) {
  if (!connectedAccountId) return;
  const record = await findUserByConnectAccountId(connectedAccountId);
  if (!record) return;
  const { getSharedScreamLedger } = await import('../screamLedger.js');
  const ledger = getSharedScreamLedger();
  await ledger.recordPayout({
    streamerUid: record.uid,
    payoutId: payout.id,
    amountCents: Number(payout.amount) || 0,
    status: payout.status,
    arrivalDate: payout.arrival_date
      ? new Date(payout.arrival_date * 1000).toISOString()
      : null,
    failureCode: payout.failure_code || null,
  });
  console.log(
    `[Stripe Webhook] Connect payout ${payout.id} (${payout.status}) for ${record.uid}: $${((Number(payout.amount) || 0) / 100).toFixed(2)}`,
  );
}

async function findUserByConnectAccountId(accountId) {
  if (!accountId) return null;
  try {
    const { listUsers } = await import('../store.js');
    const allUsers = await listUsers();
    return (
      allUsers.find((user) => user.profile?.stripeConnectAccountId === accountId) || null
    );
  } catch (error) {
    console.warn('[Stripe Webhook] Unable to search users by Connect account:', error?.message || error);
    return null;
  }
}

async function findUserByStripeId(customerId, subscriptionId) {
  try {
    const { listUsers } = await import('../store.js');
    const allUsers = await listUsers();
    const customer = objectId(customerId);
    const subscription = objectId(subscriptionId);
    for (const user of allUsers) {
      if (
        (customer && user.profile?.stripeCustomerId === customer) ||
        (subscription && user.profile?.stripeSubscriptionId === subscription) ||
        (subscription && user.profile?.subscription?.stripeSubscriptionId === subscription)
      ) {
        return user;
      }
    }
  } catch (error) {
    console.warn('[Stripe Webhook] Unable to search users by Stripe ID:', error?.message || error);
  }
  return null;
}
