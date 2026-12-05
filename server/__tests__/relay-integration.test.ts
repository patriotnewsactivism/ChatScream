// @vitest-environment node
/**
 * Black-box integration test for server/relay.js (item 4).
 *
 * Boots the real relay as a child process (real FFmpeg, real sockets)
 * against a stub auth server and a minimal RTMP server that completes the
 * handshake + connect/createStream/publish exchange, so FFmpeg genuinely
 * publishes and the relay's destination_connected reporting is exercised
 * for real. Proves, end to end: server-owned sessions, auth-before-attach,
 * unknown session rejection, destination connect reporting, the standby
 * slate on drop, and rejoin + resume of a live session.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import WebSocket from 'ws';

const GOOD_TOKEN = 'good-token';
const BAD_TOKEN = 'bad-token';
const REPO_ROOT = process.cwd();

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

const waitFor = async (fn: () => boolean | Promise<boolean>, timeoutMs = 15000, label = 'condition') => {
  const start = Date.now();
  for (;;) {
    if (await fn()) return;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

/* ── Minimal RTMP server ───────────────────────────────────────────────
 * Completes the C0/C1 handshake, then answers the invoke sequence FFmpeg
 * needs before it opens the output: connect -> createStream -> publish.
 * Media bytes after publish are discarded. Only AMF0 strings/numbers are
 * parsed (enough to read the command name + transaction id). */

const amfString = (s: string) => {
  const b = Buffer.from(s, 'utf8');
  const out = Buffer.alloc(3 + b.length);
  out[0] = 0x02;
  out.writeUInt16BE(b.length, 1);
  b.copy(out, 3);
  return out;
};
const amfNumber = (n: number) => {
  const out = Buffer.alloc(9);
  out[0] = 0x00;
  out.writeDoubleBE(n, 1);
  return out;
};
const amfObject = (props: Array<[string, Buffer]>) => {
  const parts: Buffer[] = [Buffer.from([0x03])];
  for (const [k, v] of props) {
    const kb = Buffer.from(k, 'utf8');
    const len = Buffer.alloc(2);
    len.writeUInt16BE(kb.length);
    parts.push(len, kb, v);
  }
  parts.push(Buffer.from([0x00, 0x00, 0x09]));
  return Buffer.concat(parts);
};

/** One RTMP chunk: fmt 0, given channel, type, stream id, payload. */
const rtmpChunk = (csid: number, type: number, streamId: number, payload: Buffer) => {
  const header = Buffer.alloc(12);
  header[0] = csid & 0x3f; // fmt 0
  header.writeUIntBE(0, 1, 3); // timestamp
  header.writeUIntBE(payload.length, 4, 3);
  header[7] = type;
  header.writeUInt32LE(streamId, 8);
  // Chunking at 128 bytes (default chunk size) for the _result payloads.
  const chunks: Buffer[] = [];
  let off = 0;
  let first = true;
  while (off < payload.length || first) {
    const take = Math.min(128, payload.length - off);
    if (first) {
      chunks.push(header, payload.subarray(off, off + take));
      first = false;
    } else {
      chunks.push(Buffer.from([0xc0 | (csid & 0x3f)]), payload.subarray(off, off + take));
    }
    off += take;
  }
  return Buffer.concat(chunks);
};

const rtmpWindowAck = () => rtmpChunk(2, 5, 0, Buffer.from([0x00, 0x4c, 0x4b, 0x40]));
const rtmpPeerBandwidth = () => rtmpChunk(2, 6, 0, Buffer.from([0x00, 0x4c, 0x4b, 0x40, 0x02]));
const rtmpStreamBegin = () => rtmpChunk(2, 4, 0, Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00]));

