// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  encryptCredential,
  decryptCredential,
  encryptPlatformRecord,
  decryptPlatformRecord,
  isVaultConfigured,
} from '../services/credentialVault.js';

const keyHex = randomBytes(32).toString('hex');
const env = { CREDENTIAL_ENCRYPTION_KEY: keyHex };
const otherEnv = { CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('hex') };
const emptyEnv = {};

describe('credentialVault', () => {
  it('round-trips a credential with a configured key', () => {
    const encrypted = encryptCredential('ya29.test-token', { field: 'accessToken', env });
    expect(encrypted).not.toBe('ya29.test-token');
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(decryptCredential(encrypted, { field: 'accessToken', env })).toBe('ya29.test-token');
  });

  it('produces a fresh IV per encryption', () => {
    const a = encryptCredential('same-value', { env });
    const b = encryptCredential('same-value', { env });
    expect(a).not.toBe(b);
    expect(decryptCredential(a, { env })).toBe('same-value');
    expect(decryptCredential(b, { env })).toBe('same-value');
  });

  it('rejects tampered ciphertext and a wrong key', () => {
    const encrypted = encryptCredential('secret-value', { env });
    const tampered = `${encrypted.slice(0, -2)}AA`;
    expect(decryptCredential(tampered, { env })).toBe('');
    expect(decryptCredential(encrypted, { env: otherEnv })).toBe('');
  });

  it('binds ciphertext to the field name (AAD)', () => {
    const encrypted = encryptCredential('secret-value', { field: 'accessToken', env });
    expect(decryptCredential(encrypted, { field: 'refreshToken', env })).toBe('');
    expect(decryptCredential(encrypted, { field: 'accessToken', env })).toBe('secret-value');
  });

  it('passes legacy plaintext through until the next write re-encrypts it', () => {
    expect(decryptCredential('plain-old-token', { env })).toBe('plain-old-token');
    const reEncrypted = encryptCredential('plain-old-token', { env });
    expect(reEncrypted.startsWith('v1:')).toBe(true);
  });

  it('is a no-op passthrough when no key is configured', () => {
    expect(isVaultConfigured(emptyEnv)).toBe(false);
    expect(isVaultConfigured(env)).toBe(true);
    expect(encryptCredential('plain-token', { env: emptyEnv })).toBe('plain-token');
    expect(decryptCredential('plain-token', { env: emptyEnv })).toBe('plain-token');
  });

  it('fails closed on an encrypted value when the key is missing', () => {
    const encrypted = encryptCredential('secret-value', { env });
    expect(decryptCredential(encrypted, { env: emptyEnv })).toBe('');
  });

  it('encrypts/decrypts only the credential fields of a platform record', () => {
    const record = {
      channelId: 'UC123',
      channelName: 'Test Channel',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      streamKey: 'live-key-1',
    };
    const encrypted = encryptPlatformRecord(record, { env });
    expect(encrypted.channelId).toBe('UC123');
    expect(encrypted.accessToken).not.toBe('access-1');
    expect(encrypted.accessToken.startsWith('v1:')).toBe(true);
    const decrypted = decryptPlatformRecord(encrypted, { env });
    expect(decrypted).toEqual(record);
  });
});
