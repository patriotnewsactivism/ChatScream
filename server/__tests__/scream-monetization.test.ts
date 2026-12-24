/**
 * Chat Screamer monetization (item 20) — server tests.
 *
 * Covers the onboarding-to-payout workflow end to end WITHOUT Stripe:
 *   - revenue split + destination-charge checkout params (pure)
 *   - Connect account/link/status/payout/refund helpers (fake Stripe client)
 *   - transaction ledger (idempotency, refunds, summary)
 *   - moderation queue (fraud screening, hold/approve/reject, mute)
 *   - billing router over HTTP (fake `stripe` package module)
 *   - Stripe webhook handler (HMAC-signed fixtures, mocked store)
 *
 * Nothing here touches the network or real Stripe credentials.
 */

import { createHmac } from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildScreamCheckoutParams,
  computeRevenueSplit,
  createAccountLink,
  createConnectAccount,
  createScreamRefund,
  getConnectAccountStatus,
  getPlatformFeeBps,
  listConnectPayouts,
  resetStripeClientForTests,
} from '../screamRevenue.js';
import { createScreamLedger } from '../screamLedger.js';
import { createScreamQueue } from '../screamQueue.js';

// ── Mocks ──────────────────────────────────────────────────────────────────
// Mocked store: in-memory config table (backs the shared ledger) + spies for
// the broadcast/leaderboard calls the webhook makes.
const mockState = vi.hoisted(() => ({
  config: new Map<string, unknown>(),
  users: [] as Array<{ uid: string; profile: Record<string, unknown> }>,
  broadcastScreamAlert: vi.fn(),
  broadcastScreamQueued: vi.fn(),
  updateLeaderboardEntry: vi.fn(),
  addChatMessage: vi.fn(),
  flushState: vi.fn(),
  reverseLeaderboardDonation: vi.fn(),
}));

vi.mock('../store.js', () => ({
  createAffiliateCode: vi.fn(),
  getUserByUid: vi.fn(async (uid: string) =>
    mockState.users.find((u) => u.uid === uid) || null,
  ),
  listUsers: vi.fn(async () => [...mockState.users]),
  putUser: vi.fn(async (record: { uid: string }) => {
    const index = mockState.users.findIndex((u) => u.uid === record.uid);
    if (index >= 0) mockState.users[index] = record as never;
    else mockState.users.push(record as never);
    return record;
  }),
  getConfig: vi.fn(async (key: string) => mockState.config.get(key)),
  setConfig: vi.fn(async (key: string, value: unknown) => {
    mockState.config.set(key, value);
  }),
  updateLeaderboardEntry: mockState.updateLeaderboardEntry,
  addChatMessage: mockState.addChatMessage,
  flushState: mockState.flushState,
  broadcastScreamAlert: mockState.broadcastScreamAlert,
  broadcastScreamQueued: mockState.broadcastScreamQueued,
  reverseLeaderboardDonation: mockState.reverseLeaderboardDonation,
}));

// Fake `stripe` package: the billing router builds its client from this.
const { fakeStripe } = vi.hoisted(() => {
  const fakeStripe = {
    accounts: { create: vi.fn(), retrieve: vi.fn() },
    accountLinks: { create: vi.fn() },
    checkout: { sessions: { create: vi.fn() } },
    billingPortal: { sessions: { create: vi.fn() } },
    customers: { create: vi.fn() },
    payouts: { list: vi.fn() },
    refunds: { create: vi.fn() },
    subscriptions: { retrieve: vi.fn() },
  };
  return { fakeStripe };
});

vi.mock('stripe', () => ({ default: vi.fn(() => fakeStripe) }));

const WEBHOOK_SECRET = 'whsec_test_item20';

beforeEach(() => {
  mockState.config.clear();
  mockState.users.length = 0;
  vi.clearAllMocks();
  resetStripeClientForTests();
  process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  delete process.env.SCREAM_PLATFORM_FEE_BPS;
});

afterEach(() => {
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
});

// ── Revenue split ──────────────────────────────────────────────────────────

