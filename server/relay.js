import { WebSocketServer } from 'ws';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { getRecordingObject, isS3Enabled, uploadRecordingFile } from './storage.js';
import { createSessionStore } from './relay/sessionStore.js';

const port = Number(process.env.PORT || 10000);
const graceMs = Number(process.env.RELAY_RECONNECT_GRACE_MS || 30000);
const standbyDelayMs = Number(process.env.RELAY_STANDBY_DELAY_MS || 3000);
const authBase = String(process.env.RELAY_AUTH_BASE_URL || 'https://www.chatscream.live').replace(/\/$/, '');
const allowedOrigins = new Set(
  String(process.env.CORS_ORIGINS || 'https://www.chatscream.live,https://chatscream.live')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
);
const recordingDir = process.env.RELAY_RECORDING_TMP_DIR || '/tmp/chatscream-recordings';
fs.mkdirSync(recordingDir, { recursive: true });

/** Server-owned broadcast sessions: ids + tickets only exist because the
 *  server created them (see ./relay/sessionStore.js). The ingest socket
 *  never invents a session for an id it was handed. */
const sessionStore = createSessionStore();
/** Runtime state per server-owned session id (sockets, FFmpeg procs). */
const sessions = new Map();

const corsOrigin = (req) => {
  const origin = String(req.headers.origin || '');
  return allowedOrigins.has(origin) ? origin : '';
};

const readBearer = (req) => {
  const raw = String(req.headers.authorization || '');
  return raw.startsWith('Bearer ') ? raw.slice(7).trim() : '';
};

const parseUserId = (payload) =>
  String(
    payload?.user?.uid ||
      payload?.user?.id ||
      payload?.session?.user?.uid ||
      payload?.session?.user?.id ||
      payload?.session?.uid ||
      payload?.uid ||
      payload?.userId ||
      '',
  ).trim();

const verifyToken = async (token) => {
  if (!token) return null;
  try {
    const response = await fetch(`${authBase}/api/auth/session`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok) return null;
    let payload = await response.json().catch(() => ({}));
    let uid = parseUserId(payload);
    if (!uid) {
      const me = await fetch(`${authBase}/api/auth/me`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (me.ok) {
        payload = await me.json().catch(() => ({}));
        uid = parseUserId(payload);
      }
    }
    return uid ? { uid } : null;
  } catch (error) {
    console.error('Relay auth verification failed:', error);
    return null;
  }
};

const getRecordingPolicy = async (token) => {
  if (!isS3Enabled) return { allowed: false, storageConfigured: false };
  try {
    const response = await fetch(`${authBase}/api/recordings`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok) return { allowed: false, storageConfigured: true };
    const data = await response.json();
    return {
      allowed: Boolean(data?.storage?.cloudRecordingAllowed),
      storageConfigured: true,
      remainingBytes: Number(data?.storage?.remainingBytes || 0),
    };
  } catch (error) {
    console.warn('Cloud recording policy check failed:', error);
    return { allowed: false, storageConfigured: true };
  }
};

const readJsonBody = (req, limitBytes = 8192) =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });

const createRuntimeSession = (id, ownerUid) => {
  const session = {
    id,
    ownerUid,
    ws: null,
    authenticated: false,
    authToken: '',
    userId: ownerUid,
    procs: new Map(),
    standbyProcs: new Map(),
    destinations: new Map(),
    intentionalKills: new Set(),
    initSegment: null,
    awaitingInit: false,
    hadConnection: false,
    standbyActive: false,
    cleanupTimer: null,
    standbyTimer: null,
    bytesReceived: 0,
    lastStatsTime: Date.now(),
    droppedChunks: 0,
    cloudRecordingAllowed: false,
    recordingProc: null,
    recordingPath: '',
    recordingId: '',
    recordingStartedAt: 0,
    recordingPolicy: { allowed: false, storageConfigured: false, remainingBytes: 0 },
  };
  sessions.set(id, session);
  return session;
};

