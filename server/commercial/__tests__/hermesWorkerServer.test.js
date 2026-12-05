import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createHermesWorker } from '../hermesWorkerJobs.js';
import { createHermesWorkerServer } from '../hermesWorkerServer.js';

class FakeProc extends EventEmitter {
  constructor(cmd, args) {
    super();
    this.cmd = cmd;
    this.args = args;
    this.stdin = { writable: true, write: vi.fn(() => true), end: vi.fn() };
    this.stderr = new EventEmitter();
    this.kill = vi.fn();
  }
}

const TOKEN = 'worker-test-token';

describe('hermesWorkerServer', () => {
  let workDir;
  let server;
  let baseUrl;
  let procs;

  beforeEach(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'hermes-worker-server-test-'));
    procs = [];
    const spawn = vi.fn((cmd, args) => {
      const proc = new FakeProc(cmd, args);
      procs.push(proc);
      return proc;
    });
    const worker = createHermesWorker({
      spawn,
      workDir,
      mediaDir: workDir,
      allowFileOutputs: true,
      ingestGraceMs: 10,
    });
    server = createHermesWorkerServer({ worker, apiToken: TOKEN, host: '127.0.0.1', port: 0 });
    const address = await server.listen();
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await server.close();
    rmSync(workDir, { recursive: true, force: true });
  });

  const auth = { Authorization: `Bearer ${TOKEN}` };
  const fileDest = () => ({
    id: 'file1',
    platform: 'file',
    ingestUrl: `file:${join(workDir, 'out.flv')}`,
  });

  it('answers health without auth and rejects /v1 without a token', async () => {
    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);
    const body = await health.json();
    expect(body.provider).toBe('hermes');
    expect(body.ok).toBe(true);

    const noAuth = await fetch(`${baseUrl}/v1/jobs`, { method: 'POST', body: '{}' });
    expect(noAuth.status).toBe(401);
    const badToken = await fetch(`${baseUrl}/v1/jobs`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong' },
      body: '{}',
    });
    expect(badToken.status).toBe(401);
  });

  it('starts, reads and stops a playlist job over HTTP', async () => {
    const started = await fetch(`${baseUrl}/v1/jobs`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'cloud_http1',
        userId: 'user1',
        source: { type: 'playlist', items: [{ url: 'https://example.com/a.mp4' }] },
        destinations: [fileDest()],
        output: { quality: '720p', bitrateKbps: 4000 },
        recording: { enabled: false },
      }),
    });
    expect(started.status).toBe(201);
    const created = await started.json();
    expect(created.provider).toBe('hermes');
    expect(created.state).toBe('running');
    expect(created.ingestUrl).toBeNull();

    const read = await fetch(`${baseUrl}/v1/jobs/cloud_http1`, { headers: auth });
    expect(read.status).toBe(200);
    expect((await read.json()).state).toBe('running');

    const stopped = await fetch(`${baseUrl}/v1/jobs/cloud_http1/stop`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({}),
    });
    expect(stopped.status).toBe(200);
    expect((await stopped.json()).stopped).toBe(true);
    procs[0].emit('close', 0);
    const after = await fetch(`${baseUrl}/v1/jobs/cloud_http1`, { headers: auth });
    expect((await after.json()).state).toBe('completed');
  });

  it('rejects an invalid job with 400 and an unknown job with 404', async () => {
    const bad = await fetch(`${baseUrl}/v1/jobs`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'cloud_bad', userId: 'user1', source: {}, destinations: [] }),
    });
    expect(bad.status).toBe(400);
    const missing = await fetch(`${baseUrl}/v1/jobs/nope`, { headers: auth });
    expect(missing.status).toBe(404);
  });

  it('applies control commands and rejects unknown ones', async () => {
    await fetch(`${baseUrl}/v1/jobs`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'cloud_ctrl1',
        userId: 'user1',
        source: { type: 'playlist', items: [{ url: 'https://example.com/a.mp4' }] },
        destinations: [fileDest()],
        output: { quality: '720p' },
        recording: { enabled: false },
      }),
    });
    const standby = await fetch(`${baseUrl}/v1/jobs/cloud_ctrl1/control`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: { type: 'standby', active: true } }),
    });
    expect(standby.status).toBe(200);
    expect((await standby.json()).fallback).toBe('standby');

    const bad = await fetch(`${baseUrl}/v1/jobs/cloud_ctrl1/control`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: { type: 'take' } }),
    });
    expect(bad.status).toBe(400);
  });

  it('accepts camera ingest over WebSocket with a single-use ticket, then falls back on disconnect', async () => {
    const started = await fetch(`${baseUrl}/v1/jobs`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'cloud_ws1',
        userId: 'user1',
        source: { provider: 'browser-ingest' },
        destinations: [fileDest()],
        output: { quality: '720p' },
        recording: { enabled: false },
      }),
    });
    const created = await started.json();
    expect(created.ingestUrl).toContain('/v1/jobs/cloud_ws1/ingest');
    expect(typeof created.ingestTicket).toBe('string');

    const ws = new WebSocket(`${created.ingestUrl}?ticket=${created.ingestTicket}`);
    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });
    ws.send(Buffer.from('fake-media-chunk'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(procs[0].stdin.write).toHaveBeenCalled();

    // The ticket is single-use: a second socket with it is refused.
    const replay = new WebSocket(`${created.ingestUrl}?ticket=${created.ingestTicket}`);
    const replayClose = await new Promise((resolve) => replay.on('close', (code) => resolve(code)));
    expect(replayClose).toBe(4401);

    ws.close();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const after = await fetch(`${baseUrl}/v1/jobs/cloud_ws1`, { headers: auth });
    expect((await after.json()).state).toBe('standby');
  });
});
