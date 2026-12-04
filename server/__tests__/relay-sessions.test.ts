import { describe, expect, it } from 'vitest';
import { createSessionStore, TICKET_TTL_MS } from '../relay/sessionStore.js';

describe('broadcast session store (server-owned sessions)', () => {
  it('creates a session and mints a single-use ticket for the owner', () => {
    const store = createSessionStore({ now: () => 1000, randomId: () => 'abc', randomTicket: () => 'tick-1' });
    const created = store.createWithTicket('user-1');
    expect(created).toEqual({ sessionId: 'relay_abc', ticket: 'tick-1', ticketExpiresAt: 1000 + TICKET_TTL_MS });
    expect(store.get('relay_abc')?.ownerUid).toBe('user-1');
  });

  it('verifies a valid ticket once, then rejects reuse', () => {
    const store = createSessionStore({ now: () => 1000, randomTicket: () => 'tick-1' });
    const created = store.createWithTicket('user-1');
    expect(store.verifyTicket(created.sessionId, 'tick-1')).toBe('user-1');
    expect(store.verifyTicket(created.sessionId, 'tick-1')).toBeNull();
  });

  it('rejects a ticket for the wrong session or a wrong ticket value', () => {
    const store = createSessionStore({ now: () => 1000 });
    const created = store.createWithTicket('user-1');
    expect(store.verifyTicket(created.sessionId, 'nope')).toBeNull();
    expect(store.verifyTicket('relay_other', created.ticket)).toBeNull();
  });

  it('rejects an expired ticket', () => {
    let now = 1000;
    const store = createSessionStore({ now: () => now });
    const created = store.createWithTicket('user-1');
    now = 1000 + TICKET_TTL_MS + 1;
    expect(store.verifyTicket(created.sessionId, created.ticket)).toBeNull();
  });

  it('mints a fresh ticket for rejoin only to the owning user', () => {
    const store = createSessionStore({ now: () => 1000, randomTicket: () => 'tick-2' });
    const created = store.createWithTicket('user-1');
    expect(store.mintTicket(created.sessionId, 'user-2')).toBeNull();
    expect(store.mintTicket('relay_missing', 'user-1')).toBeNull();
    const rejoined = store.mintTicket(created.sessionId, 'user-1');
    expect(rejoined?.ticket).toBe('tick-2');
    expect(store.verifyTicket(created.sessionId, 'tick-2')).toBe('user-1');
  });

  it('never creates a session for an unknown id (no auto-create on attach)', () => {
    const store = createSessionStore();
    expect(store.get('relay_anything')).toBeNull();
    expect(store.has('relay_anything')).toBe(false);
    expect(store.verifyTicket('relay_anything', 'tick')).toBeNull();
  });

  it('removes a destroyed session entirely', () => {
    const store = createSessionStore();
    const created = store.createWithTicket('user-1');
    store.remove(created.sessionId);
    expect(store.get(created.sessionId)).toBeNull();
    expect(store.mintTicket(created.sessionId, 'user-1')).toBeNull();
  });
});
