/**
 * Guest-camera invitation tokens (ChatScream Assembly Bible Phase 2, item 9).
 *
 * A guest invite is a time-boxed, HMAC-signed token, not a bare room link:
 *
 *   v1.<base64url({"r": roomId, "exp": epochMs, "n": nonce})>.<hex hmac>
 *
 * The HMAC key lives server-side only (`GUEST_INVITE_SECRET`). Without the
 * secret a token cannot be forged or have its expiry extended; the payload
 * itself is only base64 (the expiry is readable so the client can show a
 * countdown without a round-trip, but the signature is what is trusted).
 *
 * If `GUEST_INVITE_SECRET` is unset the server generates an ephemeral one
 * at boot and logs a warning — invites then survive only until restart.
 * Set a stable secret in production so invites survive deploys.
 *
 * This module is pure (no Express, no store) so it is unit-testable in
 * isolation; the HTTP routes in server/app.js are thin wrappers around it.
 */

import crypto from 'node:crypto';

export const GUEST_INVITE_VERSION = 'v1';

/** Default invite lifetime: 2 hours. */
export const DEFAULT_GUEST_INVITE_TTL_MS = 2 * 60 * 60 * 1000;

/** Maximum invite lifetime the API will mint: 24 hours. */
export const MAX_GUEST_INVITE_TTL_MS = 24 * 60 * 60 * 1000;

const b64urlEncode = (input) => Buffer.from(input, 'utf8').toString('base64url');
const b64urlDecode = (input) => Buffer.from(input, 'base64url').toString('utf8');

let ephemeralSecret = null;

/**
 * The signing secret: `GUEST_INVITE_SECRET` when set, otherwise a
 * process-local random secret (invites die with the process — see header).
 */
export const getGuestInviteSecret = () => {
  const configured = process.env.GUEST_INVITE_SECRET?.trim();
  if (configured) return configured;
  if (!ephemeralSecret) {
    ephemeralSecret = crypto.randomBytes(32).toString('hex');
    console.warn(
      '[guest-invites] GUEST_INVITE_SECRET is not set — using an ephemeral secret; ' +
        'guest invites will stop verifying after a restart. Set GUEST_INVITE_SECRET to a stable value.',
    );
  }
  return ephemeralSecret;
};

/** Test hook: forget the generated ephemeral secret. */
export const __resetEphemeralGuestInviteSecret = () => {
  ephemeralSecret = null;
};

const sign = (payloadB64, secret) =>
  crypto.createHmac('sha256', secret).update(`${GUEST_INVITE_VERSION}.${payloadB64}`).digest('hex');

/**
 * Mint a signed invite token for a room.
 * Returns `{ token, roomId, expiresAt }` where expiresAt is epoch ms.
 */
export const mintGuestInviteToken = (roomId, { ttlMs = DEFAULT_GUEST_INVITE_TTL_MS, secret, now = Date.now() } = {}) => {
  if (!roomId || typeof roomId !== 'string') {
    throw new Error('mintGuestInviteToken requires a roomId');
  }
  const effectiveTtl = Math.min(
    Math.max(Number(ttlMs) || DEFAULT_GUEST_INVITE_TTL_MS, 60 * 1000),
    MAX_GUEST_INVITE_TTL_MS,
  );
  const expiresAt = now + effectiveTtl;
  const payload = { r: roomId, exp: expiresAt, n: crypto.randomBytes(8).toString('hex') };
  const payloadB64 = b64urlEncode(JSON.stringify(payload));
  const key = secret ?? getGuestInviteSecret();
  return {
    token: `${GUEST_INVITE_VERSION}.${payloadB64}.${sign(payloadB64, key)}`,
    roomId,
    expiresAt,
  };
};

/**
 * Verify a token. Returns `{ valid: true, roomId, expiresAt }` or
 * `{ valid: false, reason }` where reason is one of
 * `malformed` | `bad-signature` | `expired`.
 * Verification is constant-time on the signature.
 */
export const verifyGuestInviteToken = (token, { secret, now = Date.now() } = {}) => {
  if (!token || typeof token !== 'string') return { valid: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== GUEST_INVITE_VERSION) {
    return { valid: false, reason: 'malformed' };
  }
  const [, payloadB64, signature] = parts;
  const key = secret ?? getGuestInviteSecret();
  const expected = sign(payloadB64, key);
  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, reason: 'bad-signature' };
  }
  let payload;
  try {
    payload = JSON.parse(b64urlDecode(payloadB64));
  } catch {
    return { valid: false, reason: 'malformed' };
  }
  if (!payload || typeof payload.r !== 'string' || typeof payload.exp !== 'number') {
    return { valid: false, reason: 'malformed' };
  }
  if (payload.exp <= now) return { valid: false, reason: 'expired', roomId: payload.r, expiresAt: payload.exp };
  return { valid: true, roomId: payload.r, expiresAt: payload.exp };
};

/**
 * Read the expiry out of a token without the secret. The expiry is not
 * trusted on its own (only verifyGuestInviteToken trusts a token); this is
 * for the client countdown display.
 */
export const readGuestInviteExpiry = (token) => {
  try {
    const parts = String(token).split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(b64urlDecode(parts[1]));
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
};
