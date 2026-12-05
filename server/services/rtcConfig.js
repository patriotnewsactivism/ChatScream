/**
 * ICE server configuration for WebRTC guest cameras (Phase 2, item 9).
 *
 * STUN alone only works when at least one peer is directly reachable.
 * Guests on mobile / carrier NAT / symmetric NAT need a TURN relay, so the
 * client asks the server for its ICE servers instead of hardcoding them.
 *
 * Server env (see .env.example):
 *   TURN_URLS          comma-separated TURN urls, e.g.
 *                      turns:turn.example.com:5349?transport=tcp,turn:turn.example.com:3478
 *   TURN_USERNAME      static TURN username (only when TURN_SECRET is unset)
 *   TURN_CREDENTIAL    static TURN credential (only when TURN_SECRET is unset)
 *   TURN_SECRET        shared secret of the TURN server (coturn `static-auth-secret`).
 *                      When set, time-limited credentials are minted per
 *                      request using the TURN REST API scheme
 *                      (username = `<expiryEpoch>:<user>`, credential =
 *                      base64(HMAC-SHA1(secret, username))) so no long-lived
 *                      credential ever leaves the server.
 *
 * What the operator must supply for TURN to work at all: a running TURN
 * server (e.g. coturn on Hermes) and TURN_URLS plus either TURN_SECRET
 * (preferred) or TURN_USERNAME/TURN_CREDENTIAL. With nothing configured
 * this module returns STUN-only servers and logs a one-time warning — guest
 * cameras will work on open networks and fail behind strict NATs.
 */

import crypto from 'node:crypto';

export const DEFAULT_STUN_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

/** Time-limited TURN credentials are valid for 24 hours. */
export const TURN_CREDENTIAL_TTL_SECONDS = 24 * 60 * 60;

let warnedNoTurn = false;

/**
 * Mint a time-limited TURN credential pair (TURN REST API scheme).
 * Pure and unit-testable: pass `nowSeconds` in tests.
 */
export const mintTurnCredential = (secret, { username = 'chatscream-guest', ttlSeconds = TURN_CREDENTIAL_TTL_SECONDS, nowSeconds = Math.floor(Date.now() / 1000) } = {}) => {
  const expiry = nowSeconds + ttlSeconds;
  const turnUsername = `${expiry}:${username}`;
  const credential = crypto
    .createHmac('sha1', secret)
    .update(turnUsername)
    .digest('base64');
  return { username: turnUsername, credential, expiresAt: expiry * 1000 };
};

const parseTurnUrls = (raw) =>
  String(raw || '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);

/**
 * Build the ICE server list from server env. Returns
 * `{ iceServers, turnConfigured }`. Never throws — a bad config degrades
 * to STUN-only and logs, it does not break guest joins.
 */
export const getIceServers = (env = process.env) => {
  const iceServers = [...DEFAULT_STUN_SERVERS];
  const turnUrls = parseTurnUrls(env.TURN_URLS);
  if (turnUrls.length === 0) {
    if (!warnedNoTurn) {
      warnedNoTurn = true;
      console.warn(
        '[rtc] No TURN server configured (TURN_URLS unset) — guest cameras use STUN only ' +
          'and will fail behind symmetric NATs. Set TURN_URLS + TURN_SECRET (see .env.example).',
      );
    }
    return { iceServers, turnConfigured: false };
  }

  if (env.TURN_SECRET?.trim()) {
    const { username, credential } = mintTurnCredential(env.TURN_SECRET.trim());
    iceServers.push({ urls: turnUrls, username, credential });
    return { iceServers, turnConfigured: true };
  }

  if (env.TURN_USERNAME?.trim() && env.TURN_CREDENTIAL?.trim()) {
    iceServers.push({
      urls: turnUrls,
      username: env.TURN_USERNAME.trim(),
      credential: env.TURN_CREDENTIAL.trim(),
    });
    return { iceServers, turnConfigured: true };
  }

  console.warn(
    '[rtc] TURN_URLS is set but neither TURN_SECRET nor TURN_USERNAME/TURN_CREDENTIAL is — ' +
      'returning STUN-only servers. Set TURN_SECRET (preferred) or a username/credential pair.',
  );
  return { iceServers, turnConfigured: false };
};

/** Test hook: allow the one-time warning to fire again. */
export const __resetRtcWarning = () => {
  warnedNoTurn = false;
};
