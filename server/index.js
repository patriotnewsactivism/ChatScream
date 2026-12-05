import express from 'express';
import WebSocket, { WebSocketServer } from 'ws';
import http from 'node:http';
import app from './app.js';
import { verifyDirectorToken } from './directorAuth.js';
import {
  closeIdentityStorage,
  flushState,
  getSession,
  initIdentityStorage,
  seedLeaderboard,
  setScreamBroadcaster,
} from './store.js';

// Validate a Bearer session token the same way requireAuth does (in-process:
// the session store is local, so no HTTP round-trip is needed). Returns the
// session's uid, or null when the token is missing, expired, or unknown.
const verifyWsToken = async (token) => {
  if (!token) return null;
  try {
    const session = await getSession(token);
    return session?.uid ? String(session.uid) : null;
  } catch (error) {
    console.error('[WS] Session verification failed:', error.message);
    return null;
  }
};

const readWsToken = (req) => {
  try {
    const url = new URL(req.url || '/', 'http://ws.local');
    return url.searchParams.get('token') || '';
  } catch {
    return '';
  }
};

const port = Number(process.env.PORT || 8787);
const server = http.createServer(app);

const wss = new WebSocketServer({ server, path: undefined });

// ── WebRTC Signaling rooms ────────────────────────────────────────────────
// Room map: roomId → Set<WebSocket>
const signalingRooms = new Map();

// ── Remote-director rooms: roomId → Set<WebSocket> ───────────────────────
// The studio host and remote director devices share a room. Every socket
// must present a server-issued director token (?token=) for the room;
// the relay verifies it and never interprets commands — the studio host
// validates each command before executing it (services/remoteDirector.ts).
const directorRooms = new Map();

const getDirectorRoom = (roomId) => {
  if (!directorRooms.has(roomId)) directorRooms.set(roomId, new Set());
  return directorRooms.get(roomId);
};

const broadcastDirector = (roomId, raw, exclude) => {
  const room = directorRooms.get(roomId);
  if (!room) return;
  room.forEach((client) => {
    if (client !== exclude && client.readyState === 1) client.send(raw);
  });
};
// Streamers join their own scream room to receive real-time donation alerts.
// The Stripe webhook broadcasts to these rooms when a chat scream is paid.
const screamRooms = new Map();

const getScreamRoom = (streamerUid) => {
  if (!screamRooms.has(streamerUid)) screamRooms.set(streamerUid, new Set());
  return screamRooms.get(streamerUid);
};

export const broadcastScream = (streamerUid, alert) => {
  const room = screamRooms.get(streamerUid);
  if (!room) return;
  const raw = JSON.stringify({ type: 'scream_alert', alert });
  room.forEach((client) => {
    if (client.readyState === 1) client.send(raw);
  });
};

const getRoom = (roomId) => {
  if (!signalingRooms.has(roomId)) signalingRooms.set(roomId, new Set());
  return signalingRooms.get(roomId);
};

const broadcast = (roomId, msg, exclude) => {
  const room = signalingRooms.get(roomId);
  if (!room) return;
  const raw = JSON.stringify(msg);
  room.forEach((client) => {
    if (client !== exclude && client.readyState === 1) client.send(raw);
  });
};

