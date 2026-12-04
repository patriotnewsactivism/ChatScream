/**
 * Guest-camera invitations (client side) — Phase 2, item 9.
 *
 * The studio mints a time-boxed invite through the server
 * (`POST /api/guests/invites`); the server signs it with a secret the
 * client never sees, so a guest cannot extend their own invite. The guest
 * page verifies the token (`GET /api/guests/invites/:token`) before it is
 * allowed to join, and the expiry is also readable from the token payload
 * itself so the UI can show a countdown without a round-trip.
 *
 * The invite URL is what the QR code encodes: `/guest/:roomId?invite=:token`.
 * A bare `/guest/:roomId` link (the pre-item-9 shape) still joins — it is
 * the legacy fallback — but the studio no longer generates one.
 */

import QRCode from 'qrcode';
import { apiRequest, buildApiUrl } from './apiClient';

export interface GuestInvite {
  token: string;
  roomId: string;
  inviteUrl: string;
  /** Epoch ms when the invite stops working. */
  expiresAt: number;
}

export const DEFAULT_GUEST_INVITE_TTL_MS = 2 * 60 * 60 * 1000;

/** Read the expiry out of a token payload (untrusted — see header). */
export const readInviteExpiry = (token: string): number | null => {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as {
      exp?: unknown;
    };
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
};

/** Pure expiry check, testable without a server. */
export const isInviteExpired = (token: string, now: number = Date.now()): boolean => {
  const exp = readInviteExpiry(token);
  return exp === null ? true : exp <= now;
};

export const buildGuestInviteUrl = (origin: string, roomId: string, token: string): string =>
  `${origin.replace(/\/$/, '')}/guest/${encodeURIComponent(roomId)}?invite=${encodeURIComponent(token)}`;

/** Mint an expiring invite for a room. Requires a signed-in studio user. */
export const createGuestInvite = async (
  roomId: string,
  opts: { token?: string; ttlMs?: number } = {},
): Promise<GuestInvite> => {
  const data = await apiRequest<{ token: string; roomId: string; inviteUrl: string; expiresAt: number }>(
    '/api/guests/invites',
    { token: opts.token, method: 'POST', body: { roomId, ttlMs: opts.ttlMs } },
  );
  return {
    token: data.token,
    roomId: data.roomId,
    inviteUrl: data.inviteUrl,
    expiresAt: data.expiresAt,
  };
};

export interface InviteVerification {
  valid: boolean;
  roomId?: string;
  expiresAt?: number;
  reason?: string;
}

/** Verify a token with the server before letting a guest join. */
export const verifyGuestInvite = async (token: string): Promise<InviteVerification> => {
  try {
    const res = await fetch(buildApiUrl(`/api/guests/invites/${encodeURIComponent(token)}`));
    const data = (await res.json()) as InviteVerification & { message?: string };
    if (!res.ok) return { valid: false, reason: data.reason ?? data.message ?? 'invalid' };
    return data;
  } catch {
    return { valid: false, reason: 'unreachable' };
  }
};

/** Render the invite URL as a scannable QR code (PNG data URL). */
export const generatePairingQrDataUrl = async (inviteUrl: string): Promise<string> =>
  QRCode.toDataURL(inviteUrl, { width: 256, margin: 1, errorCorrectionLevel: 'M' });
