// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

const TOKEN = 'provider-test-token';

describe('cloudProvider hermes backend', () => {
  let workDir;
  let server;
  let workerPort;
  let provider;
  const savedEnv = {};

  beforeEach(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'hermes-provider-test-'));
    const spawn = vi.fn((cmd, args) => new FakeProc(cmd, args));
    const worker = createHermesWorker({
      spawn,
      workDir,
      mediaDir: workDir,
      allowFileOutputs: true,
    });
    server = createHermesWorkerServer({ worker, apiToken: TOKEN, host: '127.0.0.1', port: 0 });
    const address = await server.listen();
    workerPort = address.port;

    for (const key of ['WORKER_PROVIDER', 'HERMES_WORKER_URL', 'HERMES_WORKER_API_TOKEN', 'CLOUD_WORKER_API_URL', 'CLOUD_WORKER_API_TOKEN', 'GCP_PROJECT_ID']) {
      savedEnv[key] = process.env[key];
    }
    delete process.env.CLOUD_WORKER_API_URL;
    delete process.env.CLOUD_WORKER_API_TOKEN;
    delete process.env.GCP_PROJECT_ID;
    process.env.WORKER_PROVIDER = 'hermes';
    process.env.HERMES_WORKER_URL = `http://127.0.0.1:${workerPort}`;
    process.env.HERMES_WORKER_API_TOKEN = TOKEN;

    provider = await import('../cloudProvider.js');
  });

  afterEach(async () => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await server.close();
    rmSync(workDir, { recursive: true, force: true });
  });

  it('resolves hermes when WORKER_PROVIDER=hermes and reports healthy', async () => {
    expect(provider.resolveCloudProvider()).toBe('hermes');
    expect(provider.isHermesWorkerConfigured()).toBe(true);
    const health = await provider.getCloudWorkerHealth();
    expect(health).toMatchObject({ provider: 'hermes', configured: true, healthy: true });
  });

  it('starts, reads, controls and stops a job through the provider', async () => {
    const started = await provider.startCloudWorkerJob({
      sessionId: 'cloud_prov1',
      userId: 'user1',
      source: { type: 'playlist', items: [{ url: 'https://example.com/a.mp4' }] },
      destinations: [
        { id: 'f1', platform: 'file', ingestUrl: `file:${join(workDir, 'out.flv')}`, streamKey: '' },
      ],
      quality: '720p',
      bitrateKbps: 4000,
      recording: { enabled: false },
    });
    expect(started.provider).toBe('hermes');
    expect(started.jobId).toBe('cloud_prov1');
    expect(started.state).toBe('running');

    const job = await provider.getCloudWorkerJob({ jobId: 'cloud_prov1' });
    expect(job.state).toBe('running');

    const controlled = await provider.controlCloudWorkerJob({
      jobId: 'cloud_prov1',
      command: { type: 'playlist-next' },
    });
    expect(controlled.state).toBe('running');

    const stopped = await provider.stopCloudWorkerJob({ jobId: 'cloud_prov1', sessionId: 'cloud_prov1' });
    expect(stopped.stopped).toBe(true);
  });

  it('fails closed when the hermes token is missing', async () => {
    delete process.env.HERMES_WORKER_API_TOKEN;
    expect(provider.isHermesWorkerConfigured()).toBe(false);
    expect(provider.resolveCloudProvider()).toBeNull();
    await expect(
      provider.startCloudWorkerJob({
        sessionId: 'cloud_prov2',
        userId: 'user1',
        source: { type: 'playlist', items: [{ url: 'https://example.com/a.mp4' }] },
        destinations: [],
      }),
    ).rejects.toThrow(/not provisioned/i);
  });
});