const server = http.createServer(async (req, res) => {
  const origin = corsOrigin(req);
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Vary', 'Origin');
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsed = new URL(req.url || '/', 'http://relay.local');
  if (parsed.pathname === '/health' || parsed.pathname === '/api/public/capabilities') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        relay: true,
        ffmpeg: true,
        reconnectGraceMs: graceMs,
        standbyDelayMs,
        activeSessions: sessions.size,
        cloudRecordingStorage: isS3Enabled,
      }),
    );
    return;
  }

  // ── Server-owned broadcast sessions ──────────────────────────────────
  // POST /api/broadcast/sessions — authenticated; creates a session and
  // returns a short-lived single-use ticket for the ingest socket. With
  // { sessionId } in the body it mints a fresh ticket for an existing
  // session the caller owns (director rejoin) instead of creating one.
  if (req.method === 'POST' && parsed.pathname === '/api/broadcast/sessions') {
    const token = readBearer(req);
    const auth = await verifyToken(token);
    if (!auth) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Authentication required.' }));
      return;
    }
    let body = {};
    try {
      body = await readJsonBody(req);
    } catch (error) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: error.message }));
      return;
    }
    const requestedId = String(body?.sessionId || '');
    if (requestedId) {
      const minted = sessionStore.mintTicket(requestedId, auth.uid);
      if (!minted) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 'unknown_session', message: 'Broadcast session is not live.' }));
        return;
      }
      const session = sessions.get(requestedId);
      if (session) session.authToken = token;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...minted, reconnectGraceMs: graceMs }));
      return;
    }
    const created = sessionStore.createWithTicket(auth.uid);
    if (!created) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Could not create broadcast session.' }));
      return;
    }
    const session = createRuntimeSession(created.sessionId, auth.uid);
    session.authToken = token;
    session.recordingPolicy = await getRecordingPolicy(token);
    session.cloudRecordingAllowed = Boolean(session.recordingPolicy.allowed && isS3Enabled);
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...created, reconnectGraceMs: graceMs }));
    return;
  }

  // GET /api/broadcast/sessions/:id — real session status for the owning
  // director (is it still live, which destinations are up). Other callers
  // get 404: session existence is not leaked.
  if (req.method === 'GET' && parsed.pathname.startsWith('/api/broadcast/sessions/')) {
    const token = readBearer(req);
    const auth = await verifyToken(token);
    const sessionId = decodeURIComponent(parsed.pathname.slice('/api/broadcast/sessions/'.length));
    const record = sessionStore.get(sessionId);
    const session = sessions.get(sessionId);
    if (!auth || !record || record.ownerUid !== auth.uid || !session) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 'unknown_session', message: 'Broadcast session is not live.' }));
      return;
    }
    const destinations = Array.from(session.destinations.values()).map((dest) => ({
      id: dest.id,
      platform: dest.platform || dest.name || '',
      state: session.procs.has(dest.id)
        ? 'live'
        : session.standbyProcs.has(dest.id)
          ? 'standby'
          : 'offline',
    }));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        sessionId: session.id,
        live: session.procs.size > 0 || session.standbyProcs.size > 0,
        connected: Boolean(session.ws),
        standbyActive: session.standbyActive,
        destinations,
      }),
    );
    return;
  }

  if (req.method === 'GET' && parsed.pathname === '/recordings/download') {
    const token = readBearer(req);
    const auth = await verifyToken(token);
    if (!auth) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Authentication required.' }));
      return;
    }

    const key = String(parsed.searchParams.get('key') || '');
    const safeUser = auth.uid.replace(/[^a-zA-Z0-9_-]/g, '_');
    if (!key.startsWith(`recordings/${safeUser}/`)) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Recording does not belong to this account.' }));
      return;
    }

    try {
      const object = await getRecordingObject(key);
      res.writeHead(200, {
        'Content-Type': object.ContentType || 'video/x-matroska',
        'Content-Length': object.ContentLength ? String(object.ContentLength) : undefined,
        'Content-Disposition': object.ContentDisposition || 'attachment; filename="chatscream-recording.mkv"',
        'Cache-Control': 'private, no-store',
      });
      if (object.Body?.pipe) object.Body.pipe(res);
      else if (object.Body?.transformToByteArray) res.end(Buffer.from(await object.Body.transformToByteArray()));
      else res.end();
    } catch (error) {
      console.error('Recording download failed:', error);
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Recording unavailable.' }));
    }
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

/** Bound a single WebSocket message: a MediaRecorder chunk is ~1s of
 *  media, far below this; anything larger is a protocol violation. */
const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 * 1024 });

