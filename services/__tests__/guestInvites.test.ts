import { describe, expect, it } from 'vitest';
import {
  buildGuestInviteUrl,
  generatePairingQrDataUrl,
  isInviteExpired,
  readInviteExpiry,
} from '../guestInvites';

/** Hand-built token: payload is readable without the server secret. */
const tokenFor = (exp: number, roomId = 'room_1') => {
  const payload = Buffer.from(JSON.stringify({ r: roomId, exp, n: 'nonce-1' })).toString(
    'base64url',
  );
  return `v1.${payload}.deadbeef`;
};

describe('guestInvites (client)', () => {
  it('reads the expiry out of a token payload', () => {
    const exp = Date.now() + 60 * 60 * 1000;
    expect(readInviteExpiry(tokenFor(exp))).toBe(exp);
    expect(readInviteExpiry('not-a-token')).toBeNull();
    expect(readInviteExpiry('v1.!!!.x')).toBeNull();
  });

  it('reports expired invites and treats unreadable tokens as expired', () => {
    expect(isInviteExpired(tokenFor(Date.now() + 1000))).toBe(false);
    expect(isInviteExpired(tokenFor(Date.now() - 1000))).toBe(true);
    expect(isInviteExpired('garbage')).toBe(true);
    // Explicit clock: an invite expiring exactly now is expired.
    expect(isInviteExpired(tokenFor(1000), 1000)).toBe(true);
    expect(isInviteExpired(tokenFor(1001), 1000)).toBe(false);
  });

  it('builds the guest URL with the invite token as a query param', () => {
    const token = tokenFor(Date.now() + 1000);
    const url = buildGuestInviteUrl('https://studio.example.test/', 'room_1', token);
    expect(url).toBe(`https://studio.example.test/guest/room_1?invite=${encodeURIComponent(token)}`);
  });

  it('renders a scannable QR code for the invite URL', async () => {
    const dataUrl = await generatePairingQrDataUrl('https://studio.example.test/guest/room_1?invite=x');
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(dataUrl.length).toBeGreaterThan(1000);
  });
});
