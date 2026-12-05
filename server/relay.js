import { WebSocketServer } from 'ws';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { getRecordingObject, isS3Enabled, uploadRecordingFile } from './storage.js';
import { createSessionStore } from './relay/sessionStore.js';
import { vodArchivalService } from './services/vodArchival.js';
import {
  ReplayBuffer,
  createClip,
  generatePreview,
  probeMedia,
  validateClipRange,
  writeRecordingManifest,
  deleteRecordingManifest,
  findOrphanedRecordings,
  writeRecoveredManifest,
  readRecoveredManifests,
  deleteRecoveredManifest,
} from './services/recordingDvr.js';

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
// Instant-replay buffer bounds (Assembly Bible Phase 3, item 13).
const replayBufferSeconds = Math.max(
  10,
  Number(process.env.RELAY_REPLAY_BUFFER_SECONDS || 120),
);
const replayBufferMaxBytes = Math.max(
  8 * 1024 * 1024,
  Number(process.env.RELAY_REPLAY_BUFFER_MAX_MB || 96) * 1024 * 1024,
);
// Standardized MP4/H.264/AAC export of finished archives (disable only to
// debug the transcode path; the raw .mkv is then archived as before).
const exportMp4Enabled = String(process.env.RECORDING_EXPORT_MP4 || 'true') !== 'false';
const chunkUploadDir = path.join(recordingDir, 'uploads');
fs.mkdirSync(chunkUploadDir, { recursive: true });

/** Server-owned broadcast sessions: ids + tickets only exist because the
 *  server created them (see ./relay/sessionStore.js). The ingest socket
 *  never invents a session for an id it was handed. */
const sessionStore = createSessionStore();
/** Runtime state per server-owned session id (sockets, FFmpeg procs). */
const sessions = new Map();
/** Recovered recordings (uploaded after a crash, awaiting registration),
 *  grouped by owner uid. Loaded from disk at startup. */
const recoveredByUser = new Map();