describe('computeRevenueSplit', () => {
  it('takes the 5% platform fee by default', () => {
    expect(computeRevenueSplit(500)).toEqual({
      grossCents: 500,
      platformFeeCents: 25,
      creatorCents: 475,
      feeBps: 500,
    });
    expect(computeRevenueSplit(5000)).toMatchObject({
      platformFeeCents: 250,
      creatorCents: 4750,
    });
  });

  it('rounds the fee to the nearest cent', () => {
    // $5.05 * 5% = 25.25c -> 25c; creator gets the remainder.
    expect(computeRevenueSplit(505)).toMatchObject({
      platformFeeCents: 25,
      creatorCents: 480,
    });
  });

  it('honours an explicit fee and clamps it', () => {
    expect(computeRevenueSplit(1000, 0)).toMatchObject({ platformFeeCents: 0, creatorCents: 1000 });
    expect(computeRevenueSplit(1000, 99999)).toMatchObject({ feeBps: 2000, platformFeeCents: 200 });
  });

  it('reads the fee from SCREAM_PLATFORM_FEE_BPS', () => {
    process.env.SCREAM_PLATFORM_FEE_BPS = '1000';
    expect(getPlatformFeeBps()).toBe(1000);
    expect(computeRevenueSplit(1000)).toMatchObject({ platformFeeCents: 100, creatorCents: 900 });
  });
});

describe('buildScreamCheckoutParams', () => {
  const base = {
    amountCents: 1000,
    donorName: 'Fan',
    message: 'Go!',
    successUrl: 'https://app.example.com/success',
    cancelUrl: 'https://app.example.com/cancel',
  };

  it('builds a destination charge for an onboarded creator', () => {
    const { sessionParams, payoutRoute, split } = buildScreamCheckoutParams({
      ...base,
      streamer: { uid: 'creator1', stripeConnectAccountId: 'acct_123', connectChargesEnabled: true },
    });
    expect(payoutRoute).toBe('connect');
    expect(split).toMatchObject({ grossCents: 1000, platformFeeCents: 50, creatorCents: 950 });
    expect(sessionParams.payment_intent_data).toMatchObject({
      application_fee_amount: 50,
      transfer_data: { destination: 'acct_123' },
    });
    expect(sessionParams.metadata).toMatchObject({
      type: 'chatscream',
      streamerUid: 'creator1',
      payoutRoute: 'connect',
    });
  });

  it('falls back to platform_hold without an onboarded account', () => {
    const { sessionParams, payoutRoute } = buildScreamCheckoutParams({
      ...base,
      streamer: { uid: 'creator1' },
    });
    expect(payoutRoute).toBe('platform_hold');
    expect(sessionParams.payment_intent_data).not.toHaveProperty('application_fee_amount');
    expect(sessionParams.payment_intent_data).not.toHaveProperty('transfer_data');
    expect(sessionParams.metadata).toMatchObject({ payoutRoute: 'platform_hold' });
  });

  it('falls back to platform_hold when charges are not enabled yet', () => {
    const { payoutRoute } = buildScreamCheckoutParams({
      ...base,
      streamer: {
        uid: 'creator1',
        stripeConnectAccountId: 'acct_123',
        connectChargesEnabled: false,
      },
    });
    expect(payoutRoute).toBe('platform_hold');
  });
});

// ── Connect helpers (fake Stripe client) ───────────────────────────────────

