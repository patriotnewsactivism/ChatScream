// @vitest-environment node
/**
 * Black-box integration test for item 16 (cloud cost optimization).
 *
 * Boots the real relay as a child process (real FFmpeg, real sockets)
 * against a stub auth server and a minimal RTMP server, and proves:
 * - two format-compatible destinations share ONE encode process
 *   (one "Spawning shared FFmpeg encode", two RTMP connections, media
 *   arriving at both) while a destination with an incompatible format
 *   is failed loudly and never joins the group;
 * - the finished session is metered accurately (ingest bytes, egress
 *   = ingest x destination count, encode seconds, estimated cost) in
 *   the JSONL usage ledger and in the report to the account API;
 * - abandoned sessions are reaped: one nobody attaches to, and one
 *   whose director stops sending media.
 *
 * Harness (RTMP stub, auth stub, media fixture, relay boot) mirrors
 * server/__tests__/relay-integration.test.ts; it is copied, not
 * imported, because that file exports none of it.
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

/* ── Minimal RTMP server (copied from relay-integration.test.ts) ───────
 * Completes the C0/C1 handshake, then answers the invoke sequence FFmpeg
 * needs before it opens the output: connect -> createStream -> publish.
 * Media bytes after publish are counted per connection (not parsed). */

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

const rtmpChunk = (csid: number, type: number, streamId: number, payload: Buffer) => {
  const header = Buffer.alloc(12);
  header[0] = csid & 0x3f;
  header.writeUIntBE(0, 1, 3);
  header.writeUIntBE(payload.length, 4, 3);
  header[7] = type;
  header.writeUInt32LE(streamId, 8);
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
/** Bytes received per RTMP connection (handshake + commands + media). */
let rtmpConnectionBytes: number[] = [];
let relayProc: ChildProcess;
let relayLog = '';
let tmpDir = '';
let mediaFixture = Buffer.alloc(0);
/** Relay-usage reports POSTed to the stub auth server. */
let relayUsageReports: any[] = [];

const buildMediaFixture = () => {
  // H.264/AAC in Matroska, built with ultrafast: libvpx takes ~30-50 s
  // for the same clip on this small VM. The relay decodes any
  // container from the ingest pipe, so the codec here is irrelevant —
  // what matters is real media the relay's FFmpeg can probe.
  const out = path.join(tmpDir, 'fixture.mkv');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '200k',
    '-c:a', 'aac', '-b:a', '32k',
    '-f', 'matroska', '-y', out,
  ]);
  mediaFixture = fs.readFileSync(out);
};

const sendMedia = async (ws: WebSocket) => {
  for (let off = 0; off < mediaFixture.length; off += 8192) {
    ws.send(mediaFixture.subarray(off, off + 8192));
    await new Promise((r) => setTimeout(r, 10));
  }
};

const startFakeRtmp = () =>
  new Promise<void>((resolve) => {
    rtmpServer = net.createServer((socket) => {
      const connIndex = rtmpConnections++;
      rtmpConnectionBytes[connIndex] = 0;
      let buf = Buffer.alloc(0);
      let handshook = false;
      let c2Remaining = 0;
      const channels = new Map<number, { length: number; type: number; streamId: number; data: Buffer }>();
      socket.on('data', (chunk: Buffer) => {
        rtmpConnectionBytes[connIndex] += chunk.length;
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
          const payload = acc.data;
          acc.data = Buffer.alloc(0);
          if (acc.type !== 20) continue;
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
      if (req.url?.startsWith('/api/auth/plan')) {
        if (!authed) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: 'unauthorized' }));
          return;
        }
        // Item 21: Free allows one destination; this item-16 test
        // exercises two-destination shared encode, so the fixture user
        // is on Professional (5 destinations).
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ plan: 'professional', status: 'active', email: 'creator@example.com' }));
        return;
      }
      if (req.url?.startsWith('/api/recordings')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ storage: { cloudRecordingAllowed: false } }));
        return;
      }
      if (req.url === '/api/cloud-v2/relay-usage' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          try {
            relayUsageReports.push(JSON.parse(body));
          } catch {}
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ recorded: true }));
        });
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
      RELAY_USAGE_LEDGER_PATH: path.join(tmpDir, 'usage.jsonl'),
      // Item 16 under test: shared encode on, software encoder for
      // determinism, and short reaper windows so the reaper tests run
      // in seconds instead of minutes.
      RELAY_SHARED_ENCODE: 'true',
      RELAY_HW_ENCODER: 'software',
      RELAY_UNATTACHED_SESSION_TTL_MS: '2000',
      RELAY_INGEST_IDLE_MS: '4000',
      RELAY_REAPER_SWEEP_MS: '500',
      // Item 18 SSRF guard blocks localhost RTMP destinations by design;
      // this test's destinations point at the local stub RTMP server, so
      // opt into the local-test-only escape hatch (same as
      // relay-integration.test.ts). Never set in production.
      RELAY_ALLOW_PRIVATE_RTMP: '1',
      CORS_ORIGINS: 'http://localhost',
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