const rtmpConnectResult = (transId: number) =>
  rtmpChunk(
    3,
    20,
    0,
    Buffer.concat([
      amfString('_result'),
      amfNumber(transId),
      amfObject([
        ['fmsVer', amfString('FMS/3,5,7,7009')],
        ['capabilities', amfNumber(31)],
        ['mode', amfNumber(1)],
      ]),
      amfObject([
        ['level', amfString('status')],
        ['code', amfString('NetConnection.Connect.Success')],
        ['description', amfString('Connection succeeded.')],
        ['objectEncoding', amfNumber(0)],
      ]),
    ]),
  );

const rtmpCreateStreamResult = (transId: number) =>
  rtmpChunk(3, 20, 0, Buffer.concat([amfString('_result'), amfNumber(transId), Buffer.from([0x05]), amfNumber(1)]));

/** Publish is answered with an onStatus command (not _result) whose info
 *  code is NetStream.Publish.Start — that is what FFmpeg waits for. */
const rtmpPublishResult = (_transId: number) =>
  rtmpChunk(
    3,
    20,
    0,
    Buffer.concat([
      amfString('onStatus'),
      amfNumber(0),
      Buffer.from([0x05]),
      amfObject([
        ['level', amfString('status')],
        ['code', amfString('NetStream.Publish.Start')],
        ['description', amfString('Publishing.')],
      ]),
    ]),
  );

/** Read one AMF0 string + one AMF0 number from the head of a buffer. */
const parseInvoke = (buf: Buffer): { command: string; transId: number } | null => {
  try {
    let off = 0;
    if (buf[off++] !== 0x02) return null;
    const slen = buf.readUInt16BE(off);
    off += 2;
    const command = buf.subarray(off, off + slen).toString('utf8');
    off += slen;
    if (buf[off++] !== 0x00) return null;
    const transId = buf.readDoubleBE(off);
    return { command, transId };
  } catch {
    return null;
  }
};

let authPort = 0;
let relayPort = 0;
let rtmpPort = 0;
let authServer: http.Server;
let rtmpServer: net.Server;
let rtmpConnections = 0;
let relayProc: ChildProcess;
let relayLog = '';
let tmpDir = '';
let mediaFixture = Buffer.alloc(0);

/** A tiny valid WebM (2s test pattern + tone). The relay's FFmpeg only
 *  opens the RTMP output once it can probe real media from stdin, so the
 *  test feeds this as the "live" feed. */
const buildMediaFixture = () => {
  const out = path.join(tmpDir, 'fixture.webm');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libvpx', '-b:v', '200k',
    '-c:a', 'libopus', '-b:a', '32k',
    '-f', 'webm', '-y', out,
  ]);
  mediaFixture = fs.readFileSync(out);
};

/** Feed the fixture to the relay in chunks, like a MediaRecorder would. */
const sendMedia = async (ws: WebSocket) => {
  for (let off = 0; off < mediaFixture.length; off += 8192) {
    ws.send(mediaFixture.subarray(off, off + 8192));
    await new Promise((r) => setTimeout(r, 10));
  }
};

