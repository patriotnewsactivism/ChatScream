import { WebSocketServer } from 'ws';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { getRecordingObject, isS3Enabled, uploadRecordingFile } from './storage.js';
import { createSessionStore } from './relay/sessionStore.js';
import {
  groupDestinationsForSharedEncode,
  formatForDestination,
  buildSharedEncodeArgs,
  createTeeMonitor,
  probeHardwareEncoders,
  selectVideoEncoder,
  encoderArgs,
  DEFAULT_SHARED_ENCODE_BITRATE_KBPS,
} from './services/sharedEncode.js';
import {
  createSessionMeter,
  estimateUsageCost,
  hasBillableUsage,
  DEFAULT_COST_RATES,
} from './services/relayUsage.js';
import { assessSession, reaperPolicyFromEnv } from './services/workerReaper.js';
import {
  buildDestinationOutputUrl,
  resolveDefaultIngestUrl,
} from '../shared/destinationCatalog.js';
import { validateRtmpDestination, isValidStreamKey } from './services/rtmpDestinationValidator.js';
import { maxConcurrentSessionsForPlan, splitDestinationsByPlan } from './services/planLimits.js';
import { createRateLimiter } from './services/rateLimiter.js';
import { audit } from './services/auditLog.js';
import { createHeartbeat } from './services/wsHeartbeat.js';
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
// ── Cost optimization (Assembly Bible Phase 4, item 16) ──────────────
// Encode once, distribute to many: compatible destinations share one
// FFmpeg encode via the tee muxer instead of one re-encode each.
// RELAY_SHARED_ENCODE=false restores the old one-process-per-destination
// behaviour. RELAY_HW_ENCODER=auto|hardware|software picks the encoder
// (see server/services/sharedEncode.js selectVideoEncoder).
const sharedEncodeEnabled = String(process.env.RELAY_SHARED_ENCODE || 'true') !== 'false';
const hwEncoderPreference = String(process.env.RELAY_HW_ENCODER || 'auto');
// Abandoned-worker termination: sessions nobody uses are reaped on a
// sweep (see server/services/workerReaper.js). Never-attached sessions
// previously leaked until the relay restarted.
const reaperPolicy = reaperPolicyFromEnv(process.env);
const reaperSweepMs = Math.max(1000, Number(process.env.RELAY_REAPER_SWEEP_MS || 30000));
// Durable usage ledger: one JSONL line per finished session with
// billable usage. The account API is also notified best-effort (see
// finalizeSessionUsage); the ledger is the fallback that survives a
// failed report.
const usageLedgerPath = process.env.RELAY_USAGE_LEDGER_PATH || path.join(recordingDir, 'usage.jsonl');
// Hardware encoders are probed once at startup (a real encode, not a
// listing — a driver-less box still lists h264_nvenc). Sessions that
// start before the probe resolves use libx264.
let hardwareEncoders = [];
probeHardwareEncoders()
  .then((list) => {
    hardwareEncoders = list;
    if (list.length > 0) console.log(`Relay hardware encoders available: ${list.join(', ')}`);
    return list;
  })
  .catch(() => []);

/** Pick the video encoder for a (re)spawn. `encodeCount` is how many
 *  encodes will be running concurrently once this one starts. */
const chooseEncoder = (encodeCount, videoBitrateKbps) => {
  const choice = selectVideoEncoder({
    availableHardwareEncoders: hardwareEncoders,
    encodeCount,
    videoBitrateKbps,
    preference: hwEncoderPreference,
  });
  return choice;
};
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
/** Rate limits (Assembly Bible Phase 5, item 18): session creation and
 *  WebSocket connection attempts are bounded per IP / per user so one
 *  client cannot fan out into parallel broadcasts or hammer auth. */
const sessionCreateLimiter = createRateLimiter({ windowMs: 60_000, max: 10 });
const wsConnectLimiter = createRateLimiter({ windowMs: 60_000, max: 30 });
const httpPostLimiter = createRateLimiter({ windowMs: 60_000, max: 60 });
/** Validated custom RTMP URLs, cached briefly so a resume/retry does not
 *  re-resolve DNS on every respawn (cache key is the raw server URL). */
const validatedRtmpUrls = new Map();
const VALIDATED_URL_TTL_MS = 5 * 60 * 1000;
/** Dev/test escape hatch ONLY: allow custom RTMP destinations pointing
 *  at private/loopback hosts (local RTMP servers). Never set in
 *  production — it disables the SSRF guard. */
const allowPrivateRtmp = process.env.RELAY_ALLOW_PRIVATE_RTMP === '1';
if (allowPrivateRtmp) {
  console.warn('[relay] RELAY_ALLOW_PRIVATE_RTMP=1: custom RTMP destinations may target internal hosts. Never enable in production.');
}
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