describe('Stripe Connect helpers', () => {
  it('creates an Express account with card payments + transfers', async () => {
    fakeStripe.accounts.create.mockResolvedValueOnce({ id: 'acct_new' });
    const account = await createConnectAccount(fakeStripe as never, {
      uid: 'creator1',
      email: 'creator@example.com',
    });
    expect(account.id).toBe('acct_new');
    expect(fakeStripe.accounts.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'express',
        email: 'creator@example.com',
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
      }),
    );
  });

  it('creates an onboarding link and reads account status', async () => {
    fakeStripe.accountLinks.create.mockResolvedValueOnce({
      url: 'https://connect.stripe.test/onboard',
    });
    const link = await createAccountLink(fakeStripe as never, {
      accountId: 'acct_123',
      returnUrl: 'https://app.example.com/done',
      refreshUrl: 'https://app.example.com/refresh',
    });
    expect(link.url).toContain('connect.stripe.test');
    expect(fakeStripe.accountLinks.create).toHaveBeenCalledWith(
      expect.objectContaining({ account: 'acct_123', type: 'account_onboarding' }),
    );

    fakeStripe.accounts.retrieve.mockResolvedValueOnce({
      id: 'acct_123',
      charges_enabled: true,
      payouts_enabled: true,
      details_submitted: true,
      requirements: { currently_due: [] },
    });
    const status = await getConnectAccountStatus(fakeStripe as never, 'acct_123');
    expect(status).toMatchObject({
      onboardingComplete: true,
      chargesEnabled: true,
      payoutsEnabled: true,
    });

    fakeStripe.accounts.retrieve.mockResolvedValueOnce({
      id: 'acct_123',
      charges_enabled: false,
      payouts_enabled: false,
      details_submitted: true,
      requirements: { currently_due: ['individual.verification.document'] },
    });
    const incomplete = await getConnectAccountStatus(fakeStripe as never, 'acct_123');
    expect(incomplete.onboardingComplete).toBe(false);
    expect(incomplete.requirementsDue).toEqual(['individual.verification.document']);
  });

  it('lists and normalizes payouts on the connected account', async () => {
    fakeStripe.payouts.list.mockResolvedValueOnce({
      data: [
        {
          id: 'po_1',
          amount: 4750,
          currency: 'usd',
          status: 'paid',
          arrival_date: 1790000000,
          created: 1789900000,
          method: 'standard',
        },
      ],
    });
    const payouts = await listConnectPayouts(fakeStripe as never, 'acct_123');
    expect(payouts).toHaveLength(1);
    expect(payouts[0]).toMatchObject({ id: 'po_1', amountCents: 4750, status: 'paid' });
    expect(fakeStripe.payouts.list).toHaveBeenCalledWith(
      { limit: 20 },
      { stripeAccount: 'acct_123' },
    );
  });

  it('creates refunds with an idempotency key', async () => {
    fakeStripe.refunds.create.mockResolvedValueOnce({ id: 're_1', amount: 1000 });
    await createScreamRefund(fakeStripe as never, {
      paymentIntentId: 'pi_1',
      idempotencyKey: 'refund:cs_1:full',
    });
    expect(fakeStripe.refunds.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_1' },
      { idempotencyKey: 'refund:cs_1:full' },
    );
  });
});

// ── Ledger ─────────────────────────────────────────────────────────────────

const memoryStore = () => {
  const map = new Map<string, unknown>();
  return {
    load: async (key: string) => map.get(key),
    save: async (key: string, value: unknown) => {
      map.set(key, value);
    },
  };
};

