// @vitest-environment node
// Item 21: billing router — /plans catalog, /usage quotas, and checkout
// price validation (mock Stripe; no live Stripe calls).
process.env.AUDIT_LOG_DISABLED = '1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';

const state = vi.hoisted(() => ({
  users: new Map(),
  stripeCalls: [],
  putCalls: [],
}));

vi.mock('../screamRevenue.js', () => ({
  getStripeClient: vi.fn(async () => state.stripe),
  buildScreamCheckoutParams: vi.fn(() => ({ sessionParams: {}, payoutRoute: 'platform_hold' })),
  createConnectAccount: vi.fn(),
  createAccountLink: vi.fn(),
  getConnectAccountStatus: vi.fn(),
  listConnectPayouts: vi.fn(),
  createScreamRefund: vi.fn(),
}));

vi.mock('../screamLedger.js', () => ({
  getSharedScreamLedger: () => ({
    listTransactions: async () => [],
    getSummary: async () => ({}),
  }),
}));

const { createBillingRouter, buildPriceToPlanMap } = await import('../billing.js');

const requireAuth = (req, _res, next) => {
  const token = String(req.headers?.authorization || '');
  if (token !== 'Bearer tok-user-1') {
    return _res.status(401).json({ message: 'Missing authorization token.' });
  }
  req.auth = { profile: { uid: 'user-1' } };
  return next();
};

const getUserByUid = async (uid) => state.users.get(uid) || null;
const putUser = async (record) => {
  state.putCalls.push(record);
  state.users.set(record.uid, record);
};

const makeUser = (plan) => ({
  uid: 'user-1',
  email: 'creator@example.com',
  profile: {
    uid: 'user-1',
    email: 'creator@example.com',
    subscription: { plan, status: 'active', currentPeriodEnd: '2027-01-01T00:00:00.000Z' },
  },
});

describe('buildPriceToPlanMap', () => {
  it('keeps legacy prices out of new checkout', () => {
    const map = buildPriceToPlanMap({
      STRIPE_PRICE_PROFESSIONAL_8000: 'price_prof_live',
      STRIPE_PRICE_CREATOR_999: '',
      STRIPE_PRICE_BROADCAST: 'price_placeholder_broadcast',
    });
    expect(map['price_1U4uH8Q38lVRBBaogRLIp28w']).toBeUndefined();
    expect(map['price_prof_live']).toBe('professional');
    expect(map['price_placeholder_broadcast']).toBeUndefined();
  });
});

