// @vitest-environment node
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

let baseUrl;
let server;
let dir;

const json = async (res) => {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
};

describe('broadcastRouter', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'bcast-router-test-'));
    process.env.BROADCAST_DATA_DIR = dir;
    // Local identity storage (same pattern as server/__tests__/auth-*.test.ts)
    // so getDurableCloudUsage reads a throwaway runtime.json.
    process.env.IDENTITY_STORAGE_MODE = 'local';
    process.env.CHATSCREAM_DATA_DIR = dir;
    const { default: broadcastRouter } = await import('../broadcastRouter.js');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { profile: { uid: 'user1', subscription: { plan: 'pro' } } };
      next();
    });
    app.use('/api/broadcast-v1', broadcastRouter);
    app.use((err, _req, res, _next) => {
      res.status(500).json({ message: err?.message || 'Server error' });
    });
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.on('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to bind test server');
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 60000);

  afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(() => resolve()));
    delete process.env.BROADCAST_DATA_DIR;
    delete process.env.IDENTITY_STORAGE_MODE;
    delete process.env.CHATSCREAM_DATA_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  const dest = (streamKey = 'key-1') => ({
    id: 'yt',
    platform: 'youtube',
    ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/',
    streamKey,
  });

  it('lists the three modes with local available and cloud blocked (no worker)', async () => {
    const res = await fetch(`${baseUrl}/api/broadcast-v1/modes`);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.modes.map((m) => m.id)).toEqual(['local', 'cloud', 'automated']);
    expect(body.modes.find((m) => m.id === 'local').available).toBe(true);
    expect(body.modes.find((m) => m.id === 'cloud').available).toBe(false);
    expect(body.modes.find((m) => m.id === 'cloud').workerConfigured).toBe(false);
  });

  it('reports worker health as unconfigured', async () => {
    const res = await fetch(`${baseUrl}/api/broadcast-v1/worker-health`);
    expect(res.status).toBe(200);
    expect((await json(res)).configured).toBe(false);
  });

  it('creates, reads, updates and deletes a project', async () => {
    const created = await fetch(`${baseUrl}/api/broadcast-v1/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Friday Show',
        mode: 'cloud',
        playlist: [{ url: 'https://example.com/a.mp4' }],
        destinations: [{ id: 'yt', platform: 'youtube', ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/' }],
      }),
    });
    expect(created.status).toBe(201);
    const project = (await json(created)).project;
    expect(project.id).toMatch(/^bcast_/);

    const listed = await fetch(`${baseUrl}/api/broadcast-v1/projects`);
    expect((await json(listed)).projects).toHaveLength(1);

    const patched = await fetch(`${baseUrl}/api/broadcast-v1/projects/${project.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Friday Show v2' }),
    });
    expect((await json(patched)).project.name).toBe('Friday Show v2');

    const deleted = await fetch(`${baseUrl}/api/broadcast-v1/projects/${project.id}`, { method: 'DELETE' });
    expect((await json(deleted)).success).toBe(true);
    expect((await json(await fetch(`${baseUrl}/api/broadcast-v1/projects`))).projects).toHaveLength(0);
  });

  it('rejects an invalid project with 400', async () => {
    const res = await fetch(`${baseUrl}/api/broadcast-v1/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'x', mode: 'automated', playlist: [] }),
    });
    expect(res.status).toBe(400);
  });

  it('starts local mode with relay connect info and no server session', async () => {
    const created = await fetch(`${baseUrl}/api/broadcast-v1/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Local Show', mode: 'local' }),
    });
    const project = (await json(created)).project;
    const res = await fetch(`${baseUrl}/api/broadcast-v1/projects/${project.id}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'local', destinations: [dest()] }),
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.mode).toBe('local');
    expect(body.sessionEndpoint).toBe('/api/broadcast/sessions');
    expect(body.destinations).toHaveLength(1);
  });

  it('fails cloud start closed when no worker is provisioned', async () => {
    const created = await fetch(`${baseUrl}/api/broadcast-v1/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Cloud Show', mode: 'cloud' }),
    });
    const project = (await json(created)).project;
    const res = await fetch(`${baseUrl}/api/broadcast-v1/projects/${project.id}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'cloud', destinations: [dest()] }),
    });
    expect(res.status).toBe(500);
    expect((await json(res)).message).toMatch(/not provisioned/i);
  });

  it('creates and cancels an automated schedule', async () => {
    const created = await fetch(`${baseUrl}/api/broadcast-v1/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Auto Show',
        mode: 'automated',
        playlist: [{ url: 'https://example.com/a.mp4' }],
      }),
    });
    const project = (await json(created)).project;
    const res = await fetch(`${baseUrl}/api/broadcast-v1/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: project.id,
        startAt: new Date(Date.now() + 3600_000).toISOString(),
        durationMinutes: 30,
        destinations: [dest()],
      }),
    });
    expect(res.status).toBe(201);
    const schedule = (await json(res)).schedule;
    expect(schedule.status).toBe('scheduled');

    const cancelled = await fetch(`${baseUrl}/api/broadcast-v1/schedules/${schedule.id}`, {
      method: 'DELETE',
    });
    expect((await json(cancelled)).schedule.status).toBe('cancelled');
  });
});