describe('scream ledger', () => {
  it('records a donation and reports the split in the summary', async () => {
    const ledger = createScreamLedger(memoryStore());
    const { transaction, duplicate } = await ledger.recordDonation({
      streamerUid: 'creator1',
      donorName: 'Fan',
      message: 'Go!',
      amountCents: 1000,
      platformFeeCents: 50,
      creatorCents: 950,
      payoutRoute: 'connect',
      stripeSessionId: 'cs_1',
      stripePaymentIntentId: 'pi_1',
      stripeChargeId: 'ch_1',
    });
    expect(duplicate).toBe(false);
    expect(transaction.status).toBe('paid');

    const summary = await ledger.getSummary('creator1');
    expect(summary).toMatchObject({
      count: 1,
      grossCents: 1000,
      platformFeeCents: 50,
      creatorCents: 950,
      netCreatorCents: 950,
      pendingPayoutCents: 950,
      paidOutCents: 0,
      heldCents: 0,
    });
  });

  it('is idempotent on the checkout session id', async () => {
    const ledger = createScreamLedger(memoryStore());
    const input = {
      streamerUid: 'creator1',
      donorName: 'Fan',
      message: '',
      amountCents: 500,
      platformFeeCents: 25,
      creatorCents: 475,
      payoutRoute: 'platform_hold',
      stripeSessionId: 'cs_dup',
      stripePaymentIntentId: 'pi_1',
      stripeChargeId: 'ch_1',
    };
    await ledger.recordDonation(input);
    const second = await ledger.recordDonation(input);
    expect(second.duplicate).toBe(true);
    const summary = await ledger.getSummary('creator1');
    expect(summary.count).toBe(1);
    expect(summary.heldCents).toBe(475);
  });

  it('applies incremental and cumulative refunds without double-counting', async () => {
    const ledger = createScreamLedger(memoryStore());
    await ledger.recordDonation({
      streamerUid: 'creator1',
      donorName: 'Fan',
      message: '',
      amountCents: 1000,
      platformFeeCents: 50,
      creatorCents: 950,
      payoutRoute: 'connect',
      stripeSessionId: 'cs_1',
      stripePaymentIntentId: 'pi_1',
      stripeChargeId: 'ch_1',
    });

    // Dashboard partial refund: $5 of $10.
    const partial = await ledger.recordRefund({
      streamerUid: 'creator1',
      stripePaymentIntentId: 'pi_1',
      refundId: 're_1',
      amountCents: 500,
      reason: 'creator_refund',
    });
    expect(partial.transaction?.status).toBe('partially_refunded');
    expect(partial.refundedCentsApplied).toBe(500);

    // Same refund id again: no-op.
    const replay = await ledger.recordRefund({
      streamerUid: 'creator1',
      stripePaymentIntentId: 'pi_1',
      refundId: 're_1',
      amountCents: 500,
      reason: 'creator_refund',
    });
    expect(replay.duplicate).toBe(true);
    expect(replay.refundedCentsApplied).toBe(0);

    // Webhook reports Stripe's cumulative amount_refunded ($10): sets the
    // total to $10, applying only the remaining $5 increment.
    const full = await ledger.recordRefund({
      streamerUid: 'creator1',
      stripePaymentIntentId: 'pi_1',
      refundId: 're_2',
      amountCents: 1000,
      amountCentsIsCumulative: true,
      reason: 'stripe_refund',
    });
    expect(full.transaction?.status).toBe('refunded');
    expect(full.refundedCentsApplied).toBe(500);

    const summary = await ledger.getSummary('creator1');
    expect(summary.refundedCents).toBe(1000);
    expect(summary.netCreatorCents).toBe(0);
    expect(summary.refundCount).toBe(1);
  });

  it('tracks payouts against pending creator earnings', async () => {
    const ledger = createScreamLedger(memoryStore());
    await ledger.recordDonation({
      streamerUid: 'creator1',
      donorName: 'Fan',
      message: '',
      amountCents: 5000,
      platformFeeCents: 250,
      creatorCents: 4750,
      payoutRoute: 'connect',
      stripeSessionId: 'cs_1',
      stripePaymentIntentId: 'pi_1',
      stripeChargeId: 'ch_1',
    });
    await ledger.recordPayout({
      streamerUid: 'creator1',
      payoutId: 'po_1',
      amountCents: 4750,
      status: 'paid',
      arrivalDate: '2026-12-05T00:00:00.000Z',
    });
    const summary = await ledger.getSummary('creator1');
    expect(summary.paidOutCents).toBe(4750);
    expect(summary.pendingPayoutCents).toBe(0);
    expect(await ledger.listPayouts('creator1')).toHaveLength(1);
  });

  it('lists newest transactions first and filters by status', async () => {
    const ledger = createScreamLedger(memoryStore());
    for (const [sessionId, amount] of [
      ['cs_1', 500],
      ['cs_2', 1000],
    ] as const) {
      await ledger.recordDonation({
        streamerUid: 'creator1',
        donorName: 'Fan',
        message: '',
        amountCents: amount,
        platformFeeCents: 25,
        creatorCents: amount - 25,
        payoutRoute: 'connect',
        stripeSessionId: sessionId,
        stripePaymentIntentId: `pi_${sessionId}`,
        stripeChargeId: `ch_${sessionId}`,
      });
    }
    await ledger.recordRefund({
      streamerUid: 'creator1',
      stripeSessionId: 'cs_1',
      refundId: 're_1',
      amountCents: 500,
    });
    const all = await ledger.listTransactions('creator1');
    expect(all[0].stripeSessionId).toBe('cs_2');
    expect(await ledger.listTransactions('creator1', { status: 'refunded' })).toHaveLength(1);
    expect(await ledger.listTransactions('creator1', { status: 'paid' })).toHaveLength(1);
  });
});

// ── Moderation queue ───────────────────────────────────────────────────────

