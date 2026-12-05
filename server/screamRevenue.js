/**
 * Chat Screamer revenue: Stripe Connect onboarding, revenue split, payouts.
 *
 * Money flow (destination charges, Stripe Connect Express):
 *   viewer pays -> Stripe Checkout (payment) -> the payment intent carries
 *   `application_fee_amount` (the ChatScream platform fee) and
 *   `transfer_data.destination` (the creator's connected account), so the
 *   creator's share lands in their own Stripe balance and pays out on
 *   Stripe's schedule. ChatScream never holds creator funds.
 *
 * Creators without a connected account (or whose onboarding is incomplete)
 * fall back to the platform-collected route: the payment lands on the
 * platform account and the ledger marks it `platform_hold` until the
 * creator finishes onboarding. Nothing is silently kept — the ledger is
 * the record of what is owed.
 *
 * No function here calls Stripe with real credentials in tests: every
 * Stripe call takes an injected `stripe` client, and the tests use a fake.
 * Live verification still needs a real Stripe Connect account (see the
 * item-20 report); this module only proves the wiring.
 */

export const DEFAULT_PLATFORM_FEE_BPS = 500; // 5% platform fee on screams
export const MAX_PLATFORM_FEE_BPS = 2000; // 20% sanity cap

export const getPlatformFeeBps = () => {
  const raw = Number.parseInt(String(process.env.SCREAM_PLATFORM_FEE_BPS || ''), 10);
  if (!Number.isFinite(raw)) return DEFAULT_PLATFORM_FEE_BPS;
  return Math.min(MAX_PLATFORM_FEE_BPS, Math.max(0, raw));
};

/** Lazily constructed Stripe client (same pattern as server/billing.js). */
let stripeClient = null;
export const getStripeClient = async () => {
  const secret = String(process.env.STRIPE_SECRET_KEY || '').trim();
  if (!secret) return null;
  if (!stripeClient) {
    const { default: Stripe } = await import('stripe');
    stripeClient = new Stripe(secret);
  }
  return stripeClient;
};

export const resetStripeClientForTests = () => {
  stripeClient = null;
};

/**
 * Split a donation (integer cents) into platform fee + creator share.
 * Fee is rounded to the nearest cent; the creator gets the remainder.
 */
export const computeRevenueSplit = (amountCents, feeBps = getPlatformFeeBps()) => {
  const grossCents = Math.max(0, Math.round(Number(amountCents) || 0));
  const bps = Math.min(MAX_PLATFORM_FEE_BPS, Math.max(0, Math.round(Number(feeBps) || 0)));
  const platformFeeCents = Math.round((grossCents * bps) / 10000);
  return {
    grossCents,
    platformFeeCents,
    creatorCents: grossCents - platformFeeCents,
    feeBps: bps,
  };
};

/**
 * Build the Stripe Checkout session params for a scream donation.
 *
 * @param {object} args
 * @param {object} args.streamer The streamer's stored record:
 *   `{ uid, stripeConnectAccountId?, connectChargesEnabled? }`.
 * @param {number} args.amountCents
 * @param {string} args.donorName
 * @param {string} args.message
 * @param {string} args.successUrl
 * @param {string} args.cancelUrl
 * @returns {{ sessionParams: object, payoutRoute: 'connect' | 'platform_hold', split: object }}
 */