/** Server-side subscription facts for plan enforcement (see
 *  server/services/planLimits.js). The relay fetches them from the API
 *  with the same bearer token that proved ownership; on any failure it
 *  falls back to the free tier rather than failing open. */
const getPlanInfo = async (token) => {
  try {
    const response = await fetch(`${authBase}/api/auth/plan`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok) return { plan: 'free', status: 'active', email: '' };
    const data = await response.json().catch(() => ({}));
    return {
      plan: String(data?.plan || 'free'),
      status: String(data?.status || 'active'),
      email: String(data?.email || ''),
    };
  } catch (error) {
    console.warn('Plan lookup failed; enforcing free-tier limits:', error.message);
    return { plan: 'free', status: 'active', email: '' };
  }
};

/** Client IP for rate limiting. Trusts X-Forwarded-For because the relay
 *  runs behind a proxy (Render/Cloud Run) — the socket address would be
 *  the proxy for every client. Only meaningful because the relay is not
 *  directly exposed; a directly-exposed deploy must not trust this header. */
const clientIp = (req) => {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.socket?.remoteAddress || 'unknown';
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

const createRuntimeSession = (id, ownerUid, planInfo = { plan: 'free', status: 'active', email: '' }) => {
  const session = {
    id,
    ownerUid,
    plan: planInfo.plan,
    planStatus: planInfo.status,
    planEmail: planInfo.email,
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
    /** Cost optimization (item 16): creation / last-ingest clocks for
     *  the abandoned-worker reaper, and the per-session usage meter. */
    createdAt: Date.now(),
    lastIngestAt: null,
    standbySince: null,
    reapedReason: null,
    encoderUsed: null,
    /** Shared-encode groups: groupKey -> { proc, destIds, outputs,
     *  teeMonitor, startedAt }. session.procs still maps every
     *  destination id to its feed process (shared procs appear once
     *  per destination in the group) so existing checks keep working. */
    groups: new Map(),
    meter: createSessionMeter({ sessionId: id, userId: ownerUid }),
    cloudRecordingAllowed: false,
    recordingProc: null,
    recordingPath: '',
    recordingId: '',
    recordingStartedAt: 0,
    recordingPolicy: { allowed: false, storageConfigured: false, remainingBytes: 0 },
    /** One replay-clip transcode at a time (see create_clip handler). */
    clipInFlight: false,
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

  // Resource-intensive recording endpoints are bounded per IP (60/min):
  // chunked uploads, trims, and previews each spawn FFmpeg + storage I/O.
  if (req.method === 'POST' && parsed.pathname.startsWith('/recordings/')) {
    const ip = clientIp(req);
    const limit = httpPostLimiter.hit(`ip:${ip}`);
    if (!limit.allowed) {
      audit('relay.http_rate_limited', { ip, path: parsed.pathname, resetInMs: limit.resetInMs });
      res.writeHead(429, { 'content-type': 'application/json', 'Retry-After': String(Math.ceil(limit.resetInMs / 1000)) });
      res.end(JSON.stringify({ message: 'Too many requests. Try again shortly.' }));
      return;
    }
  }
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
        /** Cost optimization (item 16): what this relay can do, so the
         *  client can estimate with the same numbers the meter uses. */
        sharedEncode: sharedEncodeEnabled,
        hardwareEncoders,
        costRates: DEFAULT_COST_RATES,
        reaper: {
          sweepMs: reaperSweepMs,
          unattachedTtlMs: reaperPolicy.unattachedTtlMs,
          ingestIdleMs: reaperPolicy.ingestIdleMs,
          standbyMaxMs: reaperPolicy.standbyMaxMs,
          maxSessionMs: reaperPolicy.maxSessionMs,
        },
      }),
    );
    return;
  }

  // ── Server-owned broadcast sessions ──────────────────────────────────
  // POST /api/broadcast/sessions — authenticated; creates a session and
  // returns a short-lived single-use ticket for the ingest socket. With
  // { sessionId } in the body it mints a fresh ticket for an existing
  // session the caller owns (director rejoin) instead of creating one.
  // Rate-limited per IP and per user; one live session per user (two for
  // business) so a stolen token cannot fan out into parallel broadcasts.
  if (req.method === 'POST' && parsed.pathname === '/api/broadcast/sessions') {
    const ip = clientIp(req);
    const ipLimit = sessionCreateLimiter.hit(`ip:${ip}`);
    if (!ipLimit.allowed) {
      audit('relay.session_create_rate_limited', { ip, resetInMs: ipLimit.resetInMs });
      res.writeHead(429, { 'content-type': 'application/json', 'Retry-After': String(Math.ceil(ipLimit.resetInMs / 1000)) });
      res.end(JSON.stringify({ message: 'Too many session requests. Try again shortly.' }));
      return;
    }
    const token = readBearer(req);
    const auth = await verifyToken(token);
    if (!auth) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Authentication required.' }));
      return;
    }
    const userLimit = sessionCreateLimiter.hit(`uid:${auth.uid}`);
    if (!userLimit.allowed) {
      audit('relay.session_create_rate_limited', { uid: auth.uid, resetInMs: userLimit.resetInMs });
      res.writeHead(429, { 'content-type': 'application/json', 'Retry-After': String(Math.ceil(userLimit.resetInMs / 1000)) });
      res.end(JSON.stringify({ message: 'Too many session requests. Try again shortly.' }));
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
    const planInfo = await getPlanInfo(token);
    const liveForUser = Array.from(sessions.values()).filter((s) => s.ownerUid === auth.uid).length;
    if (liveForUser >= maxConcurrentSessionsForPlan(planInfo.plan)) {
      audit('relay.session_create_rejected', { uid: auth.uid, plan: planInfo.plan, liveForUser });
      res.writeHead(409, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 'session_limit', message: 'You already have a live broadcast session. Stop it before starting another.' }));
      return;
    }
    const created = sessionStore.createWithTicket(auth.uid);
    if (!created) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Could not create broadcast session.' }));
      return;
    }
    const session = createRuntimeSession(created.sessionId, auth.uid, planInfo);
    session.authToken = token;
    audit('relay.session_created', { uid: auth.uid, sessionId: created.sessionId, plan: planInfo.plan });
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
        /** Cost optimization (item 16): live metered usage for this
         *  session (a non-closing read — it never disturbs the meter). */
        usage: session.meter.peek(),
        sharedEncode: sharedEncodeEnabled,
        encoder: session.encoderUsed || null,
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