/** Register one recording's metadata with the account API. */
const registerRecording = async (authToken, body) => {
  const response = await fetch(`${authBase}/api/recordings`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${authToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Recording registration failed: ${response.status} ${text}`);
  }
  return response.json().catch(() => ({}));
};

/** Read a raw (binary) request body, bounded. */
const readBinaryBody = (req, limitBytes = 16 * 1024 * 1024) =>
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
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

/** Pipe a storage object Body (stream / byte array / buffer) into a file. */
const streamBodyToFile = async (body, filePath) => {
  if (body?.pipe) {
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(filePath);
      body.pipe(out);
      out.on('finish', resolve);
      out.on('error', reject);
      body.on('error', reject);
    });
    return;
  }
  if (typeof body?.transformToByteArray === 'function') {
    fs.writeFileSync(filePath, Buffer.from(await body.transformToByteArray()));
    return;
  }
  if (typeof body?.arrayBuffer === 'function') {
    fs.writeFileSync(filePath, Buffer.from(await body.arrayBuffer()));
    return;
  }
  if (Buffer.isBuffer(body)) {
    fs.writeFileSync(filePath, body);
    return;
  }
  throw new Error('Recording object has no readable body.');
};

/**
 * Crash recovery (Assembly Bible Phase 3, item 13): on startup, any
 * archive file left behind by a dead relay process is uploaded to
 * persistent storage and recorded as a recovered manifest. The file
 * itself is deleted only after the upload succeeds, so a failed upload
 * leaves the recording on disk for the next attempt. Registration
 * happens when the owner next attaches: the relay sends
 * `cloud_recordings_recovered` and the client registers each entry
 * with its own token (the relay never persists auth tokens).
 */
const recoverOrphanedRecordings = async () => {
  if (!isS3Enabled) return;
  const orphans = findOrphanedRecordings(recordingDir, new Set());
  for (const orphan of orphans) {
    const userId = String(orphan.manifest?.userId || '').trim();
    if (!userId) {
      console.warn(
        `Crash recovery: ${orphan.recordingId} has no owner manifest; leaving ${orphan.filePath} on disk.`,
      );
      continue;
    }
    try {
      const uploaded = await uploadRecordingFile({
        filePath: orphan.filePath,
        userId,
        recordingId: orphan.recordingId,
      });
      const startedAt = Number(orphan.manifest?.startedAt) || orphan.mtimeMs;
      writeRecoveredManifest(recordingDir, {
        recordingId: orphan.recordingId,
        userId,
        storageKey: uploaded.key,
        url: uploaded.url,
        sizeBytes: uploaded.sizeBytes,
        durationSeconds: Math.max(0, Math.round((Date.now() - startedAt) / 1000)),
        startedAt: new Date(startedAt).toISOString(),
      });
      try { fs.unlinkSync(orphan.filePath); } catch {}
      deleteRecordingManifest(recordingDir, orphan.recordingId);
      console.log(`Crash recovery: uploaded orphaned recording ${orphan.recordingId} for ${userId}`);
    } catch (error) {
      console.error(`Crash recovery: could not upload ${orphan.recordingId}; leaving on disk:`, error.message);
    }
  }
  for (const manifest of readRecoveredManifests(recordingDir)) {
    const list = recoveredByUser.get(manifest.userId) || [];
    list.push(manifest);
    recoveredByUser.set(manifest.userId, list);
  }
};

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
    /** Instant-replay buffer: bounded ring of recent ingest chunks. */
    replayBuffer: new ReplayBuffer({ maxSeconds: replayBufferSeconds, maxBytes: replayBufferMaxBytes }),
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

  // ── Recording DVR: chunked upload, trim, preview ──────────────────────
  // Chunked upload (Assembly Bible Phase 3, item 13): the browser streams
  // recording chunks straight to persistent storage instead of building
  // one giant in-memory Blob. Each part is a raw binary POST; `complete`
  // reassembles, exports standardized MP4/H.264/AAC, uploads and registers.
  if (req.method === 'POST' && parsed.pathname === '/recordings/upload') {
    const token = readBearer(req);
    const auth = await verifyToken(token);
    if (!auth) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Authentication required.' }));
      return;
    }
    const recordingId = String(parsed.searchParams.get('recordingId') || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    if (!recordingId || recordingId.length > 128) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Invalid recordingId.' }));
      return;
    }
    const uploadDirFor = path.join(chunkUploadDir, recordingId);
    const action = String(parsed.searchParams.get('action') || '');

    if (action === 'parts') {
      const parts = fs.existsSync(uploadDirFor)
        ? fs.readdirSync(uploadDirFor).filter((n) => /^part-\d+$/.test(n)).map((n) => Number(n.slice(5))).sort((a, b) => a - b)
        : [];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ recordingId, parts }));
      return;
    }

    if (action === 'complete') {
      let body = {};
      try {
        body = await readJsonBody(req);
      } catch (error) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: error.message }));
        return;
      }
      const totalParts = Math.max(1, Number(parsed.searchParams.get('totalParts') || body.totalParts || 1));
      const missing = [];
      for (let part = 0; part < totalParts; part += 1) {
        if (!fs.existsSync(path.join(uploadDirFor, `part-${part}`))) missing.push(part);
      }
      if (missing.length > 0) {
        res.writeHead(409, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: 'Missing upload parts.', missing }));
        return;
      }
      const assembledPath = path.join(recordingDir, `${recordingId}.webm`);
      try {
        const out = fs.createWriteStream(assembledPath);
        for (let part = 0; part < totalParts; part += 1) {
          await new Promise((resolve, reject) => {
            const input = fs.createReadStream(path.join(uploadDirFor, `part-${part}`));
            input.on('error', reject);
            input.on('end', resolve);
            input.pipe(out, { end: false });
          });
        }
        await new Promise((resolve, reject) => {
          out.on('finish', resolve);
          out.on('error', reject);
          out.end();
        });
        const durationSeconds = Math.max(0, Number(body.durationSeconds) || 0);
        let uploaded = null;
        let format = 'webm';
        if (exportMp4Enabled) {
          try {
            const exported = await vodArchivalService.exportMp4(
              assembledPath,
              path.join(recordingDir, `${recordingId}.mp4`),
              { separateAudioPath: path.join(recordingDir, `${recordingId}.m4a`) },
            );
            uploaded = await uploadRecordingFile({
              filePath: exported.outputPath,
              userId: auth.uid,
              recordingId,
              contentType: 'video/mp4',
              extension: 'mp4',
            });
            format = 'mp4';
            if (exported.audioPath) {
              try {
                await uploadRecordingFile({
                  filePath: exported.audioPath,
                  userId: auth.uid,
                  recordingId,
                  contentType: 'audio/mp4',
                  extension: 'm4a',
                });
              } catch {}
              try { if (fs.existsSync(exported.audioPath)) fs.unlinkSync(exported.audioPath); } catch {}
            }
            try { if (fs.existsSync(exported.outputPath)) fs.unlinkSync(exported.outputPath); } catch {}
          } catch (exportError) {
            console.warn(`Chunked upload MP4 export failed for ${recordingId}:`, exportError.message);
            uploaded = null;
          }
        }
        if (!uploaded) {
          uploaded = await uploadRecordingFile({ filePath: assembledPath, userId: auth.uid, recordingId, contentType: 'video/webm', extension: 'webm' });
        }
        await registerRecording(token, {
          id: recordingId,
          title: String(body.title || `Live show ${new Date().toLocaleString()}`).slice(0, 160),
          url: uploaded.url,
          storageKey: uploaded.key,
          sizeBytes: uploaded.sizeBytes,
          durationSeconds,
          format,
          createdAt: new Date().toISOString(),
          destinations: [],
        });
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          recordingId,
          storageKey: uploaded.key,
          url: uploaded.url,
          sizeBytes: uploaded.sizeBytes,
          durationSeconds,
          format,
        }));
      } catch (error) {
        console.error('Chunked upload finalize failed:', error);
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: error.message }));
      } finally {
        try { if (fs.existsSync(assembledPath)) fs.unlinkSync(assembledPath); } catch {}
        try { fs.rmSync(uploadDirFor, { recursive: true, force: true }); } catch {}
      }
      return;
    }

    // Default action: store one raw part.
    const part = Number(parsed.searchParams.get('part') || '0');
    if (!Number.isInteger(part) || part < 0 || part > 10000) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Invalid part index.' }));
      return;
    }
    try {
      const bytes = await readBinaryBody(req);
      fs.mkdirSync(uploadDirFor, { recursive: true });
      fs.writeFileSync(path.join(uploadDirFor, `part-${part}`), bytes);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ recordingId, part, sizeBytes: bytes.length }));
    } catch (error) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: error.message }));
    }
    return;
  }

  // Shared ownership check for stored-recording derivatives.
  const ownsRecordingKey = (uid, key) =>
    String(key || '').startsWith(`recordings/${String(uid).replace(/[^a-zA-Z0-9_-]/g, '_')}/`);

  // POST /recordings/trim — cut a standardized MP4 clip out of a stored
  // recording ({ key, startSeconds, endSeconds, title? }). Read-only on
  // the source; the derivative is uploaded and registered as its own
  // recording. The broadcast is never involved.
  if (req.method === 'POST' && parsed.pathname === '/recordings/trim') {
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
    const key = String(body.key || '');
    if (!ownsRecordingKey(auth.uid, key)) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Recording does not belong to this account.' }));
      return;
    }
    const trimId = `trim_${randomUUID()}`;
    const sourcePath = path.join(recordingDir, `${trimId}-source`);
    const outputPath = path.join(recordingDir, `${trimId}.mp4`);
    try {
      const object = await getRecordingObject(key);
      await streamBodyToFile(object.Body, sourcePath);
      const info = await probeMedia(sourcePath);
      const checked = validateClipRange({
        startSeconds: body.startSeconds,
        endSeconds: body.endSeconds,
        durationSeconds: info.durationSeconds,
      });
      if (!checked.valid) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: checked.error }));
        return;
      }
      const clip = await createClip({
        sourcePath,
        startSeconds: checked.startSeconds,
        endSeconds: checked.endSeconds,
        outputPath,
        durationSeconds: info.durationSeconds,
      });
      const uploaded = await uploadRecordingFile({
        filePath: outputPath,
        userId: auth.uid,
        recordingId: trimId,
        contentType: 'video/mp4',
        extension: 'mp4',
      });
      await registerRecording(token, {
        id: trimId,
        title: String(body.title || `Trimmed clip ${new Date().toLocaleString()}`).slice(0, 160),
        url: uploaded.url,
        storageKey: uploaded.key,
        sizeBytes: uploaded.sizeBytes,
        durationSeconds: clip.durationSeconds,
        format: 'mp4',
        createdAt: new Date().toISOString(),
        destinations: [],
      });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        recordingId: trimId,
        storageKey: uploaded.key,
        url: uploaded.url,
        sizeBytes: uploaded.sizeBytes,
        startSeconds: clip.startSeconds,
        endSeconds: clip.endSeconds,
        durationSeconds: clip.durationSeconds,
        format: 'mp4',
      }));
    } catch (error) {
      console.error('Recording trim failed:', error);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: error.message }));
    } finally {
      try { if (fs.existsSync(sourcePath)) fs.unlinkSync(sourcePath); } catch {}
      try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch {}
    }
    return;
  }

  // POST /recordings/preview — poster frame + short preview clip for a
  // stored recording ({ key, atSeconds?, previewSeconds? }). Derivatives
  // are uploaded but NOT registered as recordings; the caller downloads
  // them via /recordings/download with the returned keys.
  if (req.method === 'POST' && parsed.pathname === '/recordings/preview') {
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
    const key = String(body.key || '');
    if (!ownsRecordingKey(auth.uid, key)) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Recording does not belong to this account.' }));
      return;
    }
    const previewId = `preview_${randomUUID()}`;
    const sourcePath = path.join(recordingDir, `${previewId}-source`);
    const clipPath = path.join(recordingDir, `${previewId}.mp4`);
    const posterPath = path.join(recordingDir, `${previewId}.jpg`);
    try {
      const object = await getRecordingObject(key);
      await streamBodyToFile(object.Body, sourcePath);
      const info = await probeMedia(sourcePath);
      const preview = await generatePreview({
        sourcePath,
        atSeconds: body.atSeconds,
        previewSeconds: body.previewSeconds,
        outputPath: clipPath,
        posterPath,
        durationSeconds: info.durationSeconds,
      });
      const clipUploaded = await uploadRecordingFile({
        filePath: clipPath,
        userId: auth.uid,
        recordingId: previewId,
        contentType: 'video/mp4',
        extension: 'mp4',
      });
      const posterUploaded = await uploadRecordingFile({
        filePath: posterPath,
        userId: auth.uid,
        recordingId: `${previewId}-poster`,
        contentType: 'image/jpeg',
        extension: 'jpg',
      });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        recordingId: previewId,
        previewKey: clipUploaded.key,
        previewUrl: clipUploaded.url,
        previewSizeBytes: clipUploaded.sizeBytes,
        previewSeconds: preview.previewSeconds,
        posterKey: posterUploaded.key,
        posterUrl: posterUploaded.url,
        atSeconds: preview.atSeconds,
        durationSeconds: info.durationSeconds,
      }));
    } catch (error) {
      console.error('Recording preview failed:', error);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: error.message }));
    } finally {
      try { if (fs.existsSync(sourcePath)) fs.unlinkSync(sourcePath); } catch {}
      try { if (fs.existsSync(clipPath)) fs.unlinkSync(clipPath); } catch {}
      try { if (fs.existsSync(posterPath)) fs.unlinkSync(posterPath); } catch {}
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
  // Crash-recovery journal: removed only when the archive finalizes
  // cleanly, so a relay crash leaves a recoverable record behind.
  try {
    writeRecordingManifest(recordingDir, {
      recordingId: session.recordingId,
      userId: session.userId,
      startedAt: session.recordingStartedAt,
      filePath: session.recordingPath,
      destinations: Array.from(session.destinations.values()).map((dest) => dest.platform || dest.name || 'custom'),
    });
  } catch (error) {
    console.warn('Could not write recording manifest:', error.message);
  }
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
    const durationSeconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000));

    // Standardized export: transcode the raw .mkv archive to MP4/H.264/AAC
    // (+ separate audio track when present). A failed export falls back to
    // archiving the original file so the recording is never lost.
    let uploaded = null;
    let format = 'mkv';
    let audioStorageKey = '';
    let audioUrl = '';
    if (exportMp4Enabled) {
      try {
        const exported = await vodArchivalService.exportMp4(
          filePath,
          path.join(recordingDir, `${recordingId}.mp4`),
          { separateAudioPath: path.join(recordingDir, `${recordingId}.m4a`) },
        );
        uploaded = await uploadRecordingFile({
          filePath: exported.outputPath,
          userId,
          recordingId,
          contentType: 'video/mp4',
          extension: 'mp4',
        });
        format = 'mp4';
        if (exported.audioPath) {
          try {
            const audioUploaded = await uploadRecordingFile({
              filePath: exported.audioPath,
              userId,
              recordingId,
              contentType: 'audio/mp4',
              extension: 'm4a',
            });
            audioStorageKey = audioUploaded.key;
            audioUrl = audioUploaded.url;
          } catch (audioError) {
            console.warn(`Separate audio track upload failed for ${recordingId}:`, audioError.message);
          } finally {
            try { if (fs.existsSync(exported.audioPath)) fs.unlinkSync(exported.audioPath); } catch {}
          }
        }
        try { if (fs.existsSync(exported.outputPath)) fs.unlinkSync(exported.outputPath); } catch {}
      } catch (exportError) {
        console.warn(`MP4 export failed for ${recordingId}, archiving original .mkv:`, exportError.message);
        uploaded = null;
      }
    }
    if (!uploaded) {
      uploaded = await uploadRecordingFile({
        filePath,
        userId,
        recordingId,
      });
    }

    await registerRecording(authToken, {
      id: recordingId,
      title: `Live show ${new Date(startedAt).toLocaleString()}`,
      url: uploaded.url,
      storageKey: uploaded.key,
      audioStorageKey: audioStorageKey || undefined,
      audioUrl: audioUrl || undefined,
      sizeBytes: uploaded.sizeBytes,
      durationSeconds,
      format,
      createdAt: new Date(startedAt).toISOString(),
      destinations,
    });
    deleteRecordingManifest(recordingDir, recordingId);
    if (session) {
      send(session, {
        type: 'cloud_recording_saved',
        recordingId,
        sizeBytes: uploaded.sizeBytes,
        durationSeconds,
        format,
        audioStorageKey: audioStorageKey || undefined,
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

/**
 * Instant replay (Assembly Bible Phase 3, item 13): cut a clip out of
 * the replay buffer without interrupting the broadcast. The buffer holds
 * the init segment + recent ingest chunks; the clip is materialized to a
 * temp file, transcoded to standardized MP4/H.264/AAC, uploaded, and
 * registered — all in a separate process from the live archive.
 *
 * `startSecondsAgo`/`durationSeconds` describe the window ending
 * `startSecondsAgo` seconds ago (0 = right now). When the session has no
 * auth token (ticket attach), the clip is uploaded but registration is
 * left to the client, which re-registers with its own token.
 */
const createReplayClip = async (session, { startSecondsAgo = 0, durationSeconds = 30 }) => {
  const duration = Math.max(1, Math.min(Number(durationSeconds) || 30, 600));
  const ago = Math.max(0, Number(startSecondsAgo) || 0);
  const nowMs = Date.now();
  const endMs = nowMs - ago * 1000;
  const startMs = endMs - duration * 1000;
  const window = session.replayBuffer.clipWindow(startMs, endMs);
  if (!window) {
    const stats = session.replayBuffer.stats();
    throw new Error(
      stats.entries === 0
        ? 'Replay buffer is empty — no recent footage to clip.'
        : 'Requested clip is outside the replay buffer window.',
    );
  }
  const clipId = `clip_${randomUUID()}`;
  const sourcePath = path.join(recordingDir, `${clipId}.webm`);
  const outputPath = path.join(recordingDir, `${clipId}.mp4`);
  try {
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(sourcePath);
      out.on('finish', resolve);
      out.on('error', reject);
      out.write(window.init);
      for (const chunk of window.chunks) out.write(chunk);
      out.end();
    });
    const probe = await probeMedia(sourcePath).catch(() => ({ durationSeconds: 0 }));
    const clip = await createClip({
      sourcePath,
      startSeconds: 0,
      endSeconds: duration,
      outputPath,
      durationSeconds: probe.durationSeconds || undefined,
    });
    const uploaded = await uploadRecordingFile({
      filePath: outputPath,
      userId: session.userId,
      recordingId: clipId,
      contentType: 'video/mp4',
      extension: 'mp4',
    });
    const registration = {
      id: clipId,
      title: `Instant replay clip ${new Date().toLocaleString()}`,
      url: uploaded.url,
      storageKey: uploaded.key,
      sizeBytes: uploaded.sizeBytes,
      durationSeconds: clip.durationSeconds,
      format: 'mp4',
      createdAt: new Date().toISOString(),
      destinations: Array.from(session.destinations.values()).map((dest) => dest.platform || dest.name || 'custom'),
    };
    let registered = false;
    if (session.authToken) {
      try {
        await registerRecording(session.authToken, registration);
        registered = true;
      } catch (error) {
        console.warn(`Replay clip ${clipId} uploaded but registration failed:`, error.message);
      }
    }
    return { ...registration, recordingId: clipId, registered };
  } finally {
    try { if (fs.existsSync(sourcePath)) fs.unlinkSync(sourcePath); } catch {}
    try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch {}
  }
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
      replayBufferSeconds,
    });
    // Crash-recovered recordings uploaded at startup, awaiting
    // registration with the client's token (see recoverOrphanedRecordings).
    const recovered = recoveredByUser.get(uid) || [];
    if (recovered.length > 0) {
      send(session, { type: 'cloud_recordings_recovered', recordings: recovered });
    }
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
        session.replayBuffer.setInitSegment(data);
      }
      // Instant-replay buffer: bounded ring of recent chunks (never the
      // archive — clips cut from here cannot interrupt the broadcast).
      session.replayBuffer.push(data, Date.now());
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
    } else if (msg.type === 'create_clip') {
      // Instant replay: cut a clip from the replay buffer without
      // interrupting the broadcast or the cloud archive.
      try {
        const clip = await createReplayClip(session, {
          startSecondsAgo: msg.startSecondsAgo,
          durationSeconds: msg.durationSeconds,
        });
        send(session, {
          type: 'replay_clip_ready',
          recordingId: clip.recordingId,
          url: clip.url,
          storageKey: clip.storageKey,
          sizeBytes: clip.sizeBytes,
          durationSeconds: clip.durationSeconds,
          registered: clip.registered,
        });
      } catch (error) {
        send(session, { type: 'replay_clip_error', message: error.message });
      }
    } else if (msg.type === 'recovered_registered') {
      // The client registered crash-recovered recordings with its own
      // token; the relay can forget them now.
      const ids = Array.isArray(msg.recordingIds) ? msg.recordingIds : [];
      const remaining = (recoveredByUser.get(session.userId) || []).filter((entry) => {
        if (!ids.includes(entry.recordingId)) return true;
        deleteRecoveredManifest(recordingDir, entry.recordingId);
        return false;
      });
      if (remaining.length > 0) recoveredByUser.set(session.userId, remaining);
      else recoveredByUser.delete(session.userId);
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

// Crash recovery runs before the relay accepts traffic: orphaned
// archives from a previous process are uploaded first, so a restart
// never silently drops a recording.
await recoverOrphanedRecordings().catch((error) => {
  console.error('Crash recovery sweep failed:', error);
});

server.listen(port, '0.0.0.0', () => {
  console.log(
    `ChatScream resilient relay listening on 0.0.0.0:${port}; grace=${graceMs}ms; standbyDelay=${standbyDelayMs}ms; cloudDvr=${isS3Enabled}; replayBuffer=${replayBufferSeconds}s`,
  );
});
