import { describe, it, expect, vi } from 'vitest';
import {
  generateDirectorToken,
  isCloudDirectorCommand,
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

describe('remoteDirector cloud commands (item 15)', () => {
  it('validates standby, playlist-next and switch-source', () => {
    expect(isDirectorCommand({ type: 'standby', active: true })).toBe(true);
    expect(isDirectorCommand({ type: 'standby', active: 'yes' })).toBe(false);
    expect(isDirectorCommand({ type: 'standby' })).toBe(false);
    expect(isDirectorCommand({ type: 'playlist-next' })).toBe(true);
    expect(
      isDirectorCommand({
        type: 'switch-source',
        source: { provider: 'direct-url', playableUrl: 'https://example.com/v.mp4' },
      }),
    ).toBe(true);
    expect(isDirectorCommand({ type: 'switch-source', source: {} })).toBe(false);
    expect(isDirectorCommand({ type: 'switch-source' })).toBe(false);
  });

  it('classifies cloud commands vs host-only commands', () => {
    expect(isCloudDirectorCommand({ type: 'standby', active: true })).toBe(true);
    expect(isCloudDirectorCommand({ type: 'playlist-next' })).toBe(true);
    expect(
      isCloudDirectorCommand({ type: 'switch-source', source: { provider: 'browser-ingest' } }),
    ).toBe(true);
    expect(isCloudDirectorCommand({ type: 'take' })).toBe(false);
    expect(isCloudDirectorCommand({ type: 'select-scene', sceneId: 's1' })).toBe(false);
  });

  it('parses and sends cloud commands over the session', () => {
    const parsed = parseDirectorMessage(
      JSON.stringify({ type: 'director:command', command: { type: 'standby', active: true } }),
    );
    expect(parsed).toEqual({
      type: 'director:command',
      command: { type: 'standby', active: true },
    });
    expect(
      parseDirectorMessage(
        JSON.stringify({ type: 'director:command', command: { type: 'standby', active: 'yes' } }),
      ),
    ).toBeNull();

    const transport = new FakeTransport();
    const session = new RemoteDirectorSession('room-1', 'dir_token', 'remote', {
      createTransport: () => transport,
    });
    session.connect();
    transport.open();
    expect(session.sendCommand({ type: 'playlist-next' })).toBe(true);
    expect(session.sendCommand({ type: 'standby', active: false })).toBe(true);
    expect(transport.sent).toHaveLength(3); // hello + 2 commands
    expect(JSON.parse(transport.sent[1]).command).toEqual({ type: 'playlist-next' });
  });
});

describe('expanded production controls', () => {
  it('accepts bounded controls but rejects unsupported actions, targets and values', () => {
    expect(isDirectorCommand({ type: 'set-audio', channel: 'music', muted: true })).toBe(true);
    expect(isDirectorCommand({ type: 'set-audio', channel: 'destinations', muted: true })).toBe(false);
    for (const gain of [Number.NaN, Infinity, -0.01, 1.01, '1']) {
      expect(isDirectorCommand({ type: 'set-gain', channel: 'music', gain })).toBe(false);
    }
    expect(isDirectorCommand({ type: 'set-gain', channel: 'music', gain: 0.25 })).toBe(true);
    expect(isDirectorCommand({ type: 'set-graphic', graphic: 'timer', visible: true })).toBe(true);
    expect(isDirectorCommand({ type: 'video-transport', action: 'restart' })).toBe(true);
    expect(isDirectorCommand({ type: 'rundown', action: 'next' })).toBe(true);
    expect(isDirectorCommand({ type: 'rundown', action: 'start' })).toBe(false);
    expect(isDirectorCommand({ type: 'save-clip', seconds: 60 })).toBe(true);
    expect(isDirectorCommand({ type: 'save-clip', seconds: 121 })).toBe(false);
    for (const type of ['go-live', 'stop-stream', 'unlock', 'set-destination']) {
      expect(isDirectorCommand({ type })).toBe(false);
    }
  });

  it('clears the last studio state when the relay reports the host left', () => {
    const transport = new FakeTransport();
    const session = new RemoteDirectorSession('room-1', 'dir_token', 'remote', {
      createTransport: () => transport,
    });
    const onState = vi.fn();
    session.onState(onState);
    session.connect();
    transport.open();
    transport.receive(JSON.stringify({ type: 'director:state', state: { directorVersion: 2 } }));
    transport.receive(JSON.stringify({ type: 'director:host-offline' }));
    expect(onState.mock.calls).toEqual([[{ directorVersion: 2 }], [{}]]);
  });
});