/** Default ingest URLs, drawn from the shared destination catalog
 *  (shared/destinationCatalog.js) so the UI, preflight, and relay agree.
 *  Platforms with per-broadcast URLs (LinkedIn, Instagram, X) and
 *  user-supplied URLs (Custom RTMP, SRT) have no default: the destination
 *  must carry its own serverUrl. */
const DEFAULT_RTMP_URLS = {
  youtube: 'rtmp://a.rtmp.youtube.com/live2/',
  facebook: 'rtmps://live-api-s.facebook.com:443/rtmp/',
  twitch: 'rtmp://live.twitch.tv/app/',
  tiktok: 'rtmp://push.tiktokv.com/live/',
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
  // Catalog lookup by Platform enum value ('YouTube' -> 'youtube') covers
  // platforms whose key does not appear in the destination name.
  return resolveDefaultIngestUrl(dest.platform) || '';
};

/**
 * Build the FFmpeg output URL for a destination, enforcing the SSRF
 * guard on custom RTMP hosts (Assembly Bible Phase 5, item 18).
 *
 * - A director-supplied serverUrl is validated (scheme, DNS → public IP
 *   only, stream-key shape) and the result cached briefly; a failure
 *   sends `destination_error` and audits the block — no FFmpeg process
 *   is ever spawned for it.
 * - Built-in platform URLs are server constants and trusted, but the
 *   stream key is still shape-checked (a key with URL syntax could
 *   rewrite the URL FFmpeg connects to).
 * - SRT URLs pass through unchanged (item 17): the stream key lives
 *   inside them as a streamid parameter; RTMP(S) appends the key.
 *
 * Returns the full output URL, or null when the destination must not start.
 */
const resolveOutputUrl = async (session, dest) => {
  const streamKey = String(dest.streamKey || '').trim();
  if (!isValidStreamKey(streamKey)) {
    send(session, {
      type: 'destination_error',
      destId: dest.id,
      message: 'Stream key is missing or contains characters that are not allowed.',
    });
    return null;
  }
  const customUrl = String(dest.serverUrl || '').trim();
  if (customUrl) {
    const cached = validatedRtmpUrls.get(customUrl);
    if (cached && cached.expiresAt > Date.now()) {
      if (!cached.ok) {
        send(session, { type: 'destination_error', destId: dest.id, message: cached.error });
        return null;
      }
      return `${cached.url}${streamKey}`;
    }
    const checked = await validateRtmpDestination(
      { serverUrl: customUrl, streamKey },
      { allowPrivate: allowPrivateRtmp },
    );
    validatedRtmpUrls.set(customUrl, {
      ok: checked.ok,
      url: checked.url || '',
      error: checked.error || '',
      expiresAt: Date.now() + VALIDATED_URL_TTL_MS,
    });
    if (!checked.ok) {
      audit('relay.destination_blocked', { uid: session.userId, sessionId: session.id, destId: dest.id, reason: checked.error });
      send(session, { type: 'destination_error', destId: dest.id, message: checked.error });
      return null;
    }
    return `${checked.url}${streamKey}`;
  }
  const serverUrl = resolveServerUrl(dest);
  if (!serverUrl) {
    send(session, { type: 'destination_error', destId: dest.id, message: 'No RTMP server URL configured.' });
    return null;
  }
  // Catalog URL builder: SRT URLs pass through unchanged, RTMP(S) appends
  // the stream key.
  return buildDestinationOutputUrl(serverUrl, streamKey);
};

