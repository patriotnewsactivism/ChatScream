// Chat Screamer monetization API client — Stripe Connect onboarding,
// transaction history, payouts, and refunds. All calls go through the
// backend (/api/billing/connect/*); no Stripe keys ever touch the client.

import { buildApiUrl } from './apiClient';

export interface ConnectStatus {
  accountId: string;
  onboardingComplete: boolean;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  requirementsDue: string[];
  updatedAt?: string;
}

export type ConnectStatusResult =
  | { connected: false }
  | { connected: true; accountId: string; live: boolean; status: ConnectStatus | null };

export interface ScreamTransaction {
  id: string;
  streamerUid: string;
  donorName: string;
  message: string;
  amountCents: number;
  platformFeeCents: number;
  creatorCents: number;
  currency: string;
  status: 'paid' | 'refunded' | 'partially_refunded' | 'held';
  refundedCents: number;
  payoutRoute: 'connect' | 'platform_hold';
  stripeSessionId: string | null;
  stripePaymentIntentId: string | null;
  createdAt: string;
  refundedAt: string | null;
  refundReason: string | null;
}

export interface ScreamSummary {
  count: number;
  refundCount: number;
  grossCents: number;
  platformFeeCents: number;
  creatorCents: number;
  refundedCents: number;
  netCreatorCents: number;
  paidOutCents: number;
  pendingPayoutCents: number;
  heldCents: number;
}

export interface ScreamPayout {
  id: string;
  amountCents: number;
  currency: string;
  status: string;
  arrivalDate: string | null;
  createdAt: string | null;
  method: string | null;
  failureCode: string | null;
  failureMessage: string | null;
}

const authHeaders = (token?: string | null): Record<string, string> => {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
};

const readError = async (response: Response): Promise<Error> => {
  const data = await response.json().catch(() => ({}));
  return new Error((data as { message?: string }).message || 'Request failed');
};

const getJson = async <T>(path: string, token?: string | null): Promise<T> => {
  const response = await fetch(buildApiUrl(path), {
    headers: authHeaders(token),
    credentials: 'include',
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
};

const postJson = async <T>(path: string, body: unknown, token?: string | null): Promise<T> => {
  const response = await fetch(buildApiUrl(path), {
    method: 'POST',
    headers: authHeaders(token),
    credentials: 'include',
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
};

/** Live onboarding/payout status for the creator's Connect account. */
export const getConnectStatus = (token?: string | null): Promise<ConnectStatusResult> =>
  getJson<ConnectStatusResult>('/api/billing/connect/status', token);

/** Start Connect onboarding (or resume it) — returns the Stripe-hosted URL. */
export const startConnectOnboarding = async (
  token?: string | null,
  returnUrl?: string,
  refreshUrl?: string,
): Promise<{ url: string; accountId: string }> => {
  const result = await postJson<{ url: string; accountId: string }>(
    '/api/billing/connect/onboard',
    { returnUrl, refreshUrl },
    token,
  );
  return result;
};

/** Fresh onboarding link when the previous one expired. */
export const refreshConnectOnboarding = async (
  token?: string | null,
  returnUrl?: string,
  refreshUrl?: string,
): Promise<{ url: string; accountId: string }> =>
  postJson<{ url: string; accountId: string }>(
    '/api/billing/connect/refresh',
    { returnUrl, refreshUrl },
    token,
  );

/** Donation ledger + totals for the creator. */
export const listScreamTransactions = (
  token?: string | null,
  limit = 50,
): Promise<{ transactions: ScreamTransaction[]; summary: ScreamSummary }> =>
  getJson<{ transactions: ScreamTransaction[]; summary: ScreamSummary }>(
    `/api/billing/connect/transactions?limit=${limit}`,
    token,
  );

/** Payouts Stripe sent (or attempted) to the connected account. */
export const listConnectPayouts = (
  token?: string | null,
): Promise<{ payouts: ScreamPayout[] }> =>
  getJson<{ payouts: ScreamPayout[] }>('/api/billing/connect/payouts', token);

/** Refund a donation in full (or in part with amountCents). */
export const refundScreamDonation = async (
  token: string | null | undefined,
  transactionId: string,
  amountCents?: number,
  reason?: string,
): Promise<{ transaction: ScreamTransaction; refundId: string }> =>
  postJson<{ transaction: ScreamTransaction; refundId: string }>(
    '/api/billing/connect/refund',
    { transactionId, amountCents, reason },
    token,
  );

/** Format integer cents as dollars for display. */
export const formatCents = (cents: number): string =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(cents / 100);
