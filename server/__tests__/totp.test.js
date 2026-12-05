import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  totpAuthUrl,
  totpCodeAt,
  verifyTotpCode,
} from '../services/totp.js';

describe('totp (server)', () => {
  it('round-trips base32', () => {
    const bytes = Buffer.from('hello world, this is a test', 'utf8');
    expect(base32Decode(base32Encode(bytes)).toString('utf8')).toBe(
      'hello world, this is a test',
    );
    expect(() => base32Decode('not!base32')).toThrow();
  });

  it('generates 32-char secrets', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(generateTotpSecret()).not.toBe(secret);
  });

  it('matches the RFC 6238 SHA-1 test vector', () => {
    // RFC 6238 Appendix B: secret "12345678901234567890" (ASCII) at
    // 59s -> 94287082 (8 digits); the 6-digit truncation is 287082.
    const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
    expect(totpCodeAt(secret, 59 * 1000)).toBe('287082');
    expect(verifyTotpCode(secret, '287082', { atMs: 59 * 1000 })).toBe(true);
  });

  it('accepts the adjacent step for clock skew and rejects the rest', () => {
    const secret = generateTotpSecret();
    const now = Date.now();
    const prev = totpCodeAt(secret, now - 30 * 1000);
    const next = totpCodeAt(secret, now + 30 * 1000);
    const far = totpCodeAt(secret, now + 5 * 60 * 1000);
    expect(verifyTotpCode(secret, prev, { atMs: now })).toBe(true);
    expect(verifyTotpCode(secret, next, { atMs: now })).toBe(true);
    expect(verifyTotpCode(secret, far, { atMs: now })).toBe(false);
    expect(verifyTotpCode(secret, '000000', { atMs: now })).toBe(false);
    expect(verifyTotpCode(secret, '12345', { atMs: now })).toBe(false);
    expect(verifyTotpCode(secret, 'abcdef', { atMs: now })).toBe(false);
    expect(verifyTotpCode('!!!', '123456', { atMs: now })).toBe(false);
  });

  it('builds a scannable otpauth URL', () => {
    const url = totpAuthUrl('JBSWY3DPEHPK3PXP', 'don@example.com');
    expect(url).toBe(
      'otpauth://totp/ChatScream%3Adon%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=ChatScream&algorithm=SHA1&digits=6&period=30',
    );
  });
});
