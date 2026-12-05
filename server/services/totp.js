/**
 * totp — Time-based One-Time Passwords (RFC 6238, SHA-1, 30s step, 6 digits)
 * for ChatScream two-factor authentication (Assembly Bible item 25).
 *
 * No new dependency: HMAC-SHA1 comes from node:crypto. The secret is a
 * 160-bit random value, base32-encoded (RFC 4648), and is only ever shown
 * once — at MFA setup, as a QR code / otpauth URL. Verification accepts
 * the current step plus one step either side to absorb clock skew.
 *
 * The secret is stored in the user's profile (`profile.mfa.secret`) and is
 * NEVER returned by any profile endpoint: getOwnProfile() only exposes
 * `mfa: { enabled }`.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;

/** 160-bit random secret, base32-encoded without padding. */
export const generateTotpSecret = () => base32Encode(randomBytes(20));

export const base32Encode = (bytes) => {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
};

export const base32Decode = (encoded) => {
  const clean = String(encoded || '')
    .replace(/=+$/, '')
    .replace(/[\s-]/g, '')
    .toUpperCase();
  if (!/^[A-Z2-7]*$/.test(clean)) throw new Error('Invalid base32 secret.');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
};

/** The otpauth:// URL an authenticator app scans at setup. */
export const totpAuthUrl = (secret, accountName, issuer = 'ChatScream') => {
  const label = `${issuer}:${accountName}`;
  return (
    `otpauth://totp/${encodeURIComponent(label)}` +
    `?secret=${encodeURIComponent(secret)}` +
    `&issuer=${encodeURIComponent(issuer)}` +
    `&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`
  );
};

const hotp = (secretBytes, counter) => {
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', secretBytes).update(counterBuffer).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 10 ** DIGITS).padStart(DIGITS, '0');
};

/** The TOTP code for `secret` at `atMs` (defaults to now). */
export const totpCodeAt = (secret, atMs = Date.now()) => {
  const secretBytes = base32Decode(secret);
  const counter = Math.floor(Number(atMs) / 1000 / STEP_SECONDS);
  return hotp(secretBytes, counter);
};

/**
 * Verify a 6-digit code. Accepts the current step plus `window` steps
 * either side (default 1) for clock skew. Constant-time comparison.
 */
export const verifyTotpCode = (secret, code, { window = 1, atMs = Date.now() } = {}) => {
  const clean = String(code || '').replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  let secretBytes;
  try {
    secretBytes = base32Decode(secret);
  } catch {
    return false;
  }
  const counter = Math.floor(Number(atMs) / 1000 / STEP_SECONDS);
  const expected = Buffer.from(clean, 'utf8');
  for (let delta = -window; delta <= window; delta += 1) {
    const candidate = Buffer.from(hotp(secretBytes, counter + delta), 'utf8');
    if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) {
      return true;
    }
  }
  return false;
};
