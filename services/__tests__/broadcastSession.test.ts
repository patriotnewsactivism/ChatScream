import { describe, it, expect } from 'vitest';
import {
  saveResumeSession,
  loadResumeSession,
  clearResumeSession,
  RESUME_SESSION_TTL_MS,
} from '../broadcastSession';

const memoryStorage = (): Storage => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
};

describe('broadcastSession — suspend/termination recovery', () => {
  it('round-trips through sessionStorage', () => {
    const session = memoryStorage();
    const local = memoryStorage();
    saveResumeSession('sess-1', { session, local });
    expect(loadResumeSession({ session, local })).toBe('sess-1');
    expect(session.getItem('chatscream:lastBroadcastSession')).toBe('sess-1');
  });

  it('recovers from the localStorage mirror when sessionStorage is empty (browser killed)', () => {
    const session = memoryStorage(); // fresh tab: sessionStorage is empty
    const local = memoryStorage();
    saveResumeSession('sess-2', { session, local });
    session.removeItem('chatscream:lastBroadcastSession');
    expect(loadResumeSession({ session, local })).toBe('sess-2');
  });

  it('prefers sessionStorage over a stale mirror', () => {
    const session = memoryStorage();
    const local = memoryStorage();
    saveResumeSession('sess-live', { session, local });
    local.setItem(
      'chatscream:lastBroadcastSession',
      JSON.stringify({ sessionId: 'sess-old', savedAt: Date.now() }),
    );
    expect(loadResumeSession({ session, local })).toBe('sess-live');
  });

  it('drops a mirror older than the TTL and clears it', () => {
    const session = memoryStorage();
    const local = memoryStorage();
    const now = Date.now();
    local.setItem(
      'chatscream:lastBroadcastSession',
      JSON.stringify({ sessionId: 'sess-stale', savedAt: now - RESUME_SESSION_TTL_MS - 1000 }),
    );
    expect(loadResumeSession({ session, local }, now)).toBeNull();
    expect(local.getItem('chatscream:lastBroadcastSession')).toBeNull();
  });

  it('keeps a mirror inside the TTL', () => {
    const session = memoryStorage();
    const local = memoryStorage();
    const now = Date.now();
    local.setItem(
      'chatscream:lastBroadcastSession',
      JSON.stringify({ sessionId: 'sess-fresh', savedAt: now - 60 * 1000 }),
    );
    expect(loadResumeSession({ session, local }, now)).toBe('sess-fresh');
  });

  it('drops a corrupt mirror instead of throwing', () => {
    const session = memoryStorage();
    const local = memoryStorage();
    local.setItem('chatscream:lastBroadcastSession', 'not-json{');
    expect(loadResumeSession({ session, local })).toBeNull();
    expect(local.getItem('chatscream:lastBroadcastSession')).toBeNull();
  });

  it('returns null when nothing was ever saved', () => {
    expect(loadResumeSession({ session: memoryStorage(), local: memoryStorage() })).toBeNull();
  });

  it('clears both storages', () => {
    const session = memoryStorage();
    const local = memoryStorage();
    saveResumeSession('sess-3', { session, local });
    clearResumeSession({ session, local });
    expect(loadResumeSession({ session, local })).toBeNull();
    expect(session.getItem('chatscream:lastBroadcastSession')).toBeNull();
    expect(local.getItem('chatscream:lastBroadcastSession')).toBeNull();
  });

  it('survives a throwing storage implementation', () => {
    const throwing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    } as unknown as Storage;
    expect(() => saveResumeSession('sess-x', { session: throwing, local: throwing })).not.toThrow();
    expect(loadResumeSession({ session: throwing, local: throwing })).toBeNull();
    expect(() => clearResumeSession({ session: throwing, local: throwing })).not.toThrow();
  });
});