const startFakeRtmp = () =>
  new Promise<void>((resolve) => {
    rtmpServer = net.createServer((socket) => {
      rtmpConnections++;
      let buf = Buffer.alloc(0);
      let handshook = false;
      // After S0/S1/S2 the client sends C2 (1536 bytes echoing S1) — part
      // of the handshake, not a chunk. It must be consumed before the
      // chunk parser starts, or the parser stalls on it forever.
      let c2Remaining = 0;
      // Per-channel reassembly (RTMP chunks are 128 bytes by default, so
      // one invoke usually arrives as several chunks).
      const channels = new Map<number, { length: number; type: number; streamId: number; data: Buffer }>();
      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
          if (!handshook) {
            if (buf.length < 1537) return;
            const c1 = buf.subarray(1, 1537);
            socket.write(Buffer.concat([Buffer.from([0x03]), Buffer.alloc(1536, 0), Buffer.from(c1)]));
            buf = buf.subarray(1537);
            handshook = true;
            c2Remaining = 1536;
            continue;
          }
          if (c2Remaining > 0) {
            const take = Math.min(c2Remaining, buf.length);
            buf = buf.subarray(take);
            c2Remaining -= take;
            if (buf.length === 0) return;
            continue;
          }
          if (buf.length < 1) return;
          const fmt = buf[0] >> 6;
          let csid = buf[0] & 0x3f;
          let hdrLen = 1;
          if (csid === 0) {
            if (buf.length < 2) return;
            csid = 64 + buf[1];
            hdrLen = 2;
          } else if (csid === 1) {
            if (buf.length < 3) return;
            csid = 64 + buf[1] + buf[2] * 256;
            hdrLen = 3;
          }
          const prev = channels.get(csid);
          let msgHeaderLen = 0;
          let length = 0;
          let type = 0;
          let streamId = 0;
          if (fmt === 0) {
            if (buf.length < hdrLen + 11) return;
            length = buf.readUIntBE(hdrLen + 3, 3);
            type = buf[hdrLen + 6];
            streamId = buf.readUInt32LE(hdrLen + 7);
            msgHeaderLen = buf.readUIntBE(hdrLen, 3) === 0xffffff ? 15 : 11;
            if (buf.length < hdrLen + msgHeaderLen) return;
          } else if (fmt === 1) {
            if (!prev || buf.length < hdrLen + 7) return;
            length = buf.readUIntBE(hdrLen + 3, 3);
            type = buf[hdrLen + 6];
            streamId = prev.streamId;
            msgHeaderLen = 7;
          } else if (fmt === 2) {
            if (!prev || buf.length < hdrLen + 3) return;
            length = prev.length;
            type = prev.type;
            streamId = prev.streamId;
            msgHeaderLen = 3;
          } else {
            if (!prev) return;
            length = prev.length;
            type = prev.type;
            streamId = prev.streamId;
            msgHeaderLen = 0;
          }
          const totalHeader = hdrLen + msgHeaderLen;
          const acc =
            fmt === 0 || fmt === 1
              ? { length, type, streamId, data: Buffer.alloc(0) }
              : prev!;
          const take = Math.min(128, acc.length - acc.data.length, buf.length - totalHeader);
          if (take <= 0) return;
          acc.data = Buffer.concat([acc.data, buf.subarray(totalHeader, totalHeader + take)]);
          buf = buf.subarray(totalHeader + take);
          channels.set(csid, acc);
          if (acc.data.length < acc.length) continue;
          // Message complete. Keep the channel entry: ffmpeg reuses the
          // chunk stream for the next invoke (fmt 1/2/3 headers), so its
          // stream id / type must survive — only the payload resets.
          const payload = acc.data;
          acc.data = Buffer.alloc(0);
          if (acc.type !== 20) continue; // only invokes matter here
          const invoked = parseInvoke(payload);
          if (!invoked) continue;
          if (invoked.command === 'connect') {
            socket.write(Buffer.concat([rtmpWindowAck(), rtmpPeerBandwidth(), rtmpStreamBegin(), rtmpConnectResult(invoked.transId)]));
          } else if (invoked.command === 'createStream') {
            socket.write(rtmpCreateStreamResult(invoked.transId));
          } else if (invoked.command === 'publish') {
            socket.write(rtmpPublishResult(invoked.transId));
          }
        }
      });
      socket.on('error', () => {});
    });
    rtmpServer.listen(0, '127.0.0.1', () => {
      rtmpPort = (rtmpServer.address() as net.AddressInfo).port;
      resolve();
    });
  });

const startStubAuth = () =>
  new Promise<void>((resolve) => {
    authServer = http.createServer((req, res) => {
      const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
      const authed = token === GOOD_TOKEN;
      if (req.url?.startsWith('/api/auth/session') || req.url?.startsWith('/api/auth/me')) {
        if (!authed) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: 'unauthorized' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ user: { uid: 'user-1' } }));
        return;
      }
      if (req.url?.startsWith('/api/recordings')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ storage: { cloudRecordingAllowed: false } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    authServer.listen(0, '127.0.0.1', () => {
      authPort = (authServer.address() as net.AddressInfo).port;
      resolve();
    });
  });