/** Per-destination encode arguments. Defaults preserve the old
 *  behaviour exactly (libx264 veryfast, 4500k); the encoder and
 *  bitrate are parameters so the cost-optimization path can pick a
 *  hardware encoder or a group bitrate (see chooseEncoder). */
const buildArgs = (outputUrl, { encoder = 'libx264', videoBitrateKbps = 4500 } = {}) => [
  // NOTE: no +nobuffer here. On FFmpeg 8.x, AVFMT_FLAG_NOBUFFER breaks
  // VP8/VP9-in-WebM decoding from a pipe (every packet rejected as
  // invalid data), which is exactly what browsers send. +flush_packets
  // + low_delay + zerolatency still keep the path low-latency.
  '-fflags', '+flush_packets',
  '-flags', 'low_delay',
  '-i', 'pipe:0',
  ...encoderArgs(encoder),
  '-g', '60',
  '-b:v', `${videoBitrateKbps}k`,
  '-maxrate', `${videoBitrateKbps}k`,
  '-bufsize', `${videoBitrateKbps * 2}k`,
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

/** Full RTMP output URL for a destination (server URL + stream key). */
/** Validated output URL for a destination (async: SSRF guard may resolve DNS). */
const outputUrlFor = (session, dest) => resolveOutputUrl(session, dest);

/**
 * Kill one shared-encode group's process without respawning it. Marks
 * every destination in the group as intentionally killed (so the proc
 * close handler stays silent) and closes their encode metering.
 */
const killGroupProc = (session, groupKey) => {
  const record = session.groups.get(groupKey);
  if (!record) return;
  session.groups.delete(groupKey);
  for (const destId of record.destIds) {
    if (session.procs.get(destId) === record.proc) session.procs.delete(destId);
    session.intentionalKills.add(destId);
    session.meter.noteEncodeEnd(destId);
  }
  try { record.proc.stdin.end(); } catch {}
  try { record.proc.kill(); } catch {}
};

/**
 * Spawn one shared encode for a group of format-compatible
 * destinations (item 16): a single FFmpeg process encodes the ingest
 * once and tees it to every destination's RTMP URL. Fault isolation
 * comes from `onfail=ignore` on every tee slave (see
 * buildSharedEncodeArgs) plus the tee stderr monitor, which reports
 * each slave's failure to the director as that destination's error —
 * one dead destination never takes the others down.
 *
 * Idempotent: a group whose process is already running is left alone.
 */
const spawnGroup = async (session, group) => {
  const existing = session.groups.get(group.key);
  if (existing?.proc) return;
  // URLs resolve through the SSRF-validated resolver (item 18); a
  // failure already sends that destination its specific error, so
  // nothing is spawned for it and no generic error is sent here.
  const resolved = await Promise.all(
    group.destinations.map(async (dest) => ({ destId: dest.id, url: await outputUrlFor(session, dest) })),
  );
  const outputs = resolved.filter((output) => output.url);
  if (outputs.length === 0) return;
  const { encoder } = chooseEncoder(outputs.length, group.videoBitrateKbps);
  session.encoderUsed = encoder;
  let args;
  try {
    args = buildSharedEncodeArgs({
      outputs,
      videoBitrateKbps: group.videoBitrateKbps,
      encoder,
      videoCodec: group.videoCodec,
      audioCodec: group.audioCodec,
    });
  } catch (error) {
    // A group whose format the relay cannot encode (e.g. AV1 over
    // RTMP/FLV) fails loudly per destination instead of silently
    // sending the wrong codec — and never touches the other groups.
    console.warn(`Shared encode for relay session ${session.id} not started:`, error.message);
    for (const dest of group.destinations) {
      send(session, { type: 'destination_error', destId: dest.id, message: error.message });
    }
    return;
  }
  console.log(
    `Spawning shared FFmpeg encode for relay session ${session.id}: ` +
      `${outputs.length} destination(s), ${group.videoBitrateKbps}k, ${encoder}`,
  );
  const proc = spawn('ffmpeg', args);
  const teeMonitor = createTeeMonitor(outputs.map((output) => output.url));
  const urlToDestId = new Map(outputs.map((output) => [output.url, output.destId]));
  const record = {
    key: group.key,
    proc,
    destIds: new Set(outputs.map((output) => output.destId)),
    outputs,
    teeMonitor,
    startedAt: Date.now(),
    stderrBuf: '',
  };
  session.groups.set(group.key, record);
  for (const destId of record.destIds) {
    session.procs.set(destId, proc);
    session.meter.noteEncodeStart(destId, record.startedAt);
  }

  proc.on('error', (error) => {
    for (const destId of record.destIds) {
      send(session, { type: 'destination_error', destId, message: `FFmpeg failed: ${error.message}` });
    }
  });

  proc.stderr.on('data', (chunk) => {
    record.stderrBuf += chunk.toString();
    const lines = record.stderrBuf.split('\n');
    record.stderrBuf = lines.pop() || '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      for (const event of teeMonitor.feed(line)) {
        const destId = urlToDestId.get(event.destUrl);
        if (!destId) continue;
        if (event.type === 'slave_connected') {
          send(session, { type: 'destination_connected', destId });
        } else {
          send(session, { type: 'destination_error', destId, message: `Relay output failed: ${event.reason}` });
        }
      }
    }
  });

  proc.on('close', (code) => {
    if (session.groups.get(group.key)?.proc === proc) session.groups.delete(group.key);
    const intentional = new Set(
      [...record.destIds].filter((destId) => session.intentionalKills.has(destId)),
    );
    for (const destId of record.destIds) {
      if (session.procs.get(destId) === proc) session.procs.delete(destId);
      session.intentionalKills.delete(destId);
      session.meter.noteEncodeEnd(destId);
    }
    if (code !== 0 && code !== null) {
      for (const destId of record.destIds) {
        if (!intentional.has(destId)) {
          send(session, { type: 'destination_error', destId, message: `Relay process exited with code ${code}.` });
        }
      }
    }
  });

  // Prime a late-joining process with the cached init segment — but never
  // a stale one: while awaitingInit (after a resume) the next binary
  // chunk becomes the new init segment and is written then.
  // The primed bytes are real egress (they reach every destination in
  // the group), so meter them: without this, media that arrived before
  // the group spawned — e.g. while the async URL validation was still
  // resolving — is written but never counted.
  if (session.initSegment && !session.awaitingInit && proc.stdin.writable) {
    proc.stdin.write(session.initSegment);
    for (const destId of record.destIds) session.meter.addEgress(destId, session.initSegment.length);
  }
};