describe('scream moderation queue', () => {
  const alert = (overrides: Record<string, unknown> = {}) => ({
    id: 'scream_1',
    donorName: 'Fan',
    amount: 10,
    message: 'Great show!',
    tier: 'loud',
    streamerId: 'creator1',
    timestamp: new Date().toISOString(),
    ...overrides,
  });

  it('auto-approves a clean donation in auto mode', () => {
    const queue = createScreamQueue({ now: () => 1_000_000 });
    const item = queue.enqueue('creator1', alert());
    expect(item.status).toBe('approved');
    expect(item.flags).toEqual([]);
    expect(item.riskScore).toBe(0);
    expect(queue.nextApproved('creator1')?.id).toBe('scream_1');
  });

  it('holds clean donations in review mode', () => {
    const queue = createScreamQueue({ now: () => 1_000_000 });
    queue.setMode('creator1', 'review');
    const item = queue.enqueue('creator1', alert());
    expect(item.status).toBe('pending');
    expect(queue.nextApproved('creator1')).toBeNull();
    expect(queue.approve('creator1', 'scream_1')?.status).toBe('approved');
  });

  it('blocks a velocity burst and rejects it outright', () => {
    const now = 1_000_000;
    const queue = createScreamQueue({ now: () => now });
    const recent = Array.from({ length: 5 }, (_, i) => ({
      donorName: 'Fan',
      amountCents: 500,
      message: `msg ${i}`,
      createdAtMs: now - i * 5_000,
    }));
    const item = queue.enqueue('creator1', alert(), recent);
    expect(item.status).toBe('rejected');
    expect(item.flags).toContain('velocity_block');
    expect(item.rejectionReason).toContain('fraud');
  });

  it('holds a profanity-flagged donation for the director', () => {
    const queue = createScreamQueue({ now: () => 1_000_000 });
    const item = queue.enqueue('creator1', alert({ message: 'This is shit!' }));
    expect(item.status).toBe('pending');
    expect(item.flags).toContain('profanity');
    expect(item.screenedMessage).toBe('This is ****!');
    expect(queue.reject('creator1', 'scream_1', 'director')?.status).toBe('rejected');
  });

  it('emergency mute holds approved alerts until unmuted', () => {
    const queue = createScreamQueue({ now: () => 1_000_000 });
    queue.setMuted('creator1', true);
    expect(queue.isMuted('creator1')).toBe(true);
    const item = queue.enqueue('creator1', alert());
    expect(item.status).toBe('approved');
    expect(queue.getState('creator1')).toMatchObject({ muted: true, pendingCount: 0 });
    queue.setMuted('creator1', false);
    expect(queue.nextApproved('creator1')?.id).toBe('scream_1');
  });

  it('marks alerts aired and tracks queue state', () => {
    const queue = createScreamQueue({ now: () => 1_000_000 });
    queue.enqueue('creator1', alert());
    expect(queue.markAired('creator1', 'scream_1')?.status).toBe('aired');
    expect(queue.nextApproved('creator1')).toBeNull();
    expect(queue.getState('creator1')).toMatchObject({ mode: 'auto', muted: false });
  });
});

// ── Billing router over HTTP ───────────────────────────────────────────────