const DEFAULT_RTMP_URLS = {
  youtube: 'rtmp://a.rtmp.youtube.com/live2/',
  facebook: 'rtmps://live-api-s.facebook.com:443/rtmp/',
  twitch: 'rtmp://live.twitch.tv/app/',
  kick: 'rtmps://fa723fc1b171.global-contribute.live-video.net:443/app/',
  rumble: 'rtmp://live-ingest.rumble.com/live/',
  custom_rtmp: '',
};

const resolveServerUrl = (dest) => {
  if (dest.serverUrl && dest.serverUrl.trim()) return dest.serverUrl.trim();
  const name = String(dest.platform || dest.name || '').toLowerCase();
  for (const [key, url] of Object.entries(DEFAULT_RTMP_URLS)) {
    if (name.includes(key.replace('_', ' ')) || name.includes(key.replace('_', ''))) return url;
  }
  return '';
};

const buildArgs = (outputUrl) => [
  // NOTE: no +nobuffer here. On FFmpeg 8.x, AVFMT_FLAG_NOBUFFER breaks
  // VP8/VP9-in-WebM decoding from a pipe (every packet rejected as
  // invalid data), which is exactly what browsers send. +flush_packets
  // + low_delay + zerolatency still keep the path low-latency.
  '-fflags', '+flush_packets',
  '-flags', 'low_delay',
  '-i', 'pipe:0',
  '-c:v', 'libx264',
  '-preset', 'veryfast',
  '-tune', 'zerolatency',
  '-g', '60',
  '-b:v', '4500k',
  '-maxrate', '4500k',
  '-bufsize', '9000k',
  '-c:a', 'aac',
  '-b:a', '128k',
  '-ar', '44100',
  '-f', 'flv',
  outputUrl,
];

const buildArchiveArgs = (filePath) => [
  // See buildArgs: +nobuffer breaks VP8/VP9 decoding on FFmpeg 8.x.
  '-fflags', '+flush_packets',
  '-flags', 'low_delay',
  '-i', 'pipe:0',
  '-map', '0:v:0',
  '-map', '0:a?',
  '-c', 'copy',
  '-f', 'matroska',
  '-y',
  filePath,
];

/** Standby slate: a server-generated feed (dark slate + silence) that keeps
 *  a destination's RTMP connection alive while the director's feed is
 *  down, instead of a frozen frame or a dead stream. */
const standbyFont = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
].find((p) => {
  try { return fs.existsSync(p); } catch { return false; }
});

const buildStandbyArgs = (outputUrl) => {
  const args = [
    '-f', 'lavfi',
    '-i', 'color=c=0x0b1220:s=1280x720:r=30',
    '-f', 'lavfi',
    '-i', 'anullsrc=r=44100:cl=stereo',
  ];
  if (standbyFont) {
    args.push(
      '-vf',
      `drawtext=fontfile=${standbyFont}:text='Standby — stream resumes shortly':fontcolor=white:fontsize=48:x=(w-text_w)/2:y=(h-text_h)/2:box=1:boxcolor=black@0.5:boxborderw=20`,
    );
  }
  args.push(
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-tune', 'zerolatency',
    '-g', '60',
    '-b:v', '1500k',
    '-maxrate', '1500k',
    '-bufsize', '3000k',
    '-c:a', 'aac',
    '-b:a', '96k',
    '-ar', '44100',
    '-f', 'flv',
    outputUrl,
  );
  return args;
};

const send = (session, payload) => {
  if (session.ws?.readyState === 1) session.ws.send(JSON.stringify(payload));
};

/** Kill one destination's feed process without dropping the destination
 *  record (used for standby swaps and respawns). */
const killFeedProc = (session, destId) => {
  const proc = session.procs.get(destId);
  if (!proc) return;
  session.procs.delete(destId);
  session.intentionalKills.add(destId);
  try { proc.stdin.end(); } catch {}
  try { proc.kill(); } catch {}
};

const stopDestination = (session, destId) => {
  killFeedProc(session, destId);
  session.destinations.delete(destId);
};