/** Spawn (or join) the shared-encode group a destination belongs to. */
const spawnGroupDestination = async (session, dest) => {
  const group = groupDestinationsForSharedEncode([...session.destinations.values()])
    .find((candidate) => candidate.destinations.some((d) => d.id === dest.id));
  if (!group) return;
  await spawnGroup(session, group);
};

/** Respawn the whole group a destination belongs to (retry / resume). */
const respawnDestinationGroup = async (session, destId) => {
  const group = groupDestinationsForSharedEncode([...session.destinations.values()])
    .find((candidate) => candidate.destinations.some((d) => d.id === destId));
  if (!group) return;
  killGroupProc(session, group.key);
  await spawnGroup(session, group);
};

/**
 * Sync live destination groups to a new destination list (shared-encode
 * mode): remove destinations that left, kill groups whose membership,
 * stream keys, server URLs or formats changed, and spawn groups that
 * are new. Groups that match exactly are untouched — their encodes
 * keep running.
 */
const syncDestinationGroups = async (session, next) => {
  const nextIds = new Set(next.map((dest) => dest.id));
  for (const existingId of [...session.destinations.keys()]) {
    if (!nextIds.has(existingId)) stopDestination(session, existingId);
  }
  const prevById = new Map([...session.destinations.entries()]);
  for (const dest of next) session.destinations.set(dest.id, dest);
  const groups = groupDestinationsForSharedEncode(next);
  for (const [key, record] of [...session.groups.entries()]) {
    const wanted = groups.find((group) => group.key === key);
    const sameMembers =
      wanted &&
      wanted.destinations.length === record.destIds.size &&
      wanted.destinations.every((dest) => record.destIds.has(dest.id));
    const sameKeys =
      wanted &&
      wanted.destinations.every((dest) => {
        const prev = prevById.get(dest.id);
        return (
          prev &&
          prev.streamKey === dest.streamKey &&
          prev.serverUrl === dest.serverUrl &&
          JSON.stringify(prev.format || null) === JSON.stringify(dest.format || null)
        );
      });
    if (!wanted || !sameMembers || !sameKeys) killGroupProc(session, key);
  }
  for (const group of groups) {
    if (!session.groups.has(group.key)) void spawnGroup(session, group);
  }
};

/** Kill one destination's feed process without dropping the destination
 *  record (used for standby swaps and respawns). In shared-encode mode
 *  the process serves the whole group, so the group is respawned
 *  without this destination (a tee slave cannot be removed live). */
const killFeedProc = (session, destId) => {
  const proc = session.procs.get(destId);
  if (!proc) return;
  session.procs.delete(destId);
  session.intentionalKills.add(destId);
  session.meter.noteEncodeEnd(destId);
  if (sharedEncodeEnabled) {
    const groupEntry = [...session.groups.values()].find((record) => record.proc === proc);
    if (groupEntry) {
      groupEntry.destIds.delete(destId);
      const remaining = [...session.destinations.values()].filter((dest) =>
        groupEntry.destIds.has(dest.id),
      );
      killGroupProc(session, groupEntry.key);
      if (remaining.length > 0) {
        for (const group of groupDestinationsForSharedEncode(remaining)) void spawnGroup(session, group);
      }
      return;
    }
  }
  try { proc.stdin.end(); } catch {}
  try { proc.kill(); } catch {}
};

