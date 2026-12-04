/**
 * Server-owned broadcast sessions for the relay.
 *
 * A broadcast session only exists because the server created it: the
 * client asks the relay (authenticated) to create one and gets back a
 * server-generated session id plus a short-lived, single-use connection
 * ticket. The WebSocket ingest handler never invents a session for an
 * id it was handed — unknown ids are rejected before any socket is
 * attached.
 *
 * Rejoin: the director mints a fresh ticket for an existing session they
 * own (same endpoint, sessionId in the body). The ticket is what proves
 * ownership of the session at attach time; the session record itself
 * remembers the owning uid so a stolen session id alone is useless.
 *
 * Pure logic, no I/O: time and randomness are injectable so the store is
 * unit-testable without a server.
 */

import { randomUUID } from 'node:crypto';

export const TICKET_TTL_MS = 120_000;

export function createSessionStore({
  now = () => Date.now(),
  randomId = () => randomUUID(),
  randomTicket = () => randomUUID(),
  ticketTtlMs = TICKET_TTL_MS,
} = {}) {
  const sessions = new Map();

  const create = (ownerUid) => {
    if (!ownerUid) return null;
    const id = `relay_${randomId()}`;
    const record = {
      id,
      ownerUid: String(ownerUid),
      createdAt: now(),
      ticket: null,
      ticketExpiresAt: 0,
    };
    sessions.set(id, record);
    return record;
  };

  const mintTicket = (sessionId, ownerUid) => {
    const record = sessions.get(sessionId);
    if (!record || record.ownerUid !== String(ownerUid)) return null;
    const ticket = randomTicket();
    record.ticket = ticket;
    record.ticketExpiresAt = now() + ticketTtlMs;
    return { sessionId: record.id, ticket, ticketExpiresAt: record.ticketExpiresAt };
  };

  /** Create a fresh session and mint its first ticket in one step. */
  const createWithTicket = (ownerUid) => {
    const record = create(ownerUid);
    if (!record) return null;
    return mintTicket(record.id, ownerUid);
  };

  /**
   * Verify a ticket. Single-use: a valid ticket is consumed on success.
   * Returns the owning uid, or null when the session, ticket, or expiry
   * does not check out.
   */
  const verifyTicket = (sessionId, ticket) => {
    const record = sessions.get(sessionId);
    if (!record || !ticket) return null;
    if (record.ticket !== ticket) return null;
    if (now() > record.ticketExpiresAt) return null;
    record.ticket = null;
    record.ticketExpiresAt = 0;
    return record.ownerUid;
  };

  const get = (sessionId) => sessions.get(sessionId) || null;

  const remove = (sessionId) => sessions.delete(sessionId);

  const has = (sessionId) => sessions.has(sessionId);

  return { create, createWithTicket, mintTicket, verifyTicket, get, remove, has };
}