export const buildScreamCheckoutParams = ({
  streamer,
  amountCents,
  donorName,
  message,
  successUrl,
  cancelUrl,
}) => {
  const split = computeRevenueSplit(amountCents);
  const connectAccountId = String(streamer?.stripeConnectAccountId || '').trim();
  const chargesEnabled = streamer?.connectChargesEnabled === true;
  const payoutRoute = connectAccountId && chargesEnabled ? 'connect' : 'platform_hold';

  const sessionParams = {
    mode: 'payment',
    line_items: [
      {
        price_data: {
          currency: 'usd',
          product_data: { name: `ChatScream for ${streamer?.uid || 'streamer'}` },
          unit_amount: split.grossCents,
        },
        quantity: 1,
      },
    ],
    success_url: successUrl,
    cancel_url: cancelUrl,
    metadata: {
      type: 'chatscream',
      streamerUid: streamer?.uid || '',
      donorName,
      message,
      amountCents: String(split.grossCents),
      platformFeeCents: String(split.platformFeeCents),
      creatorCents: String(split.creatorCents),
      payoutRoute,
      ...(connectAccountId ? { stripeConnectAccountId: connectAccountId } : {}),
    },
  };

  if (payoutRoute === 'connect') {
    // Destination charge: the creator's share is transferred to their
    // connected account at payment time; the platform keeps the fee.
    sessionParams.payment_intent_data = {
      application_fee_amount: split.platformFeeCents,
      transfer_data: { destination: connectAccountId },
      metadata: {
        type: 'chatscream',
        streamerUid: streamer?.uid || '',
      },
    };
  } else {
    // Platform-collected: the charge still carries the streamer uid so the
    // charge.refunded webhook can find the ledger entry later.
    sessionParams.payment_intent_data = {
      metadata: {
        type: 'chatscream',
        streamerUid: streamer?.uid || '',
      },
    };
  }

  return { sessionParams, payoutRoute, split };
};

/**
 * Create a Stripe Connect Express account for a creator.
 * The account is created empty; the creator completes KYC/tax details
 * through the hosted onboarding link (createAccountLink).
 */
export const createConnectAccount = async (
  stripe,
  { uid, email, country = 'US' },
) => {
  const account = await stripe.accounts.create({
    type: 'express',
    country,
    email: email || undefined,
    metadata: { uid },
    capabilities: {
      card_payments: { requested: true },
      transfers: { requested: true },
    },
  });
  return account;
};

/** Hosted onboarding (or re-onboarding) link for a Connect account. */
export const createAccountLink = async (stripe, { accountId, returnUrl, refreshUrl }) => {
  const link = await stripe.accountLinks.create({
    account: accountId,
    return_url: returnUrl,
    refresh_url: refreshUrl,
    type: 'account_onboarding',
  });
  return link;
};

/**
 * Read a Connect account's onboarding/payout state from Stripe.
 * Returns a small snapshot that is stored on the user profile so the
 * donation route can decide the payout route without a live Stripe call.
 */
export const getConnectAccountStatus = async (stripe, accountId) => {
  const account = await stripe.accounts.retrieve(accountId);
  const chargesEnabled = account.charges_enabled === true;
  const payoutsEnabled = account.payouts_enabled === true;
  const detailsSubmitted = account.details_submitted === true;
  return {
    accountId,
    onboardingComplete: detailsSubmitted && chargesEnabled && payoutsEnabled,
    chargesEnabled,
    payoutsEnabled,
    detailsSubmitted,
    requirementsDue: Array.isArray(account.requirements?.currently_due)
      ? account.requirements.currently_due
      : [],
  };
};

/** Normalize a Stripe payout object to the shape the dashboard renders. */
export const normalizePayout = (payout) => ({
  id: payout.id,
  amountCents: payout.amount,
  currency: payout.currency,
  status: payout.status,
  arrivalDate: payout.arrival_date
    ? new Date(payout.arrival_date * 1000).toISOString()
    : null,
  createdAt: payout.created ? new Date(payout.created * 1000).toISOString() : null,
  method: payout.method || null,
  failureCode: payout.failure_code || null,
  failureMessage: payout.failure_message || null,
});

/** List payouts on a connected account (read-only; uses the account key). */
export const listConnectPayouts = async (stripe, accountId, limit = 20) => {
  const res = await stripe.payouts.list({ limit }, { stripeAccount: accountId });
  return (res?.data || []).map(normalizePayout);
};

/** Refund a scream donation, in full or in part (amountCents optional). */
export const createScreamRefund = async (
  stripe,
  { paymentIntentId, amountCents, idempotencyKey },
) => {
  const refund = await stripe.refunds.create(
    {
      payment_intent: paymentIntentId,
      ...(amountCents ? { amount: Math.round(amountCents) } : {}),
    },
    ...(idempotencyKey ? [{ idempotencyKey }] : []),
  );
  return refund;
};