const getSessionStatus = async (sessionId: string, token = GOOD_TOKEN) => {
  const res = await fetch(`http://127.0.0.1:${relayPort}/api/broadcast/sessions/${sessionId}`, {
    headers: { authorization: `Bearer ${token}` },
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

const readLedger = (): any[] => {
  const ledgerPath = path.join(tmpDir, 'usage.jsonl');
  if (!fs.existsSync(ledgerPath)) return [];
  return fs
    .readFileSync(ledgerPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
};

const countSharedSpawns = () => (relayLog.match(/Spawning shared FFmpeg encode/g) || []).length;

beforeAll(async () => {
  await startStubAuth();
  await startFakeRtmp();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatscream-relay-cost-test-'));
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

describe('relay cost optimization (item 16)', () => {
  it('shares one encode across compatible destinations and meters the session', async () => {
    const { body } = await createSession(GOOD_TOKEN);
    const sessionId = body.sessionId as string;
    const beforeConnections = rtmpConnections;
    const beforeSpawns = countSharedSpawns();

    const live = connectWs(`session=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(body.ticket)}`);
    await live.waitForMessage((m) => m.type === 'authenticated');
    live.ws.send(
      JSON.stringify({
        type: 'start',
        destinations: [
          { id: 'yt', platform: 'youtube', serverUrl: `rtmp://127.0.0.1:${rtmpPort}/live/`, streamKey: 'key-yt', name: 'YouTube' },
          { id: 'tw', platform: 'twitch', serverUrl: `rtmp://127.0.0.1:${rtmpPort}/live/`, streamKey: 'key-tw', name: 'Twitch' },
        ],
      }),
    );
    await sendMedia(live.ws);
    await live.waitForMessage((m) => m.type === 'destination_connected' && m.destId === 'yt');
    await live.waitForMessage((m) => m.type === 'destination_connected' && m.destId === 'tw');
    await waitFor(() => rtmpConnections >= beforeConnections + 2, 10000, 'two RTMP connections');
    // Both destinations genuinely receive media, not just a handshake.
    await waitFor(
      () =>
        rtmpConnectionBytes.slice(beforeConnections).length >= 2 &&
        rtmpConnectionBytes.slice(beforeConnections).every((bytes) => bytes > 50000),
      10000,
      'media bytes at both RTMP destinations',
    );

    // One encode process for two destinations — not one each.
    expect(countSharedSpawns() - beforeSpawns).toBe(1);
    expect(relayLog).not.toContain('Spawning FFmpeg for relay session');

    // Live usage is visible on the session status endpoint.
    const status = await getSessionStatus(sessionId);
    expect(status.status).toBe(200);
    expect(status.body.sharedEncode).toBe(true);
    expect(status.body.encoder).toBe('libx264');
    expect(status.body.usage.ingestBytes).toBeGreaterThan(0);
    expect(status.body.usage.destinationCount).toBe(2);

    live.ws.send(JSON.stringify({ type: 'stop' }));
    await live.waitForClose();
    await waitFor(() => getSessionStatus(sessionId).then((r) => r.status === 404), 10000, 'session destroyed');

    // The finished record lands in the JSONL ledger, accurately metered:
    // egress is ingest x destination count (every RTMP output carries
    // the full stream), encode seconds are charged per destination.
    let record: any = null;
    await waitFor(() => {
      record = readLedger().find((entry) => entry.sessionId === sessionId);
      return Boolean(record);
    }, 10000, 'usage ledger line');
    expect(record.ingestBytes).toBe(mediaFixture.length);
    expect(record.egressBytes).toBe(2 * mediaFixture.length);
    expect(record.egressBytesByDestination).toEqual({ yt: mediaFixture.length, tw: mediaFixture.length });
    expect(record.encodeSeconds).toBeGreaterThan(0);
    expect(record.encodeSecondsByDestination.yt).toBeCloseTo(record.encodeSecondsByDestination.tw, 1);
    expect(record.destinationCount).toBe(2);
    expect(record.sharedEncode).toBe(true);
    expect(record.encoder).toBe('libx264');
    expect(record.estimatedCost.estimated).toBe(true);
    expect(record.estimatedCost.totalUsd).toBeGreaterThan(0);

    // …and the relay reported the same record to the account API.
    await waitFor(
      () => relayUsageReports.some((report) => report.sessionId === sessionId),
      10000,
      'relay-usage report to the account API',
    );
    const reported = relayUsageReports.find((report) => report.sessionId === sessionId);
    expect(reported.egressBytes).toBe(record.egressBytes);
    expect(reported.ingestBytes).toBe(record.ingestBytes);
  }, 60000);

  it('keeps an incompatible-format destination out of the shared encode', async () => {
    const { body } = await createSession(GOOD_TOKEN);
    const sessionId = body.sessionId as string;
    const beforeSpawns = countSharedSpawns();

    const live = connectWs(`session=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(body.ticket)}`);
    await live.waitForMessage((m) => m.type === 'authenticated');
    live.ws.send(
      JSON.stringify({
        type: 'start',
        destinations: [
          { id: 'yt', platform: 'youtube', serverUrl: `rtmp://127.0.0.1:${rtmpPort}/live/`, streamKey: 'key-yt2', name: 'YouTube' },
          {
            id: 'av1',
            platform: 'custom',
            serverUrl: `rtmp://127.0.0.1:${rtmpPort}/live/`,
            streamKey: 'key-av1',
            name: 'AV1 ingest',
            format: { videoCodec: 'av1' },
          },
        ],
      }),
    );
    await sendMedia(live.ws);
    await live.waitForMessage((m) => m.type === 'destination_connected' && m.destId === 'yt');
    const av1Error = await live.waitForMessage((m) => m.type === 'destination_error' && m.destId === 'av1');
    expect(av1Error.message).toMatch(/Unsupported shared-encode video codec/);

    // Only the compatible group spawned an encode; the AV1 destination
    // failed loudly instead of silently receiving the wrong codec, and
    // the good destination kept running.
    expect(countSharedSpawns() - beforeSpawns).toBe(1);
    const status = await getSessionStatus(sessionId);
    expect(status.status).toBe(200);
    expect(status.body.live).toBe(true);

    live.ws.send(JSON.stringify({ type: 'stop' }));
    await live.waitForClose();
    let record: any = null;
    await waitFor(() => {
      record = readLedger().find((entry) => entry.sessionId === sessionId);
      return Boolean(record);
    }, 10000, 'usage ledger line');
    expect(record.destinationCount).toBe(1);
    expect(record.egressBytes).toBe(mediaFixture.length);
  }, 60000);

  it('reaps a session nobody ever attaches to', async () => {
    const { body } = await createSession(GOOD_TOKEN);
    const sessionId = body.sessionId as string;
    expect((await getSessionStatus(sessionId)).status).toBe(200);
    await waitFor(() => getSessionStatus(sessionId).then((r) => r.status === 404), 15000, 'unattached session reaped');
    expect(relayLog).toContain('reaped (never_attached)');
    // A session that consumed nothing leaves no ledger line.
    expect(readLedger().some((entry) => entry.sessionId === sessionId)).toBe(false);
  }, 30000);

  it('reaps an attached session that stops sending media, and ledgers it', async () => {
    const { body } = await createSession(GOOD_TOKEN);
    const sessionId = body.sessionId as string;

    const live = connectWs(`session=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(body.ticket)}`);
    await live.waitForMessage((m) => m.type === 'authenticated');
    live.ws.send(
      JSON.stringify({
        type: 'start',
        destinations: [
          { id: 'yt', platform: 'youtube', serverUrl: `rtmp://127.0.0.1:${rtmpPort}/live/`, streamKey: 'key-idle', name: 'YouTube' },
        ],
      }),
    );
    await sendMedia(live.ws);
    await live.waitForMessage((m) => m.type === 'destination_connected' && m.destId === 'yt');

    // The director walks away: no more media, socket still open. The
    // reaper — not the reconnect grace path, which never fires while
    // the socket is up — must terminate the abandoned worker.
    await waitFor(() => getSessionStatus(sessionId).then((r) => r.status === 404), 15000, 'idle session reaped');
    expect(relayLog).toContain('reaped (ingest_idle)');
    let record: any = null;
    await waitFor(() => {
      record = readLedger().find((entry) => entry.sessionId === sessionId);
      return Boolean(record);
    }, 10000, 'usage ledger line for reaped session');
    expect(record.ingestBytes).toBe(mediaFixture.length);
    expect(record.reapedReason).toBe('ingest_idle');
    try {
      live.ws.close();
    } catch {}
  }, 30000);
});
