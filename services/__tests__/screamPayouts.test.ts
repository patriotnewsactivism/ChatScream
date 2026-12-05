/**
 * Chat Screamer monetization API client (item 20) — fetch-mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatCents,
  getConnectStatus,
  listConnectPayouts,
  listScreamTransactions,
  refundScreamDonation,
  startConnectOnboarding,
} from '../screamPayouts';

const fetchMock = vi.fn();

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('screamPayouts client', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('VITE_API_BASE_URL', 'https://backend.chatscream.live');
  });

  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('fetches Connect status with the auth token', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        connected: true,
        accountId: 'acct_123',
        live: true,
        status: { onboardingComplete: true, chargesEnabled: true, payoutsEnabled: true },
      }),
    );
    const result = await getConnectStatus('token_abc');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://backend.chatscream.live/api/billing/connect/status',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer token_abc' }),
      }),
    );
    expect(result).toMatchObject({ connected: true, accountId: 'acct_123' });
  });

  it('starts Connect onboarding with return/refresh URLs', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ url: 'https://connect.stripe.test/onboard', accountId: 'acct_new' }),
    );
    const result = await startConnectOnboarding(
      'token_abc',
      'https://app.example.com/done',
      'https://app.example.com/refresh',
    );
    expect(result.url).toContain('connect.stripe.test');
    const [, options] = fetchMock.mock.calls[0];
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toMatchObject({
      returnUrl: 'https://app.example.com/done',
      refreshUrl: 'https://app.example.com/refresh',
    });
  });

  it('lists transactions and payouts', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        transactions: [{ id: 'cs_1', donorName: 'Fan', amountCents: 1000, status: 'paid' }],
        summary: { count: 1, grossCents: 1000 },
      }),
    );
    const ledger = await listScreamTransactions('token_abc');
    expect(ledger.transactions).toHaveLength(1);
    expect(ledger.summary.count).toBe(1);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ payouts: [{ id: 'po_1', amountCents: 4750, status: 'paid' }] }),
    );
    const payouts = await listConnectPayouts('token_abc');
    expect(payouts.payouts[0]).toMatchObject({ id: 'po_1', amountCents: 4750 });
  });

  it('refunds a donation and surfaces server errors', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ transaction: { id: 'cs_1', status: 'refunded' }, refundId: 're_1' }),
    );
    const result = await refundScreamDonation('token_abc', 'cs_1');
    expect(result.refundId).toBe('re_1');
    const [, options] = fetchMock.mock.calls[0];
    expect(JSON.parse(options.body)).toMatchObject({ transactionId: 'cs_1' });

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ message: 'Transaction not found.' }, 404),
    );
    await expect(refundScreamDonation('token_abc', 'cs_missing')).rejects.toThrow(
      'Transaction not found.',
    );
  });

  it('formats cents as dollars', () => {
    expect(formatCents(475)).toBe('$4.75');
    expect(formatCents(1000)).toBe('$10.00');
  });
});
