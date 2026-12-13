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
const hosts = new Map();

const now = () => Date.now();

export function createDirectorToken(uid, roomId) {
  const token = `dir_${crypto.randomBytes(24).toString('hex')}`;
  const createdAt = now();
  const hostToken = `dirhost_${crypto.randomBytes(24).toString('hex')}`;
  const expiresAt = createdAt + DIRECTOR_TOKEN_TTL_MS;
  for (const [key, record] of tokens) {
    if (record.expiresAt <= createdAt) {
      tokens.delete(key);
      hosts.delete(record.hostToken);
    }
  }
  tokens.set(token, { uid: String(uid), roomId: String(roomId), hostToken, createdAt, expiresAt });
  hosts.set(hostToken, token);
  return { token, hostToken, roomId: String(roomId), expiresAt };
}

/** Authenticate a peer and bind it to one invite, not just a room name. */
export function directorCredential(credential, roomId) {
  if (typeof credential !== 'string') return null;
  const remote = hosts.get(credential);
  const pair = remote ?? credential;
  const record = tokens.get(pair);
  if (!record || record.roomId !== String(roomId)) return null;
  if (record.expiresAt <= now()) {
    tokens.delete(pair);
    hosts.delete(record.hostToken);
    return null;
  }
  return { uid: record.uid, role: remote ? 'host' : 'remote', pair, expiresAt: record.expiresAt };
}

export function verifyDirectorToken(token, roomId) {
  const access = directorCredential(token, roomId);
  return access?.role === 'remote' ? access.uid : null;
}

export function revokeDirectorTokens(uid, roomId) {
  let revoked = 0;
  for (const [token, record] of tokens) {
    if (record.uid === String(uid) && record.roomId === String(roomId)) {
      tokens.delete(token);
      hosts.delete(record.hostToken);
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
