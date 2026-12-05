import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import {
  DEFAULT_GUEST_INVITE_TTL_MS,
  mintGuestInviteToken,
  readGuestInviteExpiry,
  verifyGuestInviteToken,
} from '../services/guestInvites.js';
import { getIceServers, mintTurnCredential } from '../services/rtcConfig.js';

const SECRET = 'test-secret-do-not-use-in-production';

describe('guest invite tokens (server)', () => {
  it('mints a token that verifies until its expiry', () => {
    const now = Date.now();
    const { token, roomId, expiresAt } = mintGuestInviteToken('room_9', { secret: SECRET, now });
    expect(roomId).toBe('room_9');
    expect(expiresAt).toBe(now + DEFAULT_GUEST_INVITE_TTL_MS);
    const result = verifyGuestInviteToken(token, { secret: SECRET, now: now + 1000 });
    expect(result).toEqual({ valid: true, roomId: 'room_9', expiresAt });
    expect(readGuestInviteExpiry(token)).toBe(expiresAt);
  });

  it('rejects expired tokens', () => {
    const { token } = mintGuestInviteToken('room_9', { secret: SECRET, ttlMs: 60 * 1000, now: 1000 });
    const result = verifyGuestInviteToken(token, { secret: SECRET, now: 1000 + 60 * 1000 });
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('expired');
  });

  it('rejects tampered tokens and tokens signed with another secret', () => {
    const { token } = mintGuestInviteToken('room_9', { secret: SECRET });
    // Extend the expiry in the payload — the signature no longer matches.
    const parts = token.split('.');
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    payload.exp = Date.now() + 365 * 24 * 60 * 60 * 1000;
    const tampered = `v1.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${parts[2]}`;
    expect(verifyGuestInviteToken(tampered, { secret: SECRET }).reason).toBe('bad-signature');
    expect(verifyGuestInviteToken(token, { secret: 'another-secret' }).reason).toBe('bad-signature');
  });

  it('rejects malformed tokens', () => {
    expect(verifyGuestInviteToken('', { secret: SECRET }).reason).toBe('malformed');
    expect(verifyGuestInviteToken('v1.only-two', { secret: SECRET }).reason).toBe('malformed');
    expect(verifyGuestInviteToken('v2.aa.bb', { secret: SECRET }).reason).toBe('malformed');
  });

  it('clamps TTLs to the 1-minute / 24-hour window', () => {
    const now = Date.now();
    expect(mintGuestInviteToken('r', { secret: SECRET, ttlMs: 1, now }).expiresAt).toBe(now + 60 * 1000);
    expect(mintGuestInviteToken('r', { secret: SECRET, ttlMs: 48 * 60 * 60 * 1000, now }).expiresAt).toBe(
      now + 24 * 60 * 60 * 1000,
    );
  });
});

describe('server ICE servers (TURN config)', () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    delete process.env.TURN_URLS;
    delete process.env.TURN_SECRET;
    delete process.env.TURN_USERNAME;
    delete process.env.TURN_CREDENTIAL;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('returns STUN-only when no TURN is configured', () => {
    const { iceServers, turnConfigured } = getIceServers();
    expect(turnConfigured).toBe(false);
    expect(iceServers.every((s) => String(s.urls).startsWith('stun:'))).toBe(true);
  });

  it('mints time-limited TURN credentials from TURN_SECRET', () => {
    process.env.TURN_URLS = 'turn:turn.example.test:3478';
    process.env.TURN_SECRET = 'turn-shared-secret';
    const { iceServers, turnConfigured } = getIceServers();
    expect(turnConfigured).toBe(true);
    const turn = iceServers.find((s) => String(s.urls).includes('turn:'));
    expect(turn).toBeDefined();
    // TURN REST API scheme: username is "<expiryEpoch>:<user>".
    expect(String(turn.username)).toMatch(/^\d+:chatscream-guest$/);
    expect(typeof turn.credential).toBe('string');
  });

  it('mints deterministic TURN credentials for a fixed clock', () => {
    const first = mintTurnCredential('secret', { nowSeconds: 1_700_000_000 });
    const second = mintTurnCredential('secret', { nowSeconds: 1_700_000_000 });
    expect(first).toEqual(second);
    expect(first.username).toBe(`${1_700_000_000 + 24 * 60 * 60}:chatscream-guest`);
  });

  it('falls back to STUN-only when TURN_URLS has no credential source', () => {
    process.env.TURN_URLS = 'turn:turn.example.test:3478';
    expect(getIceServers().turnConfigured).toBe(false);
  });
});

describe('guest invite + ICE HTTP routes', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    const { default: app } = await import('../app.js');
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  afterAll(() => {
    delete process.env.TURN_URLS;
  });

  it('GET /api/rtc/ice-servers returns the STUN list', async () => {
    delete process.env.TURN_URLS;
    const res = await fetch(`${baseUrl}/api/rtc/ice-servers`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data.iceServers)).toBe(true);
    expect(data.turnConfigured).toBe(false);
  });

  it('GET /api/guests/invites/:token verifies a minted token and rejects a bad one', async () => {
    // Mint with the same secret the route verifies with, so the round-trip
    // is real. When GUEST_INVITE_SECRET is unset the server generated an
    // ephemeral one at boot; getGuestInviteSecret returns it.
    const { getGuestInviteSecret } = await import('../services/guestInvites.js');
    const real = mintGuestInviteToken('room_http', { secret: getGuestInviteSecret() });

    const ok = await fetch(`${baseUrl}/api/guests/invites/${encodeURIComponent(real.token)}`);
    expect(ok.status).toBe(200);
    const okData = await ok.json();
    expect(okData).toEqual({ valid: true, roomId: 'room_http', expiresAt: real.expiresAt });

    const bad = await fetch(`${baseUrl}/api/guests/invites/v1.aaaa.bbbb`);
    expect(bad.status).toBe(400);
    expect((await bad.json()).valid).toBe(false);
  });

  it('POST /api/guests/invites requires authentication', async () => {
    const res = await fetch(`${baseUrl}/api/guests/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId: 'room_http' }),
    });
    expect(res.status).toBe(401);
  });
});
