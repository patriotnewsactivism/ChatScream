/**
 * ChatScream Stripe Billing Routes
 *
 * Implements the three checkout endpoints the frontend already calls:
 *   POST /api/billing/create-checkout  — paid plan upgrade (subscription)
 *   POST /api/billing/portal          — Stripe customer portal session
 *   POST /api/billing/chatscream      — one-time viewer donation (payment)
 * plus the item 21 plan catalog / quota endpoints:
 *   GET  /api/billing/plans           — purchasable tiers + checkout readiness
 *   GET  /api/billing/usage           — plan quota / usage snapshot
 * plus the Chat Screamer monetization routes (item 20):
 *   POST /api/billing/connect/onboard     — create a Connect Express
 *     account + hosted onboarding link for the creator
 *   POST /api/billing/connect/refresh     — fresh onboarding link
 *   GET  /api/billing/connect/status      — onboarding/payout status
 *   GET  /api/billing/connect/transactions — scream ledger + summary
 *   GET  /api/billing/connect/payouts     — payouts on the Connect account
 *   POST /api/billing/connect/refund      — refund a scream donation
 *
 * The Stripe webhook (server/webhooks/stripe.js) already handles the events
 * these sessions produce; without these routes no checkout could ever be
 * created, so upgrades and ChatScream donations 404'd.
 *
 * Requires STRIPE_SECRET_KEY in the server environment. Without it every
 * route answers 503 (billing not configured) instead of failing obscurely.
 * The chatscream route is intentionally unauthenticated: viewers donate
 * anonymously. It validates the streamer exists and bounds the amount.
 */

import express from 'express';
import {
  getPurchasablePlans,
  getPublicPlans,
  getPlan,
  normalizePlanId,
  isPlaceholderPriceId,
  quotaSummary,
  resolvePriceId,
} from '../shared/planCatalog.js';
import { checkLimit } from './services/planLimits.js';
import {
  getStripeClient as getStripe,
  buildScreamCheckoutParams,
  createConnectAccount,
  createAccountLink,
  getConnectAccountStatus,
  listConnectPayouts,
  createScreamRefund,
} from './screamRevenue.js';
import { getSharedScreamLedger } from './screamLedger.js';

const MIN_SCREAM_CENTS = 500; // $5 minimum, enforced client-side too
const MAX_SCREAM_CENTS = 50000; // $500 cap per donation

/**
 * Only new self-serve prices can start checkout. The webhook still
 * recognizes grandfathered prices for existing subscriptions.
 */
export const buildPriceToPlanMap = (env = process.env) => {
  const map = Object.create(null);
  for (const tier of getPurchasablePlans()) {
    if (!tier.serverPriceIdEnv) continue;
    const priceId = resolvePriceId(tier.id, env);
    if (priceId) map[priceId] = tier.id;
  }
  return Object.freeze(map);
};

/** Client-reported usage counts from query params: ints >= 0, else null (untracked). */
const queryCount = (req, name) => {
  const raw = req.query?.[name];
  if (raw === undefined || raw === '') return null;
  const value = Math.floor(Number(raw));
  return Number.isFinite(value) && value >= 0 ? value : null;
};

/** Lazily resolve the cloud-hours ledger (server/store.js) without a hard import cycle. */
const defaultGetCloudUsage = async (uid) => {
  try {
    const { getCloudUsage } = await import('./store.js');
    return getCloudUsage(uid) || {};
  } catch {
    return {};
  }
};

// Default onboarding return/refresh URLs when the client does not supply
// its own. APP_BASE_URL is the public app origin (see .env.example).
const getAppBaseUrl = () =>
  String(process.env.APP_BASE_URL || 'https://chatscream.live').replace(/\/$/, '');

const isHttpUrl = (value) => {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
};

const isCheckoutReturnUrl = (value) => {
  if (!isHttpUrl(value)) return false;
  const url = new URL(value);
  const base = new URL(getAppBaseUrl());
  return url.origin === base.origin ||
    (url.protocol === 'https:' && (url.hostname === 'chatscream.live' || url.hostname.endsWith('.chatscream.live'))) ||
    (process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(url.hostname));
};

