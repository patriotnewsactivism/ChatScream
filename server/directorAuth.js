/**
 * Director tokens — in-memory store for the remote-director link
 * (ChatScream Assembly Bible Phase 3, item 14).
 *
 * A token is issued by the authenticated streamer (POST /api/director/token),
 * is bound to one room, is random and unguessable, and expires after 12
 * hours. The WebSocket relay (server/index.js, /ws/director/:roomId)
 * verifies the token before letting a socket join the room. Tokens are
 * never persisted — a server restart invalidates them, which is the safe
 * default for a production-control credential.
 */
import crypto from 'node:crypto';

export const DIRECTOR_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

/** token → { uid, roomId, createdAt, expiresAt } */
const tokens = new Map();

const now = () => Date.now();

export function createDirectorToken(uid, roomId) {
  const token = `dir_${crypto.randomBytes(24).toString('hex')}`;
  const createdAt = now();
  tokens.set(token, { uid: String(uid), roomId: String(roomId), createdAt, expiresAt: createdAt + DIRECTOR_TOKEN_TTL_MS });
  return { token, roomId: String(roomId), expiresAt: createdAt + DIRECTOR_TOKEN_TTL_MS };
}

/** Verify a token for a room. Returns the owning uid, or null. */
export function verifyDirectorToken(token, roomId) {
  if (!token || typeof token !== 'string') return null;
  const record = tokens.get(token);
  if (!record) return null;
  if (record.roomId !== String(roomId)) return null;
  if (record.expiresAt <= now()) {
    tokens.delete(token);
    return null;
  }
  return record.uid;
}

export function revokeDirectorTokens(uid, roomId) {
  let revoked = 0;
  for (const [token, record] of tokens) {
    if (record.uid === String(uid) && record.roomId === String(roomId)) {
      tokens.delete(token);
      revoked++;
    }
  }
  return revoked;
}

export function listDirectorTokens(uid, roomId) {
  const out = [];
  for (const [token, record] of tokens) {
    if (record.uid === String(uid) && record.roomId === String(roomId) && record.expiresAt > now()) {
      out.push({ roomId: record.roomId, createdAt: record.createdAt, expiresAt: record.expiresAt, tokenPreview: `${token.slice(0, 8)}…` });
    }
  }
  return out;
}
