import { EventEmitter } from 'node:events';
import { expect, test, vi } from 'vitest';
import { createDirectorToken, revokeDirectorTokens } from '../directorAuth.js';
import { attachDirectorPeer } from '../directorRelay.js';

class Peer extends EventEmitter {
  readyState = 1;
  sent = [];
  send = (message) => this.sent.push(JSON.parse(message));
  close = vi.fn(() => {
    this.readyState = 3;
    this.emit('close');
  });
  say(message) {
    this.emit('message', Buffer.from(JSON.stringify(message)));
  }
}

test('one private invite binds the host and remote, not other invites for the same room', () => {
  const a = createDirectorToken('owner-a', 'show');
  const b = createDirectorToken('owner-b', 'show');
  const host = new Peer(), remote = new Peer(), unrelated = new Peer();
  attachDirectorPeer(host, 'show', a.hostToken);
  attachDirectorPeer(remote, 'show', a.token);
  attachDirectorPeer(unrelated, 'show', b.token);
  const state = { type: 'director:state', state: { directorVersion: 2 } };
  const command = { type: 'director:command', command: { type: 'select-scene', sceneId: 'scene1' } };
  remote.say(state);
  host.say(command);
  expect(host.sent).toEqual([]);
  expect(remote.sent).toEqual([]);
  host.say(state);
  remote.say(command);
  expect(host.sent).toEqual([command]);
  expect(remote.sent).toEqual([state]);
  expect(unrelated.sent).toEqual([]);
  host.close();
  expect(remote.sent.at(-1)).toEqual({ type: 'director:host-offline' });
  remote.close();
  unrelated.close();
});

test('a revoked invite cannot command from an already connected browser', () => {
  const issued = createDirectorToken('owner', 'revocation-fixture');
  const host = new Peer(), remote = new Peer();
  attachDirectorPeer(host, 'revocation-fixture', issued.hostToken);
  attachDirectorPeer(remote, 'revocation-fixture', issued.token);
  expect(revokeDirectorTokens('owner', 'revocation-fixture')).toBe(1);
  remote.say({ type: 'director:command', command: { type: 'take' } });
  expect(remote.close).toHaveBeenCalledWith(4401, expect.any(String));
  expect(host.sent).toEqual([]);
  host.close();
});

test('host role comes from the credential and a duplicate host is rejected', () => {
  const issued = createDirectorToken('owner', 'role-fixture');
  const host = new Peer(), remote = new Peer(), duplicate = new Peer();
  attachDirectorPeer(host, 'role-fixture', issued.hostToken);
  attachDirectorPeer(remote, 'role-fixture', issued.token);
  attachDirectorPeer(duplicate, 'role-fixture', issued.hostToken);
  remote.say({ type: 'director:hello', role: 'host' });
  expect(host.sent).toEqual([{ type: 'director:hello', role: 'remote' }]);
  expect(duplicate.close).toHaveBeenCalledWith(4409, expect.any(String));
  host.close();
  remote.close();
});