const cleanText = (value, maxLength) =>
  String(value || '')
    .trim()
    .slice(0, maxLength);

export const createBillingRouter = ({
  getUserByUid,
  putUser,
  requireAuth,
  getCloudUsage: getCloudUsageDep,
}) => {
  const router = express.Router();
  const getCloudUsage = getCloudUsageDep
    ? async (uid) => getCloudUsageDep(uid) || {}
    : defaultGetCloudUsage;

  // ── Public plan catalog (item 21) ────────────────────────────────────
  // The pricing page reads this instead of hardcoding tier copy. The
  // server resolves Stripe price IDs from ITS environment (the one
  // checkout actually checks), so `checkoutReady` is authoritative:
  // false until the price exists in Stripe. No auth: the landing page
  // shows pricing to signed-out visitors too.
  router.get('/plans', (req, res) => {
    const plans = getPublicPlans().map((tier) => {
      const priceId = resolvePriceId(tier.id, process.env);
      return {
        id: tier.id,
        name: tier.name,
        description: tier.description,
        price: tier.contactOnly ? null : tier.price,
        priceCents: tier.contactOnly ? null : tier.priceCents,
        contactOnly: tier.contactOnly === true,
        interval: tier.interval,
        popular: tier.popular === true,
        features: [...tier.features],
        limits: { ...tier.limits },
        flags: { ...tier.flags },
        stripePriceId: priceId,
        checkoutReady: Boolean(priceId),
      };
    });
    return res.json({ plans, currency: 'USD' });
  });

  // ── Quota / usage summary (item 21) ──────────────────────────────────
  // Consumed by the dashboard (item 25 owns the quota display UI). Cloud
  // hours come from the server ledger, so they cannot be faked by the
  // client. Saved scenes / remote cameras / team seats / destinations /
  // storage have no server-side counter yet — the dashboard passes its
  // client-known counts as query params (?destinations=2&savedScenes=3)
  // and they are reported as display data only; hard enforcement for
  // those features lives at the server call sites (relay destinations,
  // cloud-hours ledger, DVR registration), not here.
  router.get('/usage', requireAuth, async (req, res) => {
    const uid = req.auth?.profile?.uid;
    if (!uid) return res.status(401).json({ message: 'Missing authorization token.' });
    const record = await getUserByUid(uid);
    if (!record) return res.status(401).json({ message: 'User not found.' });

    const planId = normalizePlanId(record.profile?.subscription?.plan);
    const plan = getPlan(planId);
    const usage = await getCloudUsage(uid);
    const cloudHoursUsed = Math.max(0, Number(usage.cloudHoursUsed) || 0);

    const summary = quotaSummary(planId, {
      destinations: queryCount(req, 'destinations'),
      savedScenes: queryCount(req, 'savedScenes'),
      remoteCameras: queryCount(req, 'remoteCameras'),
      teamSeats: queryCount(req, 'teamSeats'),
      cloudHours: cloudHoursUsed,
      storageGB: queryCount(req, 'storageUsedGB'),
      chatScreams: queryCount(req, 'chatScreamsUsed'),
      concurrentSessions: queryCount(req, 'concurrentSessions'),
    });

    const cloudCheck = checkLimit(planId, 'cloudHours', cloudHoursUsed);
    return res.json({
      ...summary,
      subscription: {
        status: record.profile?.subscription?.status || 'active',
        currentPeriodEnd: record.profile?.subscription?.currentPeriodEnd || null,
      },
      cloudHours: {
        used: cloudHoursUsed,
        included: plan.limits.cloudHours,
        remaining: cloudCheck.remaining,
        message: cloudCheck.message,
      },
      periodResetAt: usage.cloudHoursResetAt || null,
    });
  });

  // ── Paid plan upgrade ──────────────────────────────────────────────
  // Body: { priceId, userId, userEmail, successUrl, cancelUrl, referralCode }
  // The authenticated profile is authoritative: the body userId must match
  // it, so one account cannot buy a plan for another.
  router.post('/create-checkout', requireAuth, async (req, res) => {
    const stripe = await getStripe();
    if (!stripe) {
      return res.status(503).json({
        message: 'Billing is not configured. Set STRIPE_SECRET_KEY on the API server.',
      });
    }

    const uid = req.auth?.profile?.uid;
    if (!uid) return res.status(401).json({ message: 'Missing authorization token.' });

    const priceId = String(req.body?.priceId || '').trim();
    if (isPlaceholderPriceId(priceId)) {
      return res.status(400).json({
        message: 'This plan is not on sale yet — its Stripe price has not been configured.',
      });
    }
    const planId = buildPriceToPlanMap()[priceId];
    if (!planId) {
      return res.status(400).json({ message: 'Unknown price. Choose a plan from the pricing page.' });
    }
    if (req.body?.userId && String(req.body.userId) !== uid) {
      return res.status(403).json({ message: 'Cannot start checkout for another account.' });
    }
    const successUrl = req.body?.successUrl;
    const cancelUrl = req.body?.cancelUrl;
    if (!isCheckoutReturnUrl(successUrl) || !isCheckoutReturnUrl(cancelUrl)) {
      return res.status(400).json({ message: 'successUrl and cancelUrl must be ChatScream URLs.' });
    }

    const record = await getUserByUid(uid);
    if (!record) return res.status(401).json({ message: 'User not found.' });

    if (record.profile?.subscription?.plan && normalizePlanId(record.profile.subscription.plan) !== 'free') {
      return res.status(409).json({ message: 'Manage your existing subscription in the billing portal.' });
    }

    try {
      const price = await stripe.prices.retrieve(priceId);
      if (!price.active || price.currency !== 'usd' || price.unit_amount !== getPlan(planId).priceCents ||
          price.recurring?.interval !== 'month' || price.recurring?.interval_count !== 1) {
        return res.status(503).json({ message: 'Checkout is unavailable for this plan until its monthly price is verified.' });
      }
      let customerId = record.profile?.stripeCustomerId;
      if (!customerId) {
        const customer = await stripe.customers.create({
          email: record.profile?.email || record.email || undefined,
          metadata: { uid },
        });
        customerId = customer.id;
        await putUser({
          ...record,
          profile: { ...record.profile, stripeCustomerId: customerId },
        });
      }

      const referralCode = cleanText(req.body?.referralCode, 64);
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: customerId,
        client_reference_id: uid,
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: successUrl,
        cancel_url: cancelUrl,
        allow_promotion_codes: true,
        subscription_data: { metadata: { uid, plan: planId } },
        metadata: {
          uid,
          plan: planId,
          ...(referralCode ? { referralCode } : {}),
        },
      });
      return res.json({ url: session.url });
    } catch (error) {
      console.error('[Billing] create-checkout failed:', error.message);
      return res.status(502).json({ message: 'Could not start checkout. Try again shortly.' });
    }
  });

  // ── Customer portal ────────────────────────────────────────────────
  // Body: { customerId, returnUrl }. The stored customer id on the authed
  // profile wins: a caller cannot open another account's portal.
  router.post('/portal', requireAuth, async (req, res) => {
    const stripe = await getStripe();
    if (!stripe) {
      return res.status(503).json({
        message: 'Billing is not configured. Set STRIPE_SECRET_KEY on the API server.',
      });
    }

    const uid = req.auth?.profile?.uid;
    if (!uid) return res.status(401).json({ message: 'Missing authorization token.' });

    const record = await getUserByUid(uid);
    if (!record) return res.status(401).json({ message: 'User not found.' });

    const customerId = record.profile?.stripeCustomerId;
    if (!customerId) {
      return res.status(400).json({ message: 'No Stripe customer on file for this account.' });
    }
    if (req.body?.customerId && String(req.body.customerId) !== customerId) {
      return res.status(403).json({ message: 'Cannot open the portal for another account.' });
    }
    const returnUrl = req.body?.returnUrl;
    if (returnUrl && !isHttpUrl(returnUrl)) {
      return res.status(400).json({ message: 'returnUrl must be a valid URL.' });
    }

    try {
      const session = await stripe.billingPortal.sessions.create({
        customer: customerId,
        ...(returnUrl ? { return_url: returnUrl } : {}),
      });
      return res.json({ url: session.url });
    } catch (error) {
      console.error('[Billing] portal failed:', error.message);
      return res.status(502).json({ message: 'Could not open the billing portal. Try again shortly.' });
    }
  });

  // ── Stripe Connect onboarding ────────────────────────────────────────
  // Creators connect their own Stripe Express account so scream donations
  // pay out to them directly (destination charges). Onboarding itself is
  // hosted by Stripe; this route only creates the account + link.
  // Body: { returnUrl?, refreshUrl?, country? }
  router.post('/connect/onboard', requireAuth, async (req, res) => {
    const stripe = await getStripe();
    if (!stripe) {
      return res.status(503).json({
        message: 'Billing is not configured. Set STRIPE_SECRET_KEY on the API server.',
      });
    }

    const uid = req.auth?.profile?.uid;
    if (!uid) return res.status(401).json({ message: 'Missing authorization token.' });
    const record = await getUserByUid(uid);
    if (!record) return res.status(401).json({ message: 'User not found.' });

    const returnUrl = isHttpUrl(req.body?.returnUrl)
      ? req.body.returnUrl
      : `${getAppBaseUrl()}/dashboard?connect=done`;
    const refreshUrl = isHttpUrl(req.body?.refreshUrl)
      ? req.body.refreshUrl
      : `${getAppBaseUrl()}/dashboard?connect=refresh`;

    try {
      let accountId = String(record.profile?.stripeConnectAccountId || '').trim();
      if (!accountId) {
        const account = await createConnectAccount(stripe, {
          uid,
          email: record.profile?.email,
          country: cleanText(req.body?.country, 2) || 'US',
        });
        accountId = account.id;
        await putUser({
          ...record,
          profile: {
            ...record.profile,
            stripeConnectAccountId: accountId,
            stripeConnectStatus: {
              onboardingComplete: false,
              chargesEnabled: false,
              payoutsEnabled: false,
              detailsSubmitted: false,
              updatedAt: new Date().toISOString(),
            },
          },
        });
      }
      const link = await createAccountLink(stripe, { accountId, returnUrl, refreshUrl });
      return res.json({ url: link.url, accountId });
    } catch (error) {
      console.error('[Billing] connect/onboard failed:', error.message);
      return res.status(502).json({ message: 'Could not start Connect onboarding. Try again shortly.' });
    }
  });

  // ── Connect onboarding refresh (link expired / onboarding incomplete) ─
  router.post('/connect/refresh', requireAuth, async (req, res) => {
    const stripe = await getStripe();
    if (!stripe) {
      return res.status(503).json({
        message: 'Billing is not configured. Set STRIPE_SECRET_KEY on the API server.',
      });
    }
    const uid = req.auth?.profile?.uid;
    if (!uid) return res.status(401).json({ message: 'Missing authorization token.' });
    const record = await getUserByUid(uid);
    const accountId = String(record?.profile?.stripeConnectAccountId || '').trim();
    if (!accountId) {
      return res.status(400).json({ message: 'No Connect account on file. Start onboarding first.' });
    }
    const returnUrl = isHttpUrl(req.body?.returnUrl)
      ? req.body.returnUrl
      : `${getAppBaseUrl()}/dashboard?connect=done`;
    const refreshUrl = isHttpUrl(req.body?.refreshUrl)
      ? req.body.refreshUrl
      : `${getAppBaseUrl()}/dashboard?connect=refresh`;
    try {
      const link = await createAccountLink(stripe, { accountId, returnUrl, refreshUrl });
      return res.json({ url: link.url, accountId });
    } catch (error) {
      console.error('[Billing] connect/refresh failed:', error.message);
      return res.status(502).json({ message: 'Could not refresh the onboarding link. Try again shortly.' });
    }
  });

  // ── Connect status (live from Stripe when configured) ────────────────
  router.get('/connect/status', requireAuth, async (req, res) => {
    const uid = req.auth?.profile?.uid;
    if (!uid) return res.status(401).json({ message: 'Missing authorization token.' });
    const record = await getUserByUid(uid);
    const accountId = String(record?.profile?.stripeConnectAccountId || '').trim();
    if (!accountId) return res.json({ connected: false });
    const stored = record.profile?.stripeConnectStatus || null;

    const stripe = await getStripe();
    if (!stripe) return res.json({ connected: true, accountId, live: false, status: stored });
    try {
      const status = await getConnectAccountStatus(stripe, accountId);
      await putUser({
        ...record,
        profile: {
          ...record.profile,
          stripeConnectStatus: { ...status, updatedAt: new Date().toISOString() },
        },
      });
      return res.json({ connected: true, accountId, live: true, status });
    } catch (error) {
      console.error('[Billing] connect/status failed:', error.message);
      return res.json({ connected: true, accountId, live: false, status: stored });
    }
  });

  // ── Scream transaction history + summary (ledger) ────────────────────
  router.get('/connect/transactions', requireAuth, async (req, res) => {
    const uid = req.auth?.profile?.uid;
    if (!uid) return res.status(401).json({ message: 'Missing authorization token.' });
    const ledger = getSharedScreamLedger();
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const transactions = await ledger.listTransactions(uid, {
      limit,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
    });
    const summary = await ledger.getSummary(uid);
    return res.json({ transactions, summary });
  });

  // ── Connect payouts (live from Stripe) ───────────────────────────────
  router.get('/connect/payouts', requireAuth, async (req, res) => {
    const stripe = await getStripe();
    if (!stripe) {
      return res.status(503).json({
        message: 'Billing is not configured. Set STRIPE_SECRET_KEY on the API server.',
      });
    }
    const uid = req.auth?.profile?.uid;
    if (!uid) return res.status(401).json({ message: 'Missing authorization token.' });
    const record = await getUserByUid(uid);
    const accountId = String(record?.profile?.stripeConnectAccountId || '').trim();
    if (!accountId) {
      return res.status(400).json({ message: 'No Connect account on file. Start onboarding first.' });
    }
    try {
      const payouts = await listConnectPayouts(stripe, accountId, 20);
      return res.json({ payouts });
    } catch (error) {
      console.error('[Billing] connect/payouts failed:', error.message);
      return res.status(502).json({ message: 'Could not list payouts. Try again shortly.' });
    }
  });

  // ── Refund a scream donation ──────────────────────────────────────────
  // Body: { transactionId, amountCents?, reason? }. Full refund by default;
  // partial refunds pass amountCents. The ledger, the leaderboard total,
  // and Stripe are all updated; the alert itself is pulled from the queue
  // if it has not aired yet.
  router.post('/connect/refund', requireAuth, async (req, res) => {
    const stripe = await getStripe();
    if (!stripe) {
      return res.status(503).json({
        message: 'Billing is not configured. Set STRIPE_SECRET_KEY on the API server.',
      });
    }
    const uid = req.auth?.profile?.uid;
    if (!uid) return res.status(401).json({ message: 'Missing authorization token.' });

    const transactionId = cleanText(req.body?.transactionId, 128);
    if (!transactionId) {
      return res.status(400).json({ message: 'transactionId is required.' });
    }
    const ledger = getSharedScreamLedger();
    const transactions = await ledger.listTransactions(uid, { limit: 1000 });
    const transaction = transactions.find((t) => t.id === transactionId);
    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }
    if (transaction.status === 'refunded') {
      return res.status(400).json({ message: 'This donation was already refunded in full.' });
    }
    if (!transaction.stripePaymentIntentId) {
      return res.status(400).json({ message: 'No Stripe payment on file for this donation.' });
    }
    const requestedCents = Number(req.body?.amountCents);
    const refundableCents = transaction.amountCents - (transaction.refundedCents || 0);
    const amountCents = Number.isFinite(requestedCents) && requestedCents > 0
      ? Math.min(Math.round(requestedCents), refundableCents)
      : undefined;
    if (amountCents !== undefined && amountCents <= 0) {
      return res.status(400).json({ message: 'Nothing left to refund on this donation.' });
    }

    try {
      const refund = await createScreamRefund(stripe, {
        paymentIntentId: transaction.stripePaymentIntentId,
        amountCents,
        // Retries of the same dashboard refund return the same Stripe
        // refund instead of charging the creator twice.
        idempotencyKey: `refund:${transaction.id}:${amountCents ?? 'full'}`,
      });
      const refundedCents = refund.amount || amountCents || refundableCents;
      const { transaction: updated } = await ledger.recordRefund({
        streamerUid: uid,
        stripeSessionId: transaction.stripeSessionId,
        stripePaymentIntentId: transaction.stripePaymentIntentId,
        stripeChargeId: transaction.stripeChargeId,
        refundId: refund.id,
        amountCents: refundedCents,
        reason: cleanText(req.body?.reason, 200) || 'creator_refund',
      });
      try {
        const { reverseLeaderboardDonation } = await import('./store.js');
        reverseLeaderboardDonation(uid, refundedCents / 100);
      } catch {
        // Leaderboard reversal is best-effort; the ledger is authoritative.
      }
      try {
        const { getSharedScreamQueue } = await import('./screamQueue.js');
        getSharedScreamQueue().reject(uid, transaction.id, 'refunded');
      } catch {
        // Queue may not hold this alert; nothing to pull.
      }
      return res.json({ transaction: updated, refundId: refund.id });
    } catch (error) {
      console.error('[Billing] connect/refund failed:', error.message);
      return res.status(502).json({ message: 'Could not refund this donation. Try again shortly.' });
    }
  });

  // ── ChatScream one-time donation ────────────────────────────────────
  // Body: { streamerUid, donorName, message, amountCents, successUrl, cancelUrl }
  // Anonymous by design (viewers donate without an account). The webhook
  // credits the leaderboard and fires the scream alert from metadata.
  router.post('/chatscream', async (req, res) => {
    const stripe = await getStripe();
    if (!stripe) {
      return res.status(503).json({
        message: 'Billing is not configured. Set STRIPE_SECRET_KEY on the API server.',
      });
    }

    const streamerUid = cleanText(req.body?.streamerUid, 128);
    if (!streamerUid) {
      return res.status(400).json({ message: 'streamerUid is required.' });
    }
    const streamer = await getUserByUid(streamerUid);
    if (!streamer) {
      return res.status(404).json({ message: 'Streamer not found.' });
    }

    const amountCents = Math.round(Number(req.body?.amountCents));
    if (!Number.isFinite(amountCents) || amountCents < MIN_SCREAM_CENTS) {
      return res.status(400).json({ message: 'Minimum amount is $5.00' });
    }
    if (amountCents > MAX_SCREAM_CENTS) {
      return res.status(400).json({ message: 'Maximum amount is $500.00' });
    }

    const successUrl = req.body?.successUrl;
    const cancelUrl = req.body?.cancelUrl;
    if (!isHttpUrl(successUrl) || !isHttpUrl(cancelUrl)) {
      return res.status(400).json({ message: 'successUrl and cancelUrl must be valid URLs.' });
    }

    const donorName = cleanText(req.body?.donorName, 50) || 'Anonymous';
    const message = cleanText(req.body?.message, 200);

    // Destination charge when the streamer finished Connect onboarding
    // (their share goes straight to their Stripe account); otherwise the
    // payment is platform-collected and the ledger holds it as owed until
    // onboarding completes.
    const streamerConnect = {
      uid: streamerUid,
      stripeConnectAccountId: streamer.profile?.stripeConnectAccountId,
      connectChargesEnabled: streamer.profile?.stripeConnectStatus?.chargesEnabled === true,
    };
    const { sessionParams, payoutRoute } = buildScreamCheckoutParams({
      streamer: streamerConnect,
      amountCents,
      donorName,
      message,
      successUrl,
      cancelUrl,
    });

    try {
      const session = await stripe.checkout.sessions.create(sessionParams);
      return res.json({ url: session.url, payoutRoute });
    } catch (error) {
      console.error('[Billing] chatscream failed:', error.message);
      return res.status(502).json({ message: 'Could not start checkout. Try again shortly.' });
    }
  });

  return router;
};