const stopDestination = (session, destId) => {
  killFeedProc(session, destId);
  session.destinations.delete(destId);
};

/** Kill every live feed process without respawning (session destroy). */
const killAllFeedProcs = (session) => {
  for (const key of [...session.groups.keys()]) killGroupProc(session, key);
  for (const destId of [...session.procs.keys()]) {
    const proc = session.procs.get(destId);
    session.procs.delete(destId);
    session.intentionalKills.add(destId);
    session.meter.noteEncodeEnd(destId);
    try { proc.stdin.end(); } catch {}
    try { proc.kill(); } catch {}
  }
};

const spawnDestination = async (session, dest) => {
  if (sharedEncodeEnabled) {
    await spawnGroupDestination(session, dest);
    return;
  }
  const outputUrl = await resolveOutputUrl(session, dest);
  if (!outputUrl) return;
  // The per-destination path only encodes H.264/AAC (like the shared
  // path): a destination demanding another codec fails loudly instead
  // of receiving the wrong format.
  const format = formatForDestination(dest);
  if (format.videoCodec !== 'h264' || format.audioCodec !== 'aac') {
    send(session, {
      type: 'destination_error',
      destId: dest.id,
      message: `Unsupported format ${format.videoCodec}/${format.audioCodec} (this relay encodes H.264/AAC).`,
    });
    return;
  }

  const existing = session.procs.get(dest.id);
  if (existing) return;

  const { encoder } = chooseEncoder(Math.max(1, session.destinations.size), DEFAULT_SHARED_ENCODE_BITRATE_KBPS);
  session.encoderUsed = encoder;
  console.log(`Spawning FFmpeg for relay session ${session.id}, destination ${dest.id} (${encoder})`);
  const proc = spawn('ffmpeg', buildArgs(outputUrl, { encoder }));
  session.procs.set(dest.id, proc);
  session.meter.noteEncodeStart(dest.id);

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
    session.meter.noteEncodeEnd(dest.id);
    if (!intentional && code !== 0 && code !== null) {
      send(session, { type: 'destination_error', destId: dest.id, message: `Relay process exited with code ${code}.` });
    }
  });

  // Prime a late-joining process with the cached init segment — but never
  // a stale one: while awaitingInit (after a resume) the next binary
  // chunk becomes the new init segment and is written then.
  // Meter the primed bytes as egress (they reach the destination); see
  // the shared-encode prime above.
  if (session.initSegment && !session.awaitingInit && proc.stdin.writable) {
    proc.stdin.write(session.initSegment);
    session.meter.addEgress(dest.id, session.initSegment.length);
  }
};

/** Swap every live feed for the server-generated standby slate. Called
 *  shortly after the director's socket drops; the RTMP outputs stay up
 *  so platforms show "standby" instead of ending the stream. */