const spawnDestination = (session, dest) => {
  const serverUrl = resolveServerUrl(dest);
  if (!serverUrl) {
    send(session, { type: 'destination_error', destId: dest.id, message: 'No RTMP server URL configured.' });
    return;
  }
  const base = serverUrl.endsWith('/') ? serverUrl : `${serverUrl}/`;
  const outputUrl = `${base}${String(dest.streamKey || '').trim()}`;

  const existing = session.procs.get(dest.id);
  if (existing) return;

  console.log(`Spawning FFmpeg for relay session ${session.id}, destination ${dest.id}`);
  const proc = spawn('ffmpeg', buildArgs(outputUrl));
  session.procs.set(dest.id, proc);

  proc.on('error', (error) => {
    send(session, { type: 'destination_error', destId: dest.id, message: `FFmpeg failed: ${error.message}` });
  });

  let stderr = '';
  proc.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
    const lines = stderr.split('\n');
    stderr = lines.pop() || '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (/Output #\d+[^']*to '[^']+'/i.test(line)) {
        send(session, { type: 'destination_connected', destId: dest.id });
      } else if (/connection refused|connection timed out|connection reset|failed to connect|invalid data|authentication failed|403|401|stream key|forbidden/i.test(line)) {
        send(session, { type: 'destination_error', destId: dest.id, message: line });
      }
    }
  });

  proc.on('close', (code) => {
    if (session.procs.get(dest.id) === proc) session.procs.delete(dest.id);
    const intentional = session.intentionalKills.delete(dest.id);
    if (!intentional && code !== 0 && code !== null) {
      send(session, { type: 'destination_error', destId: dest.id, message: `Relay process exited with code ${code}.` });
    }
  });

  // Prime a late-joining process with the cached init segment — but never
  // a stale one: while awaitingInit (after a resume) the next binary
  // chunk becomes the new init segment and is written then.
  if (session.initSegment && !session.awaitingInit && proc.stdin.writable) {
    proc.stdin.write(session.initSegment);
  }
};

/** Swap every live feed for the server-generated standby slate. Called
 *  shortly after the director's socket drops; the RTMP outputs stay up
 *  so platforms show "standby" instead of ending the stream. */
const startStandby = (session) => {
  if (session.standbyActive || !sessions.has(session.id)) return;
  const dests = Array.from(session.destinations.values()).filter((d) => session.procs.has(d.id));
  if (dests.length === 0) return;
  session.standbyActive = true;
  for (const dest of dests) {
    const serverUrl = resolveServerUrl(dest);
    if (!serverUrl) continue;
    const base = serverUrl.endsWith('/') ? serverUrl : `${serverUrl}/`;
    const outputUrl = `${base}${String(dest.streamKey || '').trim()}`;
    killFeedProc(session, dest.id);
    console.log(`Standby feed for relay session ${session.id}, destination ${dest.id}`);
    const proc = spawn('ffmpeg', buildStandbyArgs(outputUrl));
    session.standbyProcs.set(dest.id, proc);
    proc.on('error', (error) => {
      console.error(`Standby FFmpeg failed for ${session.id}/${dest.id}:`, error.message);
    });
    proc.on('close', (code) => {
      if (session.standbyProcs.get(dest.id) === proc) session.standbyProcs.delete(dest.id);
      if (code !== 0 && code !== null) {
        console.warn(`Standby feed for ${session.id}/${dest.id} exited with code ${code}`);
      }
    });
  }
};

const stopStandby = (session) => {
  if (session.standbyTimer) {
    clearTimeout(session.standbyTimer);
    session.standbyTimer = null;
  }
  if (!session.standbyActive && session.standbyProcs.size === 0) return;
  session.standbyActive = false;
  for (const [destId, proc] of Array.from(session.standbyProcs.entries())) {
    session.standbyProcs.delete(destId);
    try { proc.stdin.end(); } catch {}
    try { proc.kill(); } catch {}
  }
};

const startArchive = (session) => {
  if (!session.cloudRecordingAllowed || session.recordingProc) return;
  session.recordingId = randomUUID();
  session.recordingPath = path.join(recordingDir, `${session.recordingId}.mkv`);
  session.recordingStartedAt = Date.now();
  session.recordingProc = spawn('ffmpeg', buildArchiveArgs(session.recordingPath));
  session.recordingProc.on('error', (error) => {
    console.error('Cloud archive FFmpeg failed:', error);
    send(session, { type: 'cloud_recording_error', message: error.message });
  });
  console.log(`Cloud DVR started for ${session.userId}: ${session.recordingId}`);
  send(session, { type: 'cloud_recording_started', recordingId: session.recordingId });
};

