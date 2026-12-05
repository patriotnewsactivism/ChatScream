import { describe, it, expect, vi } from 'vitest';
import {
  generateDirectorToken,
  isDirectorCommand,
  parseDirectorMessage,
  RemoteDirectorSession,
  verifyDirectorToken,
  type DirectorTransport,
} from '../remoteDirector';

class FakeTransport implements DirectorTransport {
  sent: string[] = [];
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  send = vi.fn((data: string) => {
    this.sent.push(data);
  });
  close = vi.fn(() => {
    this.onclose?.({});
  });
  open() {
    this.onopen?.({});
  }
  receive(raw: string) {
    this.onmessage?.({ data: raw });
  }
}

describe('remoteDirector', () => {
  it('generates unique tokens and verifies them exactly', () => {
    const a = generateDirectorToken();
    const b = generateDirectorToken();
    expect(a).not.toBe(b);
    expect(a.startsWith('dir_')).toBe(true);
    expect(verifyDirectorToken(a, a)).toBe(true);
    expect(verifyDirectorToken(a, b)).toBe(false);
    expect(verifyDirectorToken(a, '')).toBe(false);
    expect(verifyDirectorToken('', a)).toBe(false);
  });

  it('validates director commands and rejects junk', () => {
    expect(isDirectorCommand({ type: 'take' })).toBe(true);
    expect(isDirectorCommand({ type: 'select-scene', sceneId: 's1' })).toBe(true);
    expect(isDirectorCommand({ type: 'select-scene', sceneId: '' })).toBe(false);
    expect(isDirectorCommand({ type: 'set-layout', layout: 'FULL_CAM' })).toBe(true);
    expect(isDirectorCommand({ type: 'save-clip', seconds: 15 })).toBe(true);
    expect(isDirectorCommand({ type: 'save-clip', seconds: -1 })).toBe(false);
    expect(isDirectorCommand({ type: 'teleprompter', command: { type: 'play' } })).toBe(true);
    expect(isDirectorCommand({ type: 'teleprompter', command: { type: 'rewind' } })).toBe(false);
    expect(isDirectorCommand({ type: 'tally', sourceId: 'camera', state: 'program' })).toBe(true);
    expect(isDirectorCommand({ type: 'tally', sourceId: 'camera', state: 'live' })).toBe(false);
    expect(isDirectorCommand({ type: 'explode' })).toBe(false);
    expect(isDirectorCommand(null)).toBe(false);
  });

  it('parses relayed messages and drops malformed ones', () => {
    expect(parseDirectorMessage(JSON.stringify({ type: 'director:command', command: { type: 'take' } }))).toEqual({
      type: 'director:command',
      command: { type: 'take' },
    });
    expect(parseDirectorMessage(JSON.stringify({ type: 'director:command', command: { type: 'nope' } }))).toBeNull();
    expect(parseDirectorMessage(JSON.stringify({ type: 'director:hello', role: 'remote' }))).toEqual({
      type: 'director:hello',
      role: 'remote',
    });
    expect(parseDirectorMessage('garbage')).toBeNull();
  });

  it('announces its role on open and sends only valid commands', () => {
    const transport = new FakeTransport();
    const session = new RemoteDirectorSession('room-1', 'dir_token', 'remote', {
      createTransport: () => transport,
    });
    session.connect();
    transport.open();
    expect(session.getStatus()).toBe('connected');
    expect(JSON.parse(transport.sent[0])).toEqual({ type: 'director:hello', role: 'remote' });
    expect(session.sendCommand({ type: 'take' })).toBe(true);
    expect(JSON.parse(transport.sent[1])).toEqual({ type: 'director:command', command: { type: 'take' } });
    expect(session.sendCommand({ type: 'explode' } as never)).toBe(false);
    expect(transport.sent).toHaveLength(2);
  });

  it('delivers incoming commands to host listeners and ignores junk', () => {
    const transport = new FakeTransport();
    const session = new RemoteDirectorSession('room-1', 'dir_token', 'host', {
      createTransport: () => transport,
    });
    const received: unknown[] = [];
    session.onCommand((cmd) => received.push(cmd));
    session.connect();
    transport.open();
    transport.receive(JSON.stringify({ type: 'director:command', command: { type: 'toggle-mic' } }));
    transport.receive(JSON.stringify({ type: 'director:command', command: { type: 'self-destruct' } }));
    transport.receive('not json');
    expect(received).toEqual([{ type: 'toggle-mic' }]);
  });

  it('tracks status through disconnect', () => {
    const transport = new FakeTransport();
    const session = new RemoteDirectorSession('room-1', 'dir_token', 'host', {
      createTransport: () => transport,
    });
    const statuses: string[] = [];
    session.onStatusChange((s) => statuses.push(s));
    session.connect();
    expect(statuses).toEqual(['connecting']);
    transport.open();
    expect(statuses).toEqual(['connecting', 'connected']);
    session.disconnect();
    expect(session.getStatus()).toBe('disconnected');
  });
});
