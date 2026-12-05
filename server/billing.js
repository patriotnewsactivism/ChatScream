/**
 * ChatScream Stripe Billing Routes
 *
 * Implements the three checkout endpoints the frontend already calls:
 *   POST /api/billing/create-checkout  — paid plan upgrade (subscription)
 *   POST /api/billing/portal          — Stripe customer portal session
 *   POST /api/billing/chatscream      — one-time viewer donation (payment)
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
import { LIVE_PRICE_TO_PLAN } from './webhooks/stripe.js';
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

const cleanText = (value, maxLength) =>
  String(value || '')
    .trim()
    .slice(0, maxLength);

export const createBillingRouter = ({ getUserByUid, putUser, requireAuth }) => {
  const router = express.Router();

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
    if (!LIVE_PRICE_TO_PLAN[priceId]) {
      return res.status(400).json({ message: 'Unknown price. Choose a plan from the pricing page.' });
    }
    if (req.body?.userId && String(req.body.userId) !== uid) {
      return res.status(403).json({ message: 'Cannot start checkout for another account.' });
    }
    const successUrl = req.body?.successUrl;
    const cancelUrl = req.body?.cancelUrl;
    if (!isHttpUrl(successUrl) || !isHttpUrl(cancelUrl)) {
      return res.status(400).json({ message: 'successUrl and cancelUrl must be valid URLs.' });
    }

    const record = await getUserByUid(uid);
    if (!record) return res.status(401).json({ message: 'User not found.' });

    try {
      let customerId = record.profile?.stripeCustomerId;
      if (!customerId) {
        const customer = await stripe.customers.create({
          email: req.body?.userEmail || record.profile?.email || undefined,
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
        metadata: {
          uid,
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
