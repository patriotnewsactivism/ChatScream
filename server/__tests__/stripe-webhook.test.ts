// @vitest-environment node
// Audit file writes disabled for tests (the webhook handler audits).
process.env.AUDIT_LOG_DISABLED = '1';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  createStripeWebhookHandler,
  createProcessedEventStore,
  verifyWebhookSignature,
} from '../webhooks/stripe.js';

const SECRET = 'whsec_test_secret';

const sign = (payload, { secret = SECRET, timestamp = Math.floor(Date.now() / 1000), extraV1 = [] } = {}) => {
  const signed = `${timestamp}.${payload}`;
  const sig = createHmac('sha256', secret).update(signed).digest('hex');
  return `t=${timestamp},v1=${[...extraV1, sig].join(',v1=')}`;
};

const makeRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(obj) {
      this.body = obj;
      return this;
    },
  };
  return res;
};

const checkoutEvent = (id) => ({
  id,
  type: 'checkout.session.completed',
  data: {
    object: {
      id: 'cs_test_123',
      client_reference_id: 'user-1',
      customer: 'cus_test_123',
      subscription: null,
      metadata: {},
    },
  },
});

describe('Stripe webhook (signature + idempotency)', () => {
  let prevSecret;
  beforeEach(() => {
    prevSecret = process.env.STRIPE_WEBHOOK_SECRET;
    process.env.STRIPE_WEBHOOK_SECRET = SECRET;
    delete process.env.STRIPE_SECRET_KEY; // no live Stripe client in tests
  });
  afterEach(() => {
    if (prevSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = prevSecret;
  });

  const deliver = async (handler, event, header) => {
    const payload = JSON.stringify(event);
    const req = {
      headers: { 'stripe-signature': header ?? sign(payload) },
      body: Buffer.from(payload),
    };
    const res = makeRes();
    await handler(req, res);
    return res;
  };

  it('verifies a valid signature and rejects a bad one', () => {
    const payload = JSON.stringify(checkoutEvent('evt_1'));
    expect(verifyWebhookSignature(Buffer.from(payload), sign(payload))).toMatchObject({ id: 'evt_1' });
    expect(verifyWebhookSignature(Buffer.from(payload), sign(payload, { secret: 'wrong' }))).toBeNull();
    expect(verifyWebhookSignature(Buffer.from(payload), '')).toBeNull();
    expect(verifyWebhookSignature(Buffer.from(payload), sign(payload, { timestamp: Math.floor(Date.now() / 1000) - 301 }))).toBeNull();
  });

  it('accepts when any of several v1 signatures matches (key rotation)', () => {
    const payload = JSON.stringify(checkoutEvent('evt_1'));
    const wrong = createHmac('sha256', 'old-key').update(`${Math.floor(Date.now() / 1000)}.${payload}`).digest('hex');
    expect(verifyWebhookSignature(Buffer.from(payload), sign(payload, { extraV1: [wrong] }))).toMatchObject({ id: 'evt_1' });
  });

  it('fails closed when no webhook secret is configured', () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    const payload = JSON.stringify(checkoutEvent('evt_1'));
    expect(verifyWebhookSignature(Buffer.from(payload), sign(payload))).toBeNull();
  });

  it('processes an event once and acknowledges (not re-applies) a redelivery', async () => {
    const putUser = vi.fn(async () => {});
    const handler = createStripeWebhookHandler({
      getUserByUid: async () => ({ uid: 'user-1', profile: { subscription: { plan: 'free', status: 'active' } } }),
      putUser,
      processedEvents: createProcessedEventStore(),
    });
    const event = checkoutEvent('evt_dup_1');
    const first = await deliver(handler, event);
    expect(first.statusCode).toBe(200);
    expect(first.body).toEqual({ received: true });
    expect(putUser).toHaveBeenCalledTimes(1);

    const second = await deliver(handler, event);
    expect(second.statusCode).toBe(200);
    expect(second.body).toEqual({ received: true, duplicate: true });
    expect(putUser).toHaveBeenCalledTimes(1); // not re-applied

    // A different event id is processed normally.
    const third = await deliver(handler, checkoutEvent('evt_dup_2'));
    expect(third.body).toEqual({ received: true });
    expect(putUser).toHaveBeenCalledTimes(2);
  });

  it('does not mark a failed handler as processed, so Stripe redelivery retries it', async () => {
    const putUser = vi.fn(async () => {
      throw new Error('store down');
    });
    const processedEvents = createProcessedEventStore();
    const handler = createStripeWebhookHandler({
      getUserByUid: async () => ({ uid: 'user-1', profile: {} }),
      putUser,
      processedEvents,
    });
    const event = checkoutEvent('evt_fail_1');
    const res = await deliver(handler, event);
    expect(res.statusCode).toBe(500);
    expect(processedEvents.has('evt_fail_1')).toBe(false);
  });

  it('rejects an unsigned delivery with 400', async () => {
    const handler = createStripeWebhookHandler({ getUserByUid: async () => null, putUser: async () => {} });
    const res = await deliver(handler, checkoutEvent('evt_2'), '');
    expect(res.statusCode).toBe(400);
  });
});