const startBillingServer = async (users: Array<{ uid: string; profile: Record<string, unknown> }>) => {
  const { createBillingRouter } = await import('../billing.js');
  const app = express();
  app.use(express.json());
  const requireAuth = (req: any, res: any, next: any) => {
    const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
    if (!token) return res.status(401).json({ message: 'Missing authorization token.' });
    req.auth = { profile: { uid: token } };
    next();
  };
  const getUserByUid = async (uid: string) => users.find((u) => u.uid === uid) || null;
  const putUser = async (record: { uid: string; profile: Record<string, unknown> }) => {
    const index = users.findIndex((u) => u.uid === record.uid);
    if (index >= 0) users[index] = record as never;
    else users.push(record as never);
    return record;
  };
  app.use('/api/billing', createBillingRouter({ getUserByUid, putUser, requireAuth }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind test server');
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
};

describe('billing router (Connect)', () => {
  it('onboards a creator: creates the account and returns the Stripe link', async () => {
    const users = [{ uid: 'creator1', profile: { uid: 'creator1', email: 'c@example.com' } }];
    fakeStripe.accounts.create.mockResolvedValueOnce({ id: 'acct_new' });
    fakeStripe.accountLinks.create.mockResolvedValueOnce({
      url: 'https://connect.stripe.test/onboard',
    });
    const { server, baseUrl } = await startBillingServer(users);
    try {
      const res = await fetch(`${baseUrl}/api/billing/connect/onboard`, {
        method: 'POST',
        headers: { Authorization: 'Bearer creator1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          returnUrl: 'https://app.example.com/done',
          refreshUrl: 'https://app.example.com/refresh',
        }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toMatchObject({
        url: 'https://connect.stripe.test/onboard',
        accountId: 'acct_new',
      });
      expect(users[0].profile.stripeConnectAccountId).toBe('acct_new');
    } finally {
      server.close();
    }
  });

  it('reports live Connect status and persists the snapshot', async () => {
    const users = [
      {
        uid: 'creator1',
        profile: { uid: 'creator1', stripeConnectAccountId: 'acct_123' },
      },
    ];
    fakeStripe.accounts.retrieve.mockResolvedValueOnce({
      id: 'acct_123',
      charges_enabled: true,
      payouts_enabled: true,
      details_submitted: true,
      requirements: { currently_due: [] },
    });
    const { server, baseUrl } = await startBillingServer(users);
    try {
      const res = await fetch(`${baseUrl}/api/billing/connect/status`, {
        headers: { Authorization: 'Bearer creator1' },
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toMatchObject({
        connected: true,
        live: true,
        status: { onboardingComplete: true, chargesEnabled: true },
      });
      expect(
        (users[0].profile.stripeConnectStatus as { onboardingComplete: boolean })
          .onboardingComplete,
      ).toBe(true);
    } finally {
      server.close();
    }
  });

  it('returns connected:false with no Connect account', async () => {
    const users = [{ uid: 'creator1', profile: { uid: 'creator1' } }];
    const { server, baseUrl } = await startBillingServer(users);
    try {
      const res = await fetch(`${baseUrl}/api/billing/connect/status`, {
        headers: { Authorization: 'Bearer creator1' },
      });
      expect(await res.json()).toEqual({ connected: false });
    } finally {
      server.close();
    }
  });

  it('creates a destination-charge checkout for an onboarded creator', async () => {
    const users = [
      {
        uid: 'creator1',
        profile: {
          uid: 'creator1',
          stripeConnectAccountId: 'acct_123',
          stripeConnectStatus: { chargesEnabled: true },
        },
      },
    ];
    fakeStripe.checkout.sessions.create.mockResolvedValueOnce({
      url: 'https://checkout.stripe.test/session',
    });
    const { server, baseUrl } = await startBillingServer(users);
    try {
      const res = await fetch(`${baseUrl}/api/billing/chatscream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          streamerUid: 'creator1',
          donorName: 'Fan',
          message: 'Go!',
          amountCents: 1000,
          successUrl: 'https://app.example.com/success',
          cancelUrl: 'https://app.example.com/cancel',
        }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.payoutRoute).toBe('connect');
      expect(fakeStripe.checkout.sessions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          payment_intent_data: expect.objectContaining({
            application_fee_amount: 50,
            transfer_data: { destination: 'acct_123' },
          }),
        }),
      );
    } finally {
      server.close();
    }
  });

  it('creates a platform-collected checkout when onboarding is incomplete', async () => {
    const users = [{ uid: 'creator1', profile: { uid: 'creator1' } }];
    fakeStripe.checkout.sessions.create.mockResolvedValueOnce({
      url: 'https://checkout.stripe.test/session',
    });
    const { server, baseUrl } = await startBillingServer(users);
    try {
      const res = await fetch(`${baseUrl}/api/billing/chatscream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          streamerUid: 'creator1',
          donorName: 'Fan',
          message: 'Go!',
          amountCents: 500,
          successUrl: 'https://app.example.com/success',
          cancelUrl: 'https://app.example.com/cancel',
        }),
      });
      expect(res.status).toBe(200);
      expect((await res.json()).payoutRoute).toBe('platform_hold');
      const params = fakeStripe.checkout.sessions.create.mock.calls[0][0];
      expect(params.payment_intent_data).not.toHaveProperty('application_fee_amount');
      expect(params.metadata.payoutRoute).toBe('platform_hold');
    } finally {
      server.close();
    }
  });

  it('refunds a donation and updates the ledger', async () => {
    const users = [{ uid: 'creator1', profile: { uid: 'creator1' } }];
    const { getSharedScreamLedger } = await import('../screamLedger.js');
    await getSharedScreamLedger().recordDonation({
      streamerUid: 'creator1',
      donorName: 'Fan',
      message: 'Go!',
      amountCents: 1000,
      platformFeeCents: 50,
      creatorCents: 950,
      payoutRoute: 'connect',
      stripeSessionId: 'cs_refund',
      stripePaymentIntentId: 'pi_refund',
      stripeChargeId: 'ch_refund',
    });
    fakeStripe.refunds.create.mockResolvedValueOnce({ id: 're_1', amount: 1000 });
    const { server, baseUrl } = await startBillingServer(users);
    try {
      const res = await fetch(`${baseUrl}/api/billing/connect/refund`, {
        method: 'POST',
        headers: { Authorization: 'Bearer creator1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ transactionId: 'cs_refund', reason: 'test refund' }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.transaction.status).toBe('refunded');
      expect(data.refundId).toBe('re_1');
      expect(fakeStripe.refunds.create).toHaveBeenCalledWith(
        { payment_intent: 'pi_refund' },
        { idempotencyKey: 'refund:cs_refund:full' },
      );
      const summary = await getSharedScreamLedger().getSummary('creator1');
      expect(summary.refundedCents).toBe(1000);
    } finally {
      server.close();
    }
  });

  it('answers 503 for Connect onboarding when Stripe is not configured', async () => {
    delete process.env.STRIPE_SECRET_KEY;
    resetStripeClientForTests();
    const users = [{ uid: 'creator1', profile: { uid: 'creator1' } }];
    const { server, baseUrl } = await startBillingServer(users);
    try {
      const res = await fetch(`${baseUrl}/api/billing/connect/onboard`, {
        method: 'POST',
        headers: { Authorization: 'Bearer creator1', 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(503);
    } finally {
      server.close();
    }
  });
});

// ── Webhook handler ────────────────────────────────────────────────────────

const signEvent = (payload: Record<string, unknown>) => {
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', WEBHOOK_SECRET)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  return { body: Buffer.from(body), signature: `t=${timestamp},v1=${signature}` };
};

const mockRes = () => {
  const res: any = { statusCode: 200, body: null };
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: unknown) => {
    res.body = body;
    return res;
  };
  return res;
};

describe('Stripe webhook (scream monetization)', () => {
  it('records a paid scream, credits the leaderboard, and airs the alert', async () => {
    const { createStripeWebhookHandler } = await import('../webhooks/stripe.js');
    const handler = createStripeWebhookHandler({
      getUserByUid: async () => null,
      putUser: async () => undefined,
    });
    const streamerUid = 'creator-webhook-1';
    const { body, signature } = signEvent({
      id: 'evt_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_webhook_1',
          customer: 'cus_1',
          payment_intent: 'pi_webhook_1',
          metadata: {
            type: 'chatscream',
            streamerUid,
            donorName: 'Fan',
            message: 'Great show!',
            amountCents: '1000',
            platformFeeCents: '50',
            creatorCents: '950',
            payoutRoute: 'connect',
          },
        },
      },
    });
    const res = mockRes();
    await handler({ headers: { 'stripe-signature': signature }, body }, res);
    expect(res.statusCode).toBe(200);
    expect(mockState.updateLeaderboardEntry).toHaveBeenCalledWith(streamerUid, 10, expect.any(String));
    expect(mockState.broadcastScreamAlert).toHaveBeenCalledWith(
      streamerUid,
      expect.objectContaining({ donorName: 'Fan', amount: 10 }),
    );
    expect(mockState.broadcastScreamQueued).not.toHaveBeenCalled();
    const { getSharedScreamLedger } = await import('../screamLedger.js');
    const summary = await getSharedScreamLedger().getSummary(streamerUid);
    expect(summary).toMatchObject({ count: 1, grossCents: 1000, creatorCents: 950 });
  });

  it('does not double-record a redelivered checkout event', async () => {
    const { createStripeWebhookHandler } = await import('../webhooks/stripe.js');
    const handler = createStripeWebhookHandler({
      getUserByUid: async () => null,
      putUser: async () => undefined,
    });
    const streamerUid = 'creator-webhook-2';
    const event = {
      id: 'evt_2',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_webhook_2',
          customer: 'cus_1',
          payment_intent: 'pi_webhook_2',
          metadata: {
            type: 'chatscream',
            streamerUid,
            donorName: 'Fan',
            message: 'Hi',
            amountCents: '500',
            platformFeeCents: '25',
            creatorCents: '475',
            payoutRoute: 'platform_hold',
          },
        },
      },
    };
    for (let i = 0; i < 2; i++) {
      const { body, signature } = signEvent(event);
      const res = mockRes();
      await handler({ headers: { 'stripe-signature': signature }, body }, res);
      expect(res.statusCode).toBe(200);
    }
    expect(mockState.updateLeaderboardEntry).toHaveBeenCalledTimes(1);
    const { getSharedScreamLedger } = await import('../screamLedger.js');
    expect((await getSharedScreamLedger().getSummary(streamerUid)).count).toBe(1);
  });

  it('holds a fraud-flagged scream for the director instead of airing it', async () => {
    const { createStripeWebhookHandler } = await import('../webhooks/stripe.js');
    const handler = createStripeWebhookHandler({
      getUserByUid: async () => null,
      putUser: async () => undefined,
    });
    const streamerUid = 'creator-webhook-3';
    const { body, signature } = signEvent({
      id: 'evt_3',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_webhook_3',
          customer: 'cus_1',
          payment_intent: 'pi_webhook_3',
          metadata: {
            type: 'chatscream',
            streamerUid,
            donorName: 'Spammer',
            message: 'This is shit!',
            amountCents: '500',
            platformFeeCents: '25',
            creatorCents: '475',
            payoutRoute: 'platform_hold',
          },
        },
      },
    });
    const res = mockRes();
    await handler({ headers: { 'stripe-signature': signature }, body }, res);
    expect(res.statusCode).toBe(200);
    expect(mockState.broadcastScreamAlert).not.toHaveBeenCalled();
    expect(mockState.broadcastScreamQueued).toHaveBeenCalledWith(
      streamerUid,
      expect.objectContaining({ status: 'pending', flags: expect.arrayContaining(['profanity']) }),
    );
    // Money is still recorded — the donation is held, not lost.
    const { getSharedScreamLedger } = await import('../screamLedger.js');
    expect((await getSharedScreamLedger().getSummary(streamerUid)).count).toBe(1);
  });

  it('rejects events with a bad signature', async () => {
    const { createStripeWebhookHandler } = await import('../webhooks/stripe.js');
    const handler = createStripeWebhookHandler({
      getUserByUid: async () => null,
      putUser: async () => undefined,
    });
    const res = mockRes();
    await handler(
      {
        headers: { 'stripe-signature': 't=1,v1=deadbeef' },
        body: Buffer.from(JSON.stringify({ type: 'checkout.session.completed' })),
      },
      res,
    );
    expect(res.statusCode).toBe(400);
  });

  it('updates the stored Connect snapshot on account.updated', async () => {
    mockState.users.push({
      uid: 'creator-conn-1',
      profile: { uid: 'creator-conn-1', stripeConnectAccountId: 'acct_999' },
    });
    const { createStripeWebhookHandler } = await import('../webhooks/stripe.js');
    const putUser = vi.fn(async (record: unknown) => record);
    const handler = createStripeWebhookHandler({
      getUserByUid: async (uid: string) =>
        mockState.users.find((u) => u.uid === uid) || null,
      putUser,
    });
    const { body, signature } = signEvent({
      id: 'evt_4',
      type: 'account.updated',
      data: {
        object: {
          id: 'acct_999',
          charges_enabled: true,
          payouts_enabled: true,
          details_submitted: true,
          requirements: { currently_due: [] },
        },
      },
    });
    const res = mockRes();
    await handler({ headers: { 'stripe-signature': signature }, body }, res);
    expect(res.statusCode).toBe(200);
    expect(putUser).toHaveBeenCalledWith(
      expect.objectContaining({
        profile: expect.objectContaining({
          stripeConnectStatus: expect.objectContaining({
            onboardingComplete: true,
            chargesEnabled: true,
          }),
        }),
      }),
    );
  });

  it('records a Connect payout from payout.paid', async () => {
    mockState.users.push({
      uid: 'creator-payout-1',
      profile: { uid: 'creator-payout-1', stripeConnectAccountId: 'acct_pay' },
    });
    const { createStripeWebhookHandler } = await import('../webhooks/stripe.js');
    const handler = createStripeWebhookHandler({
      getUserByUid: async () => null,
      putUser: async () => undefined,
    });
    const { body, signature } = signEvent({
      id: 'evt_5',
      type: 'payout.paid',
      account: 'acct_pay',
      data: {
        object: {
          id: 'po_webhook_1',
          amount: 4750,
          status: 'paid',
          arrival_date: 1790000000,
        },
      },
    });
    const res = mockRes();
    await handler({ headers: { 'stripe-signature': signature }, body }, res);
    expect(res.statusCode).toBe(200);
    const { getSharedScreamLedger } = await import('../screamLedger.js');
    const payouts = await getSharedScreamLedger().listPayouts('creator-payout-1');
    expect(payouts).toHaveLength(1);
    expect(payouts[0]).toMatchObject({ id: 'po_webhook_1', amountCents: 4750 });
  });
});
