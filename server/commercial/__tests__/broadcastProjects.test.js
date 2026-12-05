import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBroadcastProjectStore } from '../broadcastProjects.js';

const dest = (id = 'yt') => ({
  id,
  platform: 'youtube',
  ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/',
});

describe('broadcastProjects store', () => {
  let dir;
  let store;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bcast-store-test-'));
    store = createBroadcastProjectStore({ dataDir: dir, now: () => 1_700_000_000_000 });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const projectInput = (overrides = {}) => ({
    name: 'Friday Show',
    mode: 'cloud',
    playlist: [{ url: 'https://example.com/a.mp4', title: 'Intro' }],
    destinations: [dest()],
    ...overrides,
  });

  it('creates, lists, gets, updates and deletes projects', () => {
    const created = store.createProject('user1', projectInput());
    expect(created.id).toMatch(/^bcast_/);
    expect(created.userId).toBe('user1');
    expect(store.listProjects('user1')).toHaveLength(1);
    expect(store.getProject('user1', created.id)?.name).toBe('Friday Show');
    expect(store.getProject('user2', created.id)).toBeNull();
    const updated = store.updateProject('user1', created.id, { name: 'Friday Show v2' });
    expect(updated.name).toBe('Friday Show v2');
    expect(store.deleteProject('user1', created.id)).toBe(true);
    expect(store.listProjects('user1')).toHaveLength(0);
  });

  it('persists state to disk and reloads it', () => {
    const created = store.createProject('user1', projectInput());
    expect(existsSync(join(dir, 'broadcast-state.json'))).toBe(true);
    const reloaded = createBroadcastProjectStore({ dataDir: dir });
    expect(reloaded.getProject('user1', created.id)?.name).toBe('Friday Show');
  });

  it('validates mode, name, playlist URLs and destinations', () => {
    expect(() => store.createProject('user1', projectInput({ mode: 'nope' }))).toThrow(/mode/);
    expect(() => store.createProject('user1', projectInput({ name: '  ' }))).toThrow(/name/);
    expect(() =>
      store.createProject('user1', projectInput({ mode: 'automated', playlist: [] })),
    ).toThrow(/playlist/);
    expect(() =>
      store.createProject('user1', projectInput({ playlist: [{ url: 'http://127.0.0.1/x.mp4' }] })),
    ).toThrow();
    expect(() =>
      store.createProject('user1', projectInput({ destinations: [{ ingestUrl: 'https://example.com' }] })),
    ).toThrow(/RTMP/);
  });

  it('stores destination references without stream keys', () => {
    const created = store.createProject(
      'user1',
      projectInput({ destinations: [{ ...dest(), streamKey: 'should-not-persist' }] }),
    );
    expect(created.destinations[0]).not.toHaveProperty('streamKey');
    const raw = JSON.parse(readFileSync(join(dir, 'broadcast-state.json'), 'utf8'));
    expect(JSON.stringify(raw)).not.toContain('should-not-persist');
  });

  it('creates automated schedules and cancels them', () => {
    const project = store.createProject('user1', projectInput({ mode: 'automated' }));
    const schedule = store.createSchedule('user1', {
      projectId: project.id,
      startAt: new Date(Date.now() + 60_000).toISOString(),
      durationMinutes: 30,
      destinations: [{ ...dest(), streamKey: 'key-1' }],
    });
    expect(schedule.status).toBe('scheduled');
    expect(schedule.playlist).toHaveLength(1);
    expect(store.listSchedules('user1')).toHaveLength(1);
    const cancelled = store.cancelSchedule('user1', schedule.id);
    expect(cancelled.status).toBe('cancelled');
  });

  it('rejects schedules without destinations or playlist', () => {
    const project = store.createProject('user1', projectInput({ mode: 'automated' }));
    expect(() =>
      store.createSchedule('user1', {
        projectId: project.id,
        startAt: new Date().toISOString(),
        durationMinutes: 30,
        destinations: [],
      }),
    ).toThrow(/destination/);
    expect(() =>
      store.createSchedule('user1', {
        projectId: 'missing',
        startAt: new Date().toISOString(),
        durationMinutes: 30,
        destinations: [{ ...dest(), streamKey: 'k' }],
      }),
    ).toThrow(/Project not found/);
  });

  it('cancels due schedules when their project is deleted', () => {
    const project = store.createProject('user1', projectInput({ mode: 'automated' }));
    const schedule = store.createSchedule('user1', {
      projectId: project.id,
      startAt: new Date(Date.now() + 60_000).toISOString(),
      durationMinutes: 30,
      destinations: [{ ...dest(), streamKey: 'key-1' }],
    });
    store.deleteProject('user1', project.id);
    expect(store.getSchedule('user1', schedule.id).status).toBe('cancelled');
  });
});
