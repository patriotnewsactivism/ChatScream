/**
 * credentialVault — encryption at rest for stored OAuth tokens and stream
 * keys (Assembly Bible Phase 5, item 18).
 *
 * Connected-platform credentials (YouTube/Facebook/Twitch/TikTok OAuth
 * access + refresh tokens, custom RTMP stream keys) used to live as
 * plaintext inside the user profile (Postgres JSON / runtime.json).
 * Anyone with a database backup, a log dump, or read access to the store
 * could lift them and stream as the user.
 *
 * This module encrypts those fields with AES-256-GCM (random 96-bit IV
 * per value, auth tag, AAD bound to the field name) under a single
 * server-side key:
 *
 *   CREDENTIAL_ENCRYPTION_KEY — 64 hex chars (32 bytes) or base64 of 32
 *   bytes. Generate with: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
 *
 * Wire format: `v1:<base64 iv>:<base64 auth tag>:<base64 ciphertext>`.
 * Values that are not in that format are treated as legacy plaintext:
 * decrypt returns them unchanged (so rows written before the vault
 * existed keep working) and the next write re-encrypts them.
 *
 * When no key is configured the vault is a no-op passthrough and logs a
 * single startup warning — the server keeps working in dev, but
 * production must set the key. There is no fallback key and no key is
 * ever hard-coded here.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const CIPHER_PREFIX = 'v1:';
let warnedNoKey = false;

const parseKey = (raw) => {
  const value = String(raw || '').trim();
  if (!value) return null;
  // 64 hex chars → 32 bytes.
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, 'hex');
  // base64 of 32 bytes.
  try {
    const decoded = Buffer.from(value, 'base64');
    if (decoded.length === 32) return decoded;
  } catch {
    // fall through
  }
  return null;
};

/** The configured 32-byte key, or null when unset/invalid. */
export const getVaultKey = (env = process.env) => parseKey(env.CREDENTIAL_ENCRYPTION_KEY);

/** True when encryption is actually active. */
export const isVaultConfigured = (env = process.env) => getVaultKey(env) !== null;

export const warnVaultUnconfigured = (env = process.env) => {
  if (warnedNoKey || isVaultConfigured(env)) return;
  warnedNoKey = true;
  console.warn(
    '[credentialVault] CREDENTIAL_ENCRYPTION_KEY is not set — OAuth tokens and stream keys are stored in plaintext. Set a 32-byte key (see server/services/credentialVault.js) before accepting paying customers.',
  );
};

/** Encrypt one credential value. Passthrough when the vault is not configured. */
export const encryptCredential = (plaintext, { field = 'credential', env = process.env } = {}) => {
  const value = String(plaintext ?? '');
  if (!value) return value;
  const key = getVaultKey(env);
  if (!key) return value;
  if (value.startsWith(CIPHER_PREFIX)) return value; // already encrypted
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`chatscream:${field}`, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
};

/** Decrypt one credential value. Legacy plaintext passes through unchanged. */
export const decryptCredential = (stored, { field = 'credential', env = process.env } = {}) => {
  const value = String(stored ?? '');
  if (!value || !value.startsWith(CIPHER_PREFIX)) return value;
  const key = getVaultKey(env);
  if (!key) return ''; // encrypted value, no key to open it: fail closed, never hand out ciphertext as a token
  const parts = value.slice(CIPHER_PREFIX.length).split(':');
  if (parts.length !== 3) return '';
  try {
    const [ivB64, tagB64, ctB64] = parts;
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
    decipher.setAAD(Buffer.from(`chatscream:${field}`, 'utf8'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(ctB64, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return '';
  }
};

/** Fields inside a connected-platform record that must be encrypted at rest. */
export const CREDENTIAL_FIELDS = Object.freeze([
  'accessToken',
  'refreshToken',
  'clientSecret',
  'streamKey',
]);

/** Encrypt the credential fields of a connected-platform record (shallow copy). */
export const encryptPlatformRecord = (record, opts = {}) => {
  if (!record || typeof record !== 'object') return record;
  const next = { ...record };
  for (const field of CREDENTIAL_FIELDS) {
    if (typeof next[field] === 'string' && next[field]) {
      next[field] = encryptCredential(next[field], { field, env: opts.env });
    }
  }
  return next;
};

/** Decrypt the credential fields of a connected-platform record (shallow copy). */
export const decryptPlatformRecord = (record, opts = {}) => {
  if (!record || typeof record !== 'object') return record;
  const next = { ...record };
  for (const field of CREDENTIAL_FIELDS) {
    if (typeof next[field] === 'string' && next[field]) {
      next[field] = decryptCredential(next[field], { field, env: opts.env });
    }
  }
  return next;
};