const startRelay = async () => {
  relayPort = await freePort();
  relayProc = spawn('node', ['server/relay.js'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(relayPort),
      RELAY_AUTH_BASE_URL: `http://127.0.0.1:${authPort}`,
      RELAY_RECONNECT_GRACE_MS: '8000',
      RELAY_STANDBY_DELAY_MS: '300',
      RELAY_RECORDING_TMP_DIR: tmpDir,
      CORS_ORIGINS: 'http://localhost',
      // The fake RTMP server listens on 127.0.0.1: the relay's SSRF guard
      // blocks loopback destinations unless this dev/test flag is set.
      RELAY_ALLOW_PRIVATE_RTMP: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  relayProc.stdout?.on('data', (d: Buffer) => {
    relayLog += d.toString();
  });
  relayProc.stderr?.on('data', (d: Buffer) => {
    relayLog += d.toString();
  });
  await waitFor(async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${relayPort}/health`);
      return res.ok;
    } catch {
      return false;
    }
  }, 15000, 'relay /health');
};

const createSession = async (token: string, sessionId?: string) => {
  const res = await fetch(`http://127.0.0.1:${relayPort}/api/broadcast/sessions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(sessionId ? { sessionId } : {}),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
};

interface CollectedWs {
  ws: WebSocket;
  messages: any[];
  closeCode: number | null;
  waitForMessage: (pred: (m: any) => boolean, timeoutMs?: number) => Promise<any>;
  waitForClose: (timeoutMs?: number) => Promise<number>;
}

const connectWs = (query: string): CollectedWs => {
  const ws = new WebSocket(`ws://127.0.0.1:${relayPort}/ws/ingest?${query}`);
  const messages: any[] = [];
  let closeCode: number | null = null;
  const waiters: Array<{ pred: (m: any) => boolean; resolve: (m: any) => void }> = [];
  const closeWaiters: Array<(code: number) => void> = [];
  ws.on('message', (raw) => {
    let msg: any;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    messages.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(msg)) {
        waiters.splice(i, 1)[0].resolve(msg);
      }
    }
  });
  ws.on('close', (code) => {
    closeCode = code;
    closeWaiters.splice(0).forEach((r) => r(code));
  });
  return {
    ws,
    messages,
    get closeCode() {
      return closeCode;
    },
    waitForMessage: (pred, timeoutMs = 15000) =>
      new Promise((resolve, reject) => {
        const found = messages.find(pred);
        if (found) return resolve(found);
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `Timed out waiting for WS message; received so far: ${JSON.stringify(messages)}; relay log tail: ${relayLog.slice(-2000)}`,
              ),
            ),
          timeoutMs,
        );
        waiters.push({
          pred,
          resolve: (m) => {
            clearTimeout(timer);
            resolve(m);
          },
        });
      }),
    waitForClose: (timeoutMs = 15000) =>
      new Promise((resolve, reject) => {
        if (closeCode !== null) return resolve(closeCode);
        const timer = setTimeout(() => reject(new Error('Timed out waiting for WS close')), timeoutMs);
        closeWaiters.push((code) => {
          clearTimeout(timer);
          resolve(code);
        });
      }),
  };
};

beforeAll(async () => {
  await startStubAuth();
  await startFakeRtmp();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatscream-relay-test-'));
  buildMediaFixture();
  await startRelay();
}, 60000);

afterAll(async () => {
  try {
    relayProc?.kill('SIGTERM');
  } catch {}
  await new Promise<void>((resolve) => {
    authServer?.close(() => resolve());
    rtmpServer?.close(() => resolve());
    setTimeout(resolve, 1000);
  });
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
});

