import { directorCredential } from './directorAuth.js';

const rooms = new Map();
const MAX_MESSAGE_BYTES = 64 * 1024;
const CLOUD_COMMANDS = new Set(['standby', 'playlist-next', 'switch-source']);

export function attachDirectorPeer(socket, roomId, credential, { onCloudCommand } = {}) {
  const access = directorCredential(credential, roomId);
  if (!access) {
    socket.close(4401, 'Authentication required.');
    return;
  }
  const peers = rooms.get(access.pair) ?? new Map();
  rooms.set(access.pair, peers);
  const targetRole = access.role === 'host' ? 'remote' : 'host';
  const active = (peer, entry) => {
    if (peer.readyState !== 1) return false;
    if (directorCredential(entry.credential, roomId)) return true;
    peer.close(4401, 'Director link expired or revoked.');
    return false;
  };
  if (access.role === 'host' && [...peers].some(([peer, entry]) =>
    entry.role === 'host' && active(peer, entry),
  )) {
    socket.close(4409, 'This invite already has a connected host.');
    return;
  }
  const relay = (message) => {
    const data = JSON.stringify(message);
    for (const [peer, entry] of peers) {
      if (entry.role === targetRole && active(peer, entry)) peer.send(data);
    }
  };
  peers.set(socket, { role: access.role, credential });
  const timer = setInterval(() => active(socket, { credential }), 5_000);
  timer.unref?.();
  let windowStarted = Date.now();
  let messagesInWindow = 0;
  socket.on('message', (data) => {
    const now = Date.now();
    if (now - windowStarted >= 1_000) {
      windowStarted = now;
      messagesInWindow = 0;
    }
    if (access.role === 'remote' && ++messagesInWindow > 20) return;
    if (!active(socket, { credential }) || Buffer.byteLength(data) > MAX_MESSAGE_BYTES) return;
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (message?.type === 'director:hello') {
      relay({ type: 'director:hello', role: access.role });
      return;
    }
    if (access.role === 'host' && message?.type === 'director:state' &&
        message.state && typeof message.state === 'object' && !Array.isArray(message.state)) {
      relay({ type: 'director:state', state: message.state });
    } else if (access.role === 'remote' && message?.type === 'director:command' &&
        message.command && typeof message.command.type === 'string') {
      if (CLOUD_COMMANDS.has(message.command.type)) onCloudCommand?.(access.uid, message.command);
      else relay({ type: 'director:command', command: message.command });
    }
  });
  socket.on('close', () => {
    clearInterval(timer);
    if (peers.delete(socket) && peers.size === 0) rooms.delete(access.pair);
    if (access.role === 'host') relay({ type: 'director:host-offline' });
  });
}