/** Finalize one archive segment. Takes a snapshot so a resume can rotate
 *  to a new file while the old segment uploads in the background. Notifies
 *  the attached socket (if any) of the outcome. */
const finalizeArchiveSnapshot = async (snapshot, session) => {
  const { proc, filePath, recordingId, startedAt, authToken, userId, destinations } = snapshot;
  if (!proc || !filePath || !recordingId) return;
  try { proc.stdin.end(); } catch {}
  await new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    proc.once('close', finish);
    setTimeout(() => {
      try { proc.kill('SIGTERM'); } catch {}
      finish();
    }, 10000);
  });

  try {
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 1024) throw new Error('Cloud archive is empty.');
    const uploaded = await uploadRecordingFile({
      filePath,
      userId,
      recordingId,
    });
    const durationSeconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
    const registered = await fetch(`${authBase}/api/recordings`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${authToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: recordingId,
        title: `Live show ${new Date(startedAt).toLocaleString()}`,
        url: uploaded.url,
        storageKey: uploaded.key,
        sizeBytes: uploaded.sizeBytes,
        durationSeconds,
        format: 'mkv',
        createdAt: new Date(startedAt).toISOString(),
        destinations,
      }),
    });
    if (!registered.ok) {
      const text = await registered.text();
      throw new Error(`Recording uploaded but account registration failed: ${registered.status} ${text}`);
    }
    if (session) {
      send(session, {
        type: 'cloud_recording_saved',
        recordingId,
        sizeBytes: uploaded.sizeBytes,
        durationSeconds,
      });
    }
    console.log(`Cloud DVR saved for ${userId}: ${recordingId}`);
  } catch (error) {
    console.error('Cloud DVR finalize failed:', error);
    if (session) send(session, { type: 'cloud_recording_error', message: error.message });
  } finally {
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch {}
  }
};

const finalizeArchive = async (session) => {
  const snapshot = {
    proc: session.recordingProc,
    filePath: session.recordingPath,
    recordingId: session.recordingId,
    startedAt: session.recordingStartedAt,
    authToken: session.authToken,
    userId: session.userId,
    destinations: Array.from(session.destinations.values()).map((dest) => dest.platform || dest.name || 'custom'),
  };
  session.recordingProc = null;
  session.recordingPath = '';
  session.recordingId = '';
  session.recordingStartedAt = 0;
  await finalizeArchiveSnapshot(snapshot, session);
};

/** On resume the archive rotates: the pre-drop segment finalizes in the
 *  background and a fresh file starts with the new init segment, so a
 *  mid-stream EBML header never corrupts the recording. */
const rotateArchive = (session) => {
  if (!session.recordingProc) return;
  const snapshot = {
    proc: session.recordingProc,
    filePath: session.recordingPath,
    recordingId: session.recordingId,
    startedAt: session.recordingStartedAt,
    authToken: session.authToken,
    userId: session.userId,
    destinations: Array.from(session.destinations.values()).map((dest) => dest.platform || dest.name || 'custom'),
  };
  session.recordingProc = null;
  session.recordingPath = '';
  session.recordingId = '';
  session.recordingStartedAt = 0;
  void finalizeArchiveSnapshot(snapshot, session);
  startArchive(session);
};

const destroySession = async (session) => {
  if (session.cleanupTimer) clearTimeout(session.cleanupTimer);
  stopStandby(session);
  for (const destId of Array.from(session.procs.keys())) stopDestination(session, destId);
  await finalizeArchive(session);
  sessions.delete(session.id);
  sessionStore.remove(session.id);
  console.log(`Relay session ${session.id} destroyed`);
};

/** Server-side write backpressure: a destination FFmpeg process whose
 *  stdin buffer is full is not fed further chunks — they are dropped and
 *  counted instead of queueing unboundedly in memory. */
const SERVER_WRITE_HIGH_WATERMARK = 8 * 1024 * 1024;