describe('relay ingest (server/relay.js)', () => {
  it('rejects unknown sessions before any attach, and requires auth before attach', async () => {
    // Unknown session id: closed 4401, never attached.
    const unknown = connectWs('session=relay_nope');
    expect(await unknown.waitForClose()).toBe(4401);

    // Known session, no ticket: binary before auth is dropped, wrong token closes.
    const { body } = await createSession(GOOD_TOKEN);
    expect(body.sessionId).toMatch(/^relay_/);
    expect(body.ticket).toBeTruthy();

    const pending = connectWs(`session=${encodeURIComponent(body.sessionId)}`);
    await new Promise((r) => setTimeout(r, 200));
    expect(pending.closeCode).toBeNull();
    pending.ws.send(Buffer.from([1, 2, 3])); // binary pre-auth: dropped
    pending.ws.send(JSON.stringify({ type: 'auth', token: BAD_TOKEN }));
    expect(await pending.waitForClose()).toBe(4401);

    // Same session, correct token via auth message: attached.
    const authed = connectWs(`session=${encodeURIComponent(body.sessionId)}`);
    await new Promise((r) => setTimeout(r, 100));
    authed.ws.send(JSON.stringify({ type: 'auth', token: GOOD_TOKEN }));
    const msg = await authed.waitForMessage((m) => m.type === 'authenticated');
    expect(msg.resumed).toBe(false);
    expect(msg.standbyActive).toBe(false);
    authed.ws.send(JSON.stringify({ type: 'stop' }));
    await authed.waitForClose();
  }, 30000);

  it('authenticates by ticket, reports a live destination, serves standby on drop, and rejoins', async () => {
    const { body } = await createSession(GOOD_TOKEN);
    const sessionId = body.sessionId as string;
    const before = rtmpConnections;

    const live = connectWs(`session=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(body.ticket)}`);
    const authMsg = await live.waitForMessage((m) => m.type === 'authenticated');
    expect(authMsg.resumed).toBe(false);

    live.ws.send(
      JSON.stringify({
        type: 'start',
        destinations: [
          {
            id: 'd1',
            platform: 'youtube',
            serverUrl: `rtmp://127.0.0.1:${rtmpPort}/live/`,
            streamKey: 'key1',
            name: 'YouTube',
          },
        ],
      }),
    );
    // FFmpeg only opens the RTMP output once real media arrives on stdin.
    await sendMedia(live.ws);
    await live.waitForMessage((m) => m.type === 'destination_connected' && m.destId === 'd1');
    await waitFor(() => rtmpConnections >= before + 1, 10000, 'feed RTMP connection');

    // Drop the director socket: the relay cuts the feed over to a
    // server-generated standby slate instead of ending the stream.
    live.ws.close();
    await waitFor(() => relayLog.includes('Standby feed'), 5000, 'standby feed log');
    await waitFor(() => rtmpConnections >= before + 2, 5000, 'standby RTMP connection');

    // Rejoin with a fresh ticket for the same session.
    const rejoined = await createSession(GOOD_TOKEN, sessionId);
    expect(rejoined.status).toBe(200);
    const resumed = connectWs(
      `session=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(rejoined.body.ticket)}`,
    );
    const resumedAuth = await resumed.waitForMessage((m) => m.type === 'authenticated');
    expect(resumedAuth.resumed).toBe(true);
    expect(resumedAuth.standbyActive).toBe(true);

    resumed.ws.send(JSON.stringify({ type: 'resume' }));
    await resumed.waitForMessage((m) => m.type === 'resumed');
    // The resumed feed restarts from a fresh init segment + keyframe.
    await sendMedia(resumed.ws);
    await resumed.waitForMessage((m) => m.type === 'destination_connected' && m.destId === 'd1');
    await waitFor(() => rtmpConnections >= before + 3, 10000, 'resumed feed RTMP connection');

    // Session status endpoint reports the live session to its owner.
    const statusRes = await fetch(`http://127.0.0.1:${relayPort}/api/broadcast/sessions/${sessionId}`, {
      headers: { authorization: `Bearer ${GOOD_TOKEN}` },
    });
    expect(statusRes.status).toBe(200);
    const status = await statusRes.json();
    expect(status.live).toBe(true);
    expect(status.destinations).toEqual([{ id: 'd1', platform: 'youtube', state: 'live' }]);

    resumed.ws.send(JSON.stringify({ type: 'stop' }));
    await resumed.waitForClose();
    const goneRes = await fetch(`http://127.0.0.1:${relayPort}/api/broadcast/sessions/${sessionId}`, {
      headers: { authorization: `Bearer ${GOOD_TOKEN}` },
    });
    expect(goneRes.status).toBe(404);
  }, 60000);

  it('answers create_clip from the replay buffer without interrupting the broadcast', async () => {
    const { body } = await createSession(GOOD_TOKEN);
    const sessionId = body.sessionId as string;

    const live = connectWs(`session=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(body.ticket)}`);
    await live.waitForMessage((m) => m.type === 'authenticated');
    live.ws.send(JSON.stringify({ type: 'start', destinations: [] }));
    // Feed real media slowly so the replay buffer covers a full second.
    for (let off = 0; off < mediaFixture.length; off += 8192) {
      live.ws.send(mediaFixture.subarray(off, off + 8192));
      await new Promise((r) => setTimeout(r, 150));
    }
    live.ws.send(JSON.stringify({ type: 'create_clip', startSecondsAgo: 0, durationSeconds: 1 }));
    // No persistent storage is configured in this test env, so the clip
    // can transcode but never upload: the relay must answer with an
    // error (storage, or window coverage if timing slipped) — not die,
    // and the broadcast session must survive the attempt.
    const err = await live.waitForMessage((m) => m.type === 'replay_clip_error');
    expect(err.message).toMatch(/storage is not configured|replay buffer window/i);
    const statusRes = await fetch(`http://127.0.0.1:${relayPort}/api/broadcast/sessions/${sessionId}`, {
      headers: { authorization: `Bearer ${GOOD_TOKEN}` },
    });
    expect(statusRes.status).toBe(200);
    expect((await statusRes.json()).live).toBe(false);
    live.ws.send(JSON.stringify({ type: 'stop' }));
    await live.waitForClose();
  }, 30000);

  it('reports an empty replay buffer instead of hanging', async () => {
    const { body } = await createSession(GOOD_TOKEN);
    const sessionId = body.sessionId as string;
    const live = connectWs(`session=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(body.ticket)}`);
    await live.waitForMessage((m) => m.type === 'authenticated');
    live.ws.send(JSON.stringify({ type: 'create_clip', startSecondsAgo: 0, durationSeconds: 30 }));
    const err = await live.waitForMessage((m) => m.type === 'replay_clip_error');
    expect(err.message).toMatch(/Replay buffer is empty/);
    live.ws.send(JSON.stringify({ type: 'stop' }));
    await live.waitForClose();
  }, 30000);

  it('does not leak session status to non-owners', async () => {
    const { body } = await createSession(GOOD_TOKEN);
    const res = await fetch(
      `http://127.0.0.1:${relayPort}/api/broadcast/sessions/${body.sessionId}`,
      { headers: { authorization: `Bearer ${BAD_TOKEN}` } },
    );
    expect(res.status).toBe(404);
    // Clean up the session so it does not linger past the grace period.
    const ws = connectWs(`session=${encodeURIComponent(body.sessionId)}&ticket=${encodeURIComponent(body.ticket)}`);
    await ws.waitForMessage((m) => m.type === 'authenticated');
    ws.ws.send(JSON.stringify({ type: 'stop' }));
    await ws.waitForClose();
  }, 30000);
});
