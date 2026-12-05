import { describe, it, expect, vi } from 'vitest';
import {
  createDirectorToken,
  listDirectorTokens,
  revokeDirectorTokens,
  verifyDirectorToken,
} from '../directorAuth.js';

describe('directorAuth (server)', () => {
  it('issues a token bound to one room and verifies it', () => {
    const issued = createDirectorToken('user-1', 'room-1');
    expect(issued.token.startsWith('dir_')).toBe(true);
    expect(issued.roomId).toBe('room-1');
    expect(issued.expiresAt).toBeGreaterThan(Date.now());
    expect(verifyDirectorToken(issued.token, 'room-1')).toBe('user-1');
    // Bound to the room: the same token fails elsewhere.
    expect(verifyDirectorToken(issued.token, 'room-2')).toBeNull();
    expect(verifyDirectorToken('dir_nope', 'room-1')).toBeNull();
    expect(verifyDirectorToken('', 'room-1')).toBeNull();
  });

  it('lists tokens without revealing values and revokes them', () => {
    const a = createDirectorToken('user-2', 'room-9');
    createDirectorToken('user-2', 'room-9');
    const listed = listDirectorTokens('user-2', 'room-9');
    expect(listed.length).toBe(2);
    expect(listed[0].tokenPreview).not.toContain(a.token);
    expect(listed[0].tokenPreview.endsWith('…')).toBe(true);
    expect(listDirectorTokens('user-2', 'room-other')).toEqual([]);
    expect(revokeDirectorTokens('user-2', 'room-9')).toBe(2);
    expect(verifyDirectorToken(a.token, 'room-9')).toBeNull();
    expect(listDirectorTokens('user-2', 'room-9')).toEqual([]);
  });

  it('expires tokens past their TTL', () => {
    vi.useFakeTimers();
    try {
      const issued = createDirectorToken('user-3', 'room-ttl');
      vi.setSystemTime(new Date(Date.now() + 13 * 60 * 60 * 1000));
      expect(verifyDirectorToken(issued.token, 'room-ttl')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