const startStandby = async (session) => {
  if (session.standbyActive || !sessions.has(session.id)) return;
  const dests = Array.from(session.destinations.values()).filter((d) => session.procs.has(d.id));
  if (dests.length === 0) return;
  session.standbyActive = true;
  session.standbySince = Date.now();
  session.meter.noteStandbyStart();
  for (const dest of dests) {
    const outputUrl = await resolveOutputUrl(session, dest);
    if (!outputUrl) continue;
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
  session.standbySince = null;
  session.meter.noteStandbyEnd();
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
  killAllFeedProcs(session);
  await finalizeArchive(session);
  sessions.delete(session.id);
  sessionStore.remove(session.id);
  finalizeSessionUsage(session);
  console.log(`Relay session ${session.id} destroyed`);
};

/**
 * Report one finished session's metered usage to the account API so
 * it lands in the durable per-customer ledger
 * (POST /api/cloud-v2/relay-usage). Best-effort and never blocking:
 * the relay never holds a destroy (or a reaper sweep) on a billing
 * call, and the JSONL ledger below is the durable fallback when the
 * report fails.
 */
const reportUsageToAccountApi = async (authToken, record) => {
  const response = await fetch(`${authBase}/api/cloud-v2/relay-usage`, {
    method: 'POST',
    headers: { authorization: `Bearer ${authToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(record),
  });
  if (!response.ok) {
    throw new Error(`Relay usage report failed: ${response.status}`);
  }
};

/** Close a session's meter and persist the record (item 16). A
 *  session that consumed nothing leaves no ledger line. */
const finalizeSessionUsage = (session) => {
  let record;
  try {
    record = session.meter.snapshot();
    record.estimatedCost = estimateUsageCost(record);
    record.sharedEncode = sharedEncodeEnabled;
    record.encoder = session.encoderUsed || null;
    if (session.reapedReason) record.reapedReason = session.reapedReason;
  } catch (error) {
    console.warn(`Relay session ${session.id}: usage snapshot failed:`, error.message);
    return;
  }
  if (!hasBillableUsage(record)) return;
  try {
    fs.appendFileSync(usageLedgerPath, `${JSON.stringify(record)}\n`);
  } catch (error) {
    console.warn(`Relay usage ledger write failed (${usageLedgerPath}):`, error.message);
  }
  if (session.authToken) {
    reportUsageToAccountApi(session.authToken, record).catch((error) => {
      console.warn(`Relay session ${session.id}: usage report failed (ledger kept):`, error.message);
    });
  }
};

/** Abandoned-worker sweep (item 16): destroy sessions the reaper
 *  policy condemns — never attached, ingest-idle, standby-abandoned,
 *  or past the lifetime cap. Live broadcasts are never candidates. */
const sweepAbandonedSessions = async () => {
  const now = Date.now();
  for (const session of [...sessions.values()]) {
    const verdict = assessSession(
      {
        createdAt: session.createdAt,
        hadConnection: session.hadConnection,
        hasSocket: Boolean(session.ws),
        lastIngestAt: session.lastIngestAt,
        standbyActive: session.standbyActive,
        standbySince: session.standbySince,
        liveProcCount: session.procs.size + session.standbyProcs.size,
      },
      now,
      reaperPolicy,
    );
    if (verdict.action !== 'terminate') continue;
    console.log(
      `Relay session ${session.id} reaped (${verdict.reason}); terminating abandoned worker.`,
    );
    session.reapedReason = verdict.reason;
    try {
      await destroySession(session);
    } catch (error) {
      console.error(`Relay reaper could not destroy ${session.id}:`, error.message);
    }
  }
};

/** Server-side write backpressure: a destination FFmpeg process whose
 *  stdin buffer is full is not fed further chunks — they are dropped and
 *  counted instead of queueing unboundedly in memory. */
const SERVER_WRITE_HIGH_WATERMARK = 8 * 1024 * 1024;
/** Largest accepted WebSocket text (JSON control) message: control
 *  messages are small; anything larger is a protocol violation. Binary
 *  media chunks are bounded separately by the ws maxPayload (16 MB). */
const MAX_TEXT_MESSAGE_BYTES = 64 * 1024;

/** Liveness: ping every 30s, terminate sockets that miss two pongs. */
const heartbeat = createHeartbeat(wss, { intervalMs: 30_000, missedPongs: 2 });

wss.on('connection', (ws, req) => {
  heartbeat.track(ws);
  const ip = clientIp(req);
  const connectLimit = wsConnectLimiter.hit(`ip:${ip}`);
  if (!connectLimit.allowed) {
    audit('relay.ws_rate_limited', { ip, resetInMs: connectLimit.resetInMs });
    ws.close(4408, 'Too many connection attempts');
    return;
  }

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
  // /api/broadcast/sessions authenticates at attach time. The ticket may
  // arrive in the query string (older clients) or in the first `auth`
  // message (current clients — preferred, so the ticket never lands in
  // proxy access logs as part of the URL).
  const ticket = parsed.searchParams.get('ticket') || '';
  if (ticket) {
    const uid = sessionStore.verifyTicket(sessionId, ticket);
    if (!uid) {
      clearTimeout(authTimer);
      audit('relay.auth_failed', { ip, sessionId, reason: 'invalid_ticket_query' });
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
      if (data.length > MAX_TEXT_MESSAGE_BYTES) {
        ws.close(1009, 'Message too large');
        return;
      }
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg.type !== 'auth') {
        ws.close(4401, 'Authentication required');
        return;
      }
      // Message ticket: same single-use ticket, carried in the encrypted
      // frame instead of the URL query string.
      const messageTicket = String(msg.ticket || '');
      if (messageTicket) {
        const uid = sessionStore.verifyTicket(sessionId, messageTicket);
        if (!uid) {
          audit('relay.auth_failed', { ip, sessionId, reason: 'invalid_ticket_message' });
          ws.close(4401, 'Invalid or expired connection ticket');
          return;
        }
        attach(uid, null);
        return;
      }
      const token = String(msg.token || '');
      const auth = await verifyToken(token);
      const record = sessionStore.get(sessionId);
      if (!auth || !record || record.ownerUid !== auth.uid) {
        audit('relay.auth_failed', { ip, sessionId, reason: 'invalid_token' });
        ws.close(4401, 'Authentication failed');
        return;
      }
      session.recordingPolicy = await getRecordingPolicy(token);
      session.cloudRecordingAllowed = Boolean(session.recordingPolicy.allowed && isS3Enabled);
      attach(auth.uid, token);
      return;
    }

    if (!isBinary && data.length > MAX_TEXT_MESSAGE_BYTES) {
      ws.close(1009, 'Message too large');
      return;
    }

    if (isBinary) {
      if (!session.authenticated || session.ws !== ws) return;
      session.bytesReceived += data.length;
      session.meter.addIngest(data.length);
      session.lastIngestAt = Date.now();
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
      // Fan-out: one write per encode process, never one per destination
      // mapping — in shared-encode mode several destinations share one
      // process, and writing the chunk once per mapping would feed it
      // N times. Egress is still counted per destination: every RTMP
      // output carries the full stream.
      const feedTargets = sharedEncodeEnabled
        ? [...session.groups.values()].map((record) => ({
            proc: record.proc,
            destIds: [...record.destIds],
          }))
        : [...session.procs.entries()].map(([destId, proc]) => ({ proc, destIds: [destId] }));
      for (const { proc, destIds } of feedTargets) {
        if (!proc.stdin.writable) continue;
        if (proc.stdin.writableLength > SERVER_WRITE_HIGH_WATERMARK) {
          session.droppedChunks++;
          session.meter.addDroppedChunks(1);
          if (session.droppedChunks % 50 === 0) {
            send(session, { type: 'backpressure', droppedChunks: session.droppedChunks });
          }
          continue;
        }
        proc.stdin.write(data);
        for (const destId of destIds) session.meter.addEgress(destId, data.length);
      }
      if (session.recordingProc?.stdin?.writable) {
        if (session.recordingProc.stdin.writableLength <= SERVER_WRITE_HIGH_WATERMARK) {
          session.recordingProc.stdin.write(data);
          session.meter.addRecordingBytes(data.length);
        }
      }
      return;
    }

    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }

    if (msg.type === 'start' || msg.type === 'update_destinations') {
      const requested = Array.isArray(msg.destinations) ? msg.destinations : [];
      // Server-side plan enforcement: the client-side limit in
      // services/streamEnforcement.ts is UX only. Anything above the
      // plan cap is rejected here and never gets an FFmpeg process.
      const { allowed, rejected } = splitDestinationsByPlan(requested, session.plan);
      for (const { dest, reason } of rejected) {
        send(session, { type: 'destination_error', destId: dest?.id, message: reason });
      }
      const next = allowed;
      if (sharedEncodeEnabled) {
        // Group-level sync: unchanged groups keep their encodes running.
        void syncDestinationGroups(session, next);
      } else {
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
          if (!session.procs.has(dest.id)) void spawnDestination(session, dest);
        }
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
      if (sharedEncodeEnabled) {
        // One kill + one spawn per group, not per destination: the
        // per-destination loop would churn a shared encode N times.
        const groups = groupDestinationsForSharedEncode([...session.destinations.values()]);
        for (const group of groups) killGroupProc(session, group.key);
        for (const group of groups) void spawnGroup(session, group);
      } else {
        for (const dest of Array.from(session.destinations.values())) {
          killFeedProc(session, dest.id);
          void spawnDestination(session, dest);
        }
      }
      rotateArchive(session);
      send(session, { type: 'resumed' });
    } else if (msg.type === 'retry_destination') {
      const dest = session.destinations.get(msg.destId);
      if (dest) {
        if (sharedEncodeEnabled) {
          void respawnDestinationGroup(session, dest.id);
        } else {
          stopDestination(session, msg.destId);
          session.destinations.set(dest.id, dest);
          void spawnDestination(session, dest);
        }
      }
    } else if (msg.type === 'create_clip') {
      // Instant replay: cut a clip from the replay buffer without
      // interrupting the broadcast or the cloud archive. One clip at a
      // time per session — each one spawns an FFmpeg transcode + upload,
      // so concurrent requests are refused instead of queued.
      if (session.clipInFlight) {
        send(session, { type: 'replay_clip_error', message: 'A replay clip is already being created.' });
        return;
      }
      session.clipInFlight = true;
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
      } finally {
        session.clipInFlight = false;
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
      session.standbyTimer = setTimeout(() => void startStandby(session), standbyDelayMs);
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

// Abandoned-worker sweep (item 16). Unref'd so it never holds the
// process open on its own.
const reaperTimer = setInterval(() => void sweepAbandonedSessions(), reaperSweepMs);
if (typeof reaperTimer.unref === 'function') reaperTimer.unref();

server.listen(port, '0.0.0.0', () => {
  console.log(
    `ChatScream resilient relay listening on 0.0.0.0:${port}; grace=${graceMs}ms; standbyDelay=${standbyDelayMs}ms; cloudDvr=${isS3Enabled}; replayBuffer=${replayBufferSeconds}s; sharedEncode=${sharedEncodeEnabled}; hwEncoder=${hwEncoderPreference}; reaperSweep=${reaperSweepMs}ms`,
  );
});