wss.on('connection', (ws, req) => {
  const origin = String(req.headers.origin || '');
  if (origin && !allowedOrigins.has(origin)) {
    ws.close(1008, 'Origin not allowed');
    return;
  }

  const parsed = new URL(req.url || '/', 'http://relay.local');
  if (parsed.pathname !== '/ws/ingest') {
    ws.close(1008, 'Unsupported WebSocket path');
    return;
  }

  const sessionId = parsed.searchParams.get('session') || '';
  if (!sessionId || sessionId.length > 128) {
    ws.close(1008, 'Missing relay session');
    return;
  }

  // Authenticate BEFORE attaching: the socket is not bound to the session,
  // and no media or command is accepted, until ownership is proven. An
  // unknown session id is rejected outright — sessions are only created
  // by POST /api/broadcast/sessions, never by connecting.
  const session = sessions.get(sessionId);
  if (!session) {
    ws.close(4401, 'Unknown broadcast session');
    return;
  }

  let attached = false;
  let statsTimer = null;

  const attach = (uid, authToken) => {
    if (attached) return;
    attached = true;
    clearTimeout(authTimer);
    // A rejoin takes over: the previous socket (dead tab, stale
    // connection) is closed so two directors cannot feed one session.
    if (session.ws && session.ws !== ws) {
      try { session.ws.close(1000, 'Replaced by a new connection'); } catch {}
    }
    if (session.cleanupTimer) {
      clearTimeout(session.cleanupTimer);
      session.cleanupTimer = null;
    }
    if (session.standbyTimer) {
      clearTimeout(session.standbyTimer);
      session.standbyTimer = null;
    }
    session.ws = ws;
    session.authenticated = true;
    session.userId = uid;
    if (authToken) session.authToken = authToken;
    const resumed = session.hadConnection;
    session.hadConnection = true;
    console.log(`Relay WebSocket attached to ${sessionId}${resumed ? ' (resume)' : ''}`);
    send(session, {
      type: 'authenticated',
      reconnectGraceMs: graceMs,
      resumed,
      standbyActive: session.standbyActive,
      cloudRecordingEnabled: session.cloudRecordingAllowed,
      cloudStorageConfigured: Boolean(session.recordingPolicy.storageConfigured),
      cloudRemainingBytes: session.recordingPolicy.remainingBytes || 0,
    });
    statsTimer = setInterval(() => {
      if (!session.authenticated || session.procs.size === 0 || session.bytesReceived === 0) return;
      const now = Date.now();
      const seconds = Math.max((now - session.lastStatsTime) / 1000, 0.001);
      const bitrate = Math.round((session.bytesReceived * 8) / seconds / 1000);
      send(session, { type: 'stats', bitrate });
      session.bytesReceived = 0;
      session.lastStatsTime = now;
    }, 2000);
  };

  const authTimer = setTimeout(() => {
    if (!attached) ws.close(4403, 'Authentication timeout');
  }, 10000);

  // Ticket path: the single-use ticket minted by POST
  // /api/broadcast/sessions authenticates at attach time.
  const ticket = parsed.searchParams.get('ticket') || '';
  if (ticket) {
    const uid = sessionStore.verifyTicket(sessionId, ticket);
    if (!uid) {
      clearTimeout(authTimer);
      ws.close(4401, 'Invalid or expired connection ticket');
      return;
    }
    attach(uid, null);
  }

  ws.on('message', async (data, isBinary) => {
    if (!attached) {
      // Pre-auth: the only acceptable message is the auth handshake.
      // Binary and anything else is dropped; a wrong token closes the socket.
      if (isBinary) return;
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg.type !== 'auth') {
        ws.close(4401, 'Authentication required');
        return;
      }
      const token = String(msg.token || '');
      const auth = await verifyToken(token);
      const record = sessionStore.get(sessionId);
      if (!auth || !record || record.ownerUid !== auth.uid) {
        ws.close(4401, 'Authentication failed');
        return;
      }
      session.recordingPolicy = await getRecordingPolicy(token);
      session.cloudRecordingAllowed = Boolean(session.recordingPolicy.allowed && isS3Enabled);
      attach(auth.uid, token);
      return;
    }

    if (isBinary) {
      if (!session.authenticated || session.ws !== ws) return;
      session.bytesReceived += data.length;
      if (session.awaitingInit || !session.initSegment) {
        // First chunk of a (re)started encoder: the new init segment +
        // keyframe. It becomes the segment late-joining processes get.
        session.initSegment = data;
        session.awaitingInit = false;
      }
      for (const proc of session.procs.values()) {
        if (!proc.stdin.writable) continue;
        if (proc.stdin.writableLength > SERVER_WRITE_HIGH_WATERMARK) {
          session.droppedChunks++;
          if (session.droppedChunks % 50 === 0) {
            send(session, { type: 'backpressure', droppedChunks: session.droppedChunks });
          }
          continue;
        }
        proc.stdin.write(data);
      }
      if (session.recordingProc?.stdin?.writable) {
        if (session.recordingProc.stdin.writableLength <= SERVER_WRITE_HIGH_WATERMARK) {
          session.recordingProc.stdin.write(data);
        }
      }
      return;
    }

    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }

    if (msg.type === 'start' || msg.type === 'update_destinations') {
      const next = Array.isArray(msg.destinations) ? msg.destinations : [];
      const nextIds = new Set(next.map((dest) => dest.id));
      for (const existingId of Array.from(session.destinations.keys())) {
        if (!nextIds.has(existingId)) stopDestination(session, existingId);
      }
      for (const dest of next) {
        const prev = session.destinations.get(dest.id);
        const changed = !prev || prev.streamKey !== dest.streamKey || prev.serverUrl !== dest.serverUrl;
        session.destinations.set(dest.id, dest);
        if (changed && session.procs.has(dest.id)) {
          // stopDestination drops the destination record; re-add it —
          // the destination is still part of this broadcast.
          stopDestination(session, dest.id);
          session.destinations.set(dest.id, dest);
        }
        if (!session.procs.has(dest.id)) spawnDestination(session, dest);
      }
      if (msg.type === 'start') startArchive(session);
      send(session, { type: 'destinations_updated', count: session.destinations.size });
    } else if (msg.type === 'resume') {
      // The director is back after a drop and the relay had cut the feed
      // over to standby (or the encoder restarted): restart every feed
      // process so the resumed stream decodes from a fresh init segment +
      // keyframe, and rotate the cloud archive so the new header lands in
      // a fresh file. The next binary chunk becomes the new init segment.
      if (!session.hadConnection) return;
      stopStandby(session);
      session.initSegment = null;
      session.awaitingInit = true;
      for (const dest of Array.from(session.destinations.values())) {
        killFeedProc(session, dest.id);
        spawnDestination(session, dest);
      }
      rotateArchive(session);
      send(session, { type: 'resumed' });
    } else if (msg.type === 'retry_destination') {
      const dest = session.destinations.get(msg.destId);
      if (dest) {
        stopDestination(session, msg.destId);
        session.destinations.set(dest.id, dest);
        spawnDestination(session, dest);
      }
    } else if (msg.type === 'stop') {
      await destroySession(session);
      ws.close(1000, 'Broadcast stopped');
    }
  });

  ws.on('close', () => {
    clearTimeout(authTimer);
    if (statsTimer) clearInterval(statsTimer);
    if (!attached) return;
    // Only the socket that currently owns the session may arm standby /
    // destroy timers. A socket replaced by a rejoin must not kill the
    // session its replacement is now feeding.
    const wasCurrent = session.ws === ws;
    if (wasCurrent) {
      session.ws = null;
      session.authenticated = false;
    }
    if (!wasCurrent) return;
    if (!sessions.has(session.id)) return;
    // Keep the RTMP outputs alive with a standby slate while the director
    // reconnects (short delay so a sub-second blip never swaps the feed),
    // and hold the session for the full reconnect grace period.
    if (session.procs.size > 0 && !session.standbyActive && !session.standbyTimer) {
      session.standbyTimer = setTimeout(() => startStandby(session), standbyDelayMs);
    }
    session.cleanupTimer = setTimeout(() => void destroySession(session), graceMs);
    console.log(`Relay session ${session.id} detached; holding RTMP outputs for ${graceMs}ms`);
  });
});

try {
  const version = execFileSync('ffmpeg', ['-version'], { timeout: 5000 }).toString().split('\n')[0];
  console.log(`FFmpeg available: ${version}`);
} catch {
  console.error('FFmpeg is required for ChatScream relay');
  process.exit(1);
}

server.listen(port, '0.0.0.0', () => {
  console.log(
    `ChatScream resilient relay listening on 0.0.0.0:${port}; grace=${graceMs}ms; standbyDelay=${standbyDelayMs}ms; cloudDvr=${isS3Enabled}`,
  );
});
