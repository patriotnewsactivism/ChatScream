/**
 * accountApi — client for the item-25 account/subscription/team/support/
 * privacy/admin endpoints (server/item25.js).
 *
 * All calls go through services/apiClient (repo rule: no ad-hoc fetch in
 * components). Every function takes the session token explicitly, the way
 * the rest of the app threads it from AuthContext.
 */
import { apiRequest } from './apiClient';
import type { TeamMember, TeamRole } from './teamRoles';

export interface AccountSession {
  id: string;
  tokenPreview: string;
  expiresAt: string;
  createdAt: string;
  current: boolean;
}

export interface MfaSetup {
  otpauthUrl: string;
  /** Shown once at setup. Never returned again by any endpoint. */
  secret: string;
}

export interface BillingUsage {
  plan: string;
  status: string;
  currentPeriodEnd: string | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  quotas: {
    maxDestinations: number;
    cloudHoursIncluded: number;
    destinationsIncluded: number;
    retentionDays: number;
  };
  usage: {
    periodKey: string;
    cloudHoursUsed: number;
    includedHoursUsed: number;
    overageHours: number;
    overageAmountCents: number;
    relaySessionsCount: number;
    relayEgressBytes: number;
    relayEncodeSeconds: number;
    relayEstimatedCostUsd: number;
  } | null;
}

export interface Invoice {
  id: string;
  number: string | null;
  amountDue: number;
  amountPaid: number;
  currency: string;
  status: string;
  created: string | null;
  hostedInvoiceUrl: string | null;
  pdfUrl: string | null;
}

export interface SupportRequest {
  id: string;
  createdAt: string;
  status: string;
  uid: string;
  email: string;
  subject: string;
  message: string;
  category: string;
}

export interface CostReport {
  periodKey: string;
  totals: {
    users: number;
    relaySessionsCount: number;
    relayEgressBytes: number;
    relayEncodeSeconds: number;
    relayEstimatedCostUsd: number;
    overageAmountCents: number;
    cloudHoursUsed: number;
  };
  topUsers: Array<{
    uid: string;
    email: string;
    plan: string;
    relaySessionsCount: number;
    relayEgressBytes: number;
    relayEstimatedCostUsd: number;
    overageAmountCents: number;
  }>;
}

export interface AdminUserRow {
  uid: string;
  email: string;
  displayName: string;
  role: string;
  plan: string;
  status: string;
  createdAt: string | null;
  mfaEnabled: boolean;
  teamRole: string | null;
}

export interface RetentionSettings {
  plan: string;
  planDefaultDays: number;
  recordingsDays: number;
  storedOverrideDays: number | null;
}

// ── Sessions ─────────────────────────────────────────────────────────────────
export const listAccountSessions = (token: string) =>
  apiRequest<{ sessions: AccountSession[] }>('/api/account/sessions', { token });

export const revokeAccountSession = (id: string, token: string) =>
  apiRequest<{ success: boolean }>(`/api/account/sessions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    token,
  });

export const revokeOtherSessions = (token: string) =>
  apiRequest<{ success: boolean; removed: number }>('/api/account/sessions/revoke-others', {
    method: 'POST',
    token,
  });

// ── MFA ──────────────────────────────────────────────────────────────────────
export const setupMfa = (token: string) =>
  apiRequest<MfaSetup>('/api/account/mfa/setup', { method: 'POST', token });

export const verifyMfa = (code: string, token: string) =>
  apiRequest<{ enabled: boolean }>('/api/account/mfa/verify', {
    method: 'POST',
    body: { code },
    token,
  });

export const disableMfa = (input: { code?: string; password?: string }, token: string) =>
  apiRequest<{ enabled: boolean }>('/api/account/mfa/disable', {
    method: 'POST',
    body: input,
    token,
  });

// ── Subscription ─────────────────────────────────────────────────────────────
export const getBillingUsage = (token: string) =>
  apiRequest<BillingUsage>('/api/billing/usage', { token });

export const listInvoices = (token: string) =>
  apiRequest<{ invoices: Invoice[]; stripeConfigured: boolean }>('/api/billing/invoices', {
    token,
  });

export const cancelSubscription = (token: string) =>
  apiRequest<{ cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null }>(
    '/api/billing/cancel',
    { method: 'POST', token },
  );

// ── Team ─────────────────────────────────────────────────────────────────────
export const listTeam = (token: string) =>
  apiRequest<{ members: TeamMember[] }>('/api/team', { token });

export const inviteTeamMember = (email: string, role: TeamRole, token: string) =>
  apiRequest<{ member: TeamMember }>('/api/team/invite', {
    method: 'POST',
    body: { email, role },
    token,
  });

export const setTeamMemberRole = (uid: string, role: TeamRole, token: string) =>
  apiRequest<{ success: boolean; role: TeamRole }>(`/api/team/${encodeURIComponent(uid)}/role`, {
    method: 'PATCH',
    body: { role },
    token,
  });

export const removeTeamMember = (uid: string, token: string) =>
  apiRequest<{ success: boolean }>(`/api/team/${encodeURIComponent(uid)}`, {
    method: 'DELETE',
    token,
  });

// ── Support ──────────────────────────────────────────────────────────────────
export const fileSupportRequest = (
  input: { subject: string; message: string; category?: string; diagnostics?: unknown },
  token: string,
) =>
  apiRequest<{ request: SupportRequest }>('/api/support/requests', {
    method: 'POST',
    body: input,
    token,
  });

export const listSupportRequests = (token: string) =>
  apiRequest<{ requests: SupportRequest[] }>('/api/support/requests', { token });

export const getDiagnostics = (token: string) =>
  apiRequest<{
    service: string;
    time: string;
    node: string;
    uptimeSeconds: number;
    memoryMb: number;
  }>('/api/diagnostics', { token });

// ── Privacy ──────────────────────────────────────────────────────────────────
export const getRetention = (token: string) =>
  apiRequest<RetentionSettings>('/api/users/me/retention', { token });

export const setRetention = (recordingsDays: number, token: string) =>
  apiRequest<{ recordingsDays: number; planDefaultDays: number }>('/api/users/me/retention', {
    method: 'PUT',
    body: { recordingsDays },
    token,
  });

export const deleteAccount = (input: { password: string; confirm: string }, token: string) =>
  apiRequest<{ deleted: boolean }>('/api/users/me/delete', {
    method: 'POST',
    body: input,
    token,
  });

// ── Admin ────────────────────────────────────────────────────────────────────
export const getCostReport = (token: string) =>
  apiRequest<CostReport>('/api/admin/costs', { token });

export const listAdminUsers = (token: string, limit = 50, offset = 0) =>
  apiRequest<{ total: number; users: AdminUserRow[] }>(
    `/api/admin/users/list?limit=${limit}&offset=${offset}`,
    { token },
  );