describe('billing router (item 21 endpoints)', () => {
  let server;
  let base;

  const start = async (getCloudUsage) => {
    const app = express();
    app.use(express.json());
    app.use(
      '/api/billing',
      createBillingRouter({ getUserByUid, putUser, requireAuth, getCloudUsage }),
    );
    server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
  };

  beforeEach(() => {
    state.users.clear();
    state.putCalls.length = 0;
    state.stripe = {
      prices: { retrieve: vi.fn(async () => ({ active: true, currency: 'usd', unit_amount: 8000, recurring: { interval: 'month', interval_count: 1 } })) },
      customers: {
        create: vi.fn(async () => ({ id: 'cus_test_1' })),
      },
      checkout: {
        sessions: {
          create: vi.fn(async (params) => {
            state.stripeCalls.push(params);
            return { url: 'https://checkout.stripe.test/session-1' };
          }),
        },
      },
    };
    delete process.env.STRIPE_PRICE_CREATOR_999;
    delete process.env.STRIPE_PRICE_PROFESSIONAL;
    delete process.env.STRIPE_PRICE_BROADCAST;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
  });

  it('GET /plans lists six tiers with checkoutReady false until configured', async () => {
    await start();
    const res = await fetch(`${base}/api/billing/plans`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.currency).toBe('USD');
    expect(data.plans.map((p) => p.id)).toEqual([
      'free', 'starter', 'creator', 'broadcaster', 'professional', 'enterprise-studio',
    ]);
    expect(data.plans.map((p) => p.price)).toEqual([0, 8, 20, 45, 80, null]);
    expect(data.plans.every((p) => p.checkoutReady === false)).toBe(true);
    expect(data.plans.find((p) => p.id === 'professional').limits.cloudHours).toBe(8);
  });

  it('GET /plans reports checkoutReady true once a price is configured', async () => {
    vi.stubEnv('STRIPE_PRICE_PROFESSIONAL_8000', 'price_prof_live');
    await start();
    const res = await fetch(`${base}/api/billing/plans`);
    const data = await res.json();
    expect(data.plans.find((p) => p.id === 'professional').checkoutReady).toBe(true);
    expect(data.plans.find((p) => p.id === 'professional').stripePriceId).toBe('price_prof_live');
    expect(data.plans.find((p) => p.id === 'creator').checkoutReady).toBe(false);
  });

  it('GET /usage requires auth and reports server-true cloud hours plus quotas', async () => {
    state.users.set('user-1', makeUser('professional'));
    await start(async () => ({ cloudHoursUsed: 6, cloudHoursResetAt: '2027-01-01T00:00:00.000Z' }));
    const anon = await fetch(`${base}/api/billing/usage`);
    expect(anon.status).toBe(401);

    const res = await fetch(`${base}/api/billing/usage?destinations=5&savedScenes=2`, {
      headers: { Authorization: 'Bearer tok-user-1' },
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.plan).toBe('professional');
    expect(data.planName).toBe('Professional');
    expect(data.cloudHours).toMatchObject({ used: 6, included: 8, remaining: 2 });
    expect(data.quotas.destinations).toMatchObject({ used: 5, limit: 5, allowed: false });
    expect(data.quotas.savedScenes).toMatchObject({ used: 2, unlimited: true });
    expect(data.quotas.remoteCameras.used).toBeNull(); // untracked, not guessed
    expect(data.subscription).toMatchObject({ status: 'active' });
  });

  it('GET /usage falls back to Free for a legacy-unknown stored plan', async () => {
    state.users.set('user-1', makeUser('nope'));
    await start(async () => ({ cloudHoursUsed: 0 }));
    const res = await fetch(`${base}/api/billing/usage`, {
      headers: { Authorization: 'Bearer tok-user-1' },
    });
    const data = await res.json();
    expect(data.plan).toBe('free');
    expect(data.quotas.cloudHours).toMatchObject({ used: 0, limit: 0 });
  });

  it('POST /create-checkout rejects the legacy price and validates the new price', async () => {
    vi.stubEnv('STRIPE_PRICE_PROFESSIONAL_8000', 'price_prof_live');
    state.users.set('user-1', makeUser('free'));
    await start();
    const body = (priceId) => ({
      priceId,
      userId: 'user-1',
      userEmail: 'creator@example.com',
      successUrl: 'https://chatscream.donmatthews.live/success',
      cancelUrl: 'https://chatscream.donmatthews.live/cancel',
    });

    const legacy = await fetch(`${base}/api/billing/create-checkout`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-user-1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body('price_1U4uH8Q38lVRBBaogRLIp28w')),
    });
    expect(legacy.status).toBe(400);

    const fresh = await fetch(`${base}/api/billing/create-checkout`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-user-1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body('price_prof_live')),
    });
    expect(fresh.status).toBe(200);
    state.stripe.prices.retrieve.mockResolvedValueOnce({ active: true, currency: 'usd', unit_amount: 1999, recurring: { interval: 'month', interval_count: 1 } });
    const mismatch = await fetch(`${base}/api/billing/create-checkout`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-user-1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body('price_prof_live')),
    });
    expect(mismatch.status).toBe(503);
    expect(state.stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
  });

  it('POST /create-checkout refuses unknown and placeholder prices', async () => {
    state.users.set('user-1', makeUser('free'));
    await start();
    const body = (priceId) => ({
      priceId,
      userId: 'user-1',
      userEmail: 'creator@example.com',
      successUrl: 'https://chatscream.donmatthews.live/success',
      cancelUrl: 'https://chatscream.donmatthews.live/cancel',
    });

    const unknown = await fetch(`${base}/api/billing/create-checkout`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-user-1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body('price_does_not_exist')),
    });
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).message).toMatch(/Unknown price/);

    const placeholder = await fetch(`${base}/api/billing/create-checkout`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-user-1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body('price_placeholder_professional')),
    });
    expect(placeholder.status).toBe(400);
    expect((await placeholder.json()).message).toMatch(/not on sale yet/);
  });
});