wss.on('connection', (ws, req) => {
  // Route /ws/signal/:roomId to the signaling handler.
  // NOTE: signaling rooms stay open by design — WebRTC guests join by room
  // link without an account, so the unguessable roomId is the invite secret.
  // No server resources are spawned here (messages are only relayed between
  // peers already in the room).
  const url = req.url || '';
  const signalMatch = url.match(/^\/ws\/signal\/([^/?]+)/);
  if (signalMatch) {
    const roomId = signalMatch[1];
    const room = getRoom(roomId);
    room.add(ws);
    console.log(`📡 Signal client joined room ${roomId} (${room.size} peers)`);

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        // Relay the message to all other peers in the room
        broadcast(roomId, msg, ws);
      } catch (e) {
        console.error('[Signal] Bad message', e);
      }
    });

    ws.on('close', () => {
      room.delete(ws);
      if (room.size === 0) signalingRooms.delete(roomId);
      broadcast(roomId, { type: 'peer-left' }, null);
      console.log(`📡 Signal client left room ${roomId} (${room.size} peers)`);
    });

    return; // Don't fall through to the unsupported-path close below
  }

  // ── Scream room: /ws/scream/:streamerUid ────────────────────────────────
  // Only the streamer themself may listen: the token in ?token= must belong
  // to the streamerUid in the path. Anyone else gets a 4401 and no alerts.
  const screamMatch = url.match(/^\/ws\/scream\/([^/?]+)/);
  if (screamMatch) {
    const streamerUid = screamMatch[1];
    verifyWsToken(readWsToken(req)).then((uid) => {
      if (uid !== streamerUid) {
        ws.close(4401, 'Authentication required.');
        return;
      }
      const room = getScreamRoom(streamerUid);
      room.add(ws);
      console.log(`🔔 Scream listener joined for streamer ${streamerUid} (${room.size} listeners)`);

      ws.on('close', () => {
        room.delete(ws);
        if (room.size === 0) screamRooms.delete(streamerUid);
      });
    });

    return; // Don't fall through to the unsupported-path close below
  }

  // ── No ingest handler here ──────────────────────────────────────────
  // ── Remote director room: /ws/director/:roomId?token=… ───────────────
  // Token-verified relay between the studio host and remote director
  // devices (Phase 3, item 14). The token is issued by the streamer via
  // POST /api/director/token and expires after 12 hours.
  const directorMatch = url.match(/^\/ws\/director\/([^/?]+)/);
  if (directorMatch) {
    const roomId = directorMatch[1];
    const uid = verifyDirectorToken(readWsToken(req), roomId);
    if (!uid) {
      ws.close(4401, 'Authentication required.');
      return;
    }
    const room = getDirectorRoom(roomId);
    room.add(ws);
    console.log(`🎬 Director client joined room ${roomId} (${room.size} peers)`);

    ws.on('message', (data) => {
      // Relay verbatim; command validation happens on the studio host.
      broadcastDirector(roomId, data.toString(), ws);
    });

    ws.on('close', () => {
      room.delete(ws);
      if (room.size === 0) directorRooms.delete(roomId);
    });
    return;
  }

  // ── OBS local bridge: /ws/obs-bridge ───────────────────────────────────
  // Relays the browser to the OBS WebSocket server on this host
  // (OBS_WS_URL, default ws://127.0.0.1:4455). This is the "local bridge"
  // for studios where the browser cannot reach OBS directly: the browser
  // talks to the API host, and the server — which shares a host with OBS
  // — forwards every frame untouched, including the v5 auth handshake.
  // No token is checked here because the bridge only forwards to a
  // localhost OBS; OBS itself enforces its password when configured.
  if (url.startsWith('/ws/obs-bridge')) {
    const obsUrl = process.env.OBS_WS_URL || 'ws://127.0.0.1:4455';
    let obs;
    try {
      obs = new WebSocket(obsUrl);
    } catch (err) {
      console.error('[OBS bridge] connect failed:', err.message);
      ws.close(1011, 'OBS unavailable.');
      return;
    }
    let closed = false;
    const closeBoth = () => {
      if (closed) return;
      closed = true;
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      try {
        obs.close();
      } catch {
        // Already closed.
      }
    };
    obs.on('open', () => {
      ws.on('message', (data) => {
        if (obs.readyState === 1) obs.send(data);
      });
    });
    obs.on('message', (data) => {
      if (ws.readyState === 1) ws.send(data);
    });
    obs.on('error', (err) => {
      console.error('[OBS bridge] OBS error:', err.message);
      closeBoth();
    });
    obs.on('close', closeBoth);
    ws.on('close', closeBoth);
    ws.on('error', closeBoth);
    return;
  }

  // ── No ingest handler here ──────────────────────────────────────────
  // Broadcast ingest lives in exactly one place: server/relay.js (the
  // resilient relay, RELAY_ONLY=true). This server used to duplicate it
  // with a second per-destination FFmpeg implementation; nothing connects
  // to it (the studio client targets VITE_RELAY_BASE_URL), so the
  // duplicate was removed rather than maintained in parallel. Unknown
  // WebSocket paths are closed instead of silently accepted.
  ws.close(1008, 'Unsupported WebSocket path');
});

// Wire the scream broadcaster so the Stripe webhook can push to WebSocket rooms
setScreamBroadcaster(broadcastScream);

const startServer = async () => {
  try {
    const identityStorage = await initIdentityStorage();
    seedLeaderboard();
    server.listen(port, '0.0.0.0', () => {
      console.log(
        `ChatScream API + WebSocket listening on http://0.0.0.0:${port} (identity: ${identityStorage})`,
      );
    });
  } catch (error) {
    console.error('Failed to initialize identity storage. Refusing to boot API.', error);
    process.exit(1);
  }
};

void startServer();

const shutdown = async () => {
  console.log('Shutting down server...');
  flushState();
  await closeIdentityStorage();
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
