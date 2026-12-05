// billingUsage — quota / usage data client (item 21).
//
// Fetches GET /api/billing/usage, the quota snapshot the dashboard quota
// display (item 25) renders. Cloud hours come from the server ledger;
// the other counts are client-known and passed as query params so the
// server can compute the quota objects from the shared plan catalog.
// This is display data, not enforcement: the server enforces limits at
// the relay, the cloud-hours ledger and DVR registration.
import { buildApiUrl } from './apiClient';

export interface PlanQuota {
  used: number | null;
  limit: number;
  remaining: number | null;
  percentUsed: number;
  unlimited: boolean;
  allowed: boolean;
}

export interface PlanUsage {
  plan: string;
  planName: string;
  price: number;
  priceCents: number;
  legacy: boolean;
  purchasable: boolean;
  quotas: Record<string, PlanQuota>;
  subscription: { status: string; currentPeriodEnd: string | null };
  cloudHours: { used: number; included: number; remaining: number; message: string };
  periodResetAt: string | null;
}

export interface ClientUsageCounts {
  destinations?: number;
  savedScenes?: number;
  remoteCameras?: number;
  teamSeats?: number;
  storageUsedGB?: number;
  chatScreamsUsed?: number;
  concurrentSessions?: number;
}

export const fetchPlanUsage = async (
  counts: ClientUsageCounts = {},
  token?: string | null,
): Promise<PlanUsage> => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(counts)) {
    if (Number.isFinite(value)) params.set(key, String(Math.floor(value as number)));
  }
  const query = params.toString();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const response = await fetch(buildApiUrl(`/api/billing/usage${query ? `?${query}` : ''}`), {
    headers,
    credentials: 'include',
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error((data as { message?: string }).message || 'Failed to load plan usage');
  }
  return (await response.json()) as PlanUsage;
};
