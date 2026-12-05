import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createBroadcastScheduler } from '../broadcastScheduler.js';

const baseSchedule = (overrides = {}) => ({
  id: 'sched_1',
  projectId: 'bcast_1',
  userId: 'user1',
  title: 'Automated Show',
  startAt: new Date(1_700_000_000_000).toISOString(),
  durationMinutes: 30,
  playlist: [{ url: 'https://example.com/a.mp4' }],
  destinations: [{ id: 'yt', platform: 'youtube', ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/', streamKey: 'k' }],
  quality: '720p',
  status: 'scheduled',
  sessionId: null,
  jobId: null,
  lastError: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...overrides,
});

const makeStore = (schedules) => {
  const map = new Map(schedules.map((s) => [s.id, { ...s }]));
  return {
    listActiveSchedules: () =>
      [...map.values()].filter((s) => s.status === 'scheduled' || s.status === 'live'),
    updateSchedule: vi.fn((id, patch) => {
      const next = { ...map.get(id), ...patch };
      map.set(id, next);
      return next;
    }),
    get: (id) => map.get(id),
  };
};

describe('broadcastScheduler', () => {
  let nowMs;
  beforeEach(() => {
    nowMs = 1_700_000_000_000;
  });

  const makeScheduler = (schedules, fns = {}) => {
    const store = makeStore(schedules);
    const startBroadcast = fns.startBroadcast || vi.fn(async () => ({ sessionId: 'cloud_s1', jobId: 'cloud_s1' }));
    const stopBroadcast = fns.stopBroadcast || vi.fn(async () => ({ ended: true }));
    const events = [];
    const scheduler = createBroadcastScheduler({
      store,
      startBroadcast,
      stopBroadcast,
      now: () => nowMs,
      onEvent: (event) => events.push(event),
    });
    return { scheduler, store, startBroadcast, stopBroadcast, events };
  };

  it('starts a due schedule and marks it live', async () => {
    const { scheduler, store, startBroadcast } = makeScheduler([baseSchedule()]);
    await scheduler.tick();
    expect(startBroadcast).toHaveBeenCalledTimes(1);
    expect(startBroadcast).toHaveBeenCalledWith({
      schedule: expect.objectContaining({ id: 'sched_1' }),
      uid: 'user1',
    });
    expect(store.get('sched_1').status).toBe('live');
    expect(store.get('sched_1').sessionId).toBe('cloud_s1');
  });

  it('does not start a schedule whose time has not come', async () => {
    const { scheduler, startBroadcast } = makeScheduler([
      baseSchedule({ startAt: new Date(nowMs + 60_000).toISOString() }),
    ]);
    await scheduler.tick();
    expect(startBroadcast).not.toHaveBeenCalled();
  });

  it('marks a failed start and does not retry it', async () => {
    const { scheduler, store, startBroadcast } = makeScheduler([baseSchedule()], {
      startBroadcast: vi.fn(async () => {
        throw new Error('worker down');
      }),
    });
    await scheduler.tick();
    expect(store.get('sched_1').status).toBe('failed');
    expect(store.get('sched_1').lastError).toBe('worker down');
    await scheduler.tick();
    expect(startBroadcast).toHaveBeenCalledTimes(1);
  });

  it('stops a live schedule when its duration elapses', async () => {
    const live = baseSchedule({
      status: 'live',
      sessionId: 'cloud_s1',
      startAt: new Date(nowMs - 31 * 60_000).toISOString(),
    });
    const { scheduler, store, stopBroadcast } = makeScheduler([live]);
    await scheduler.tick();
    expect(stopBroadcast).toHaveBeenCalledWith({
      schedule: expect.objectContaining({ id: 'sched_1' }),
      uid: 'user1',
      sessionId: 'cloud_s1',
    });
    expect(store.get('sched_1').status).toBe('completed');
  });

  it('leaves a live schedule alone before its end', async () => {
    const live = baseSchedule({
      status: 'live',
      sessionId: 'cloud_s1',
      startAt: new Date(nowMs - 5 * 60_000).toISOString(),
    });
    const { scheduler, stopBroadcast } = makeScheduler([live]);
    await scheduler.tick();
    expect(stopBroadcast).not.toHaveBeenCalled();
  });

  it('keeps a live schedule for retry when stop fails', async () => {
    const live = baseSchedule({
      status: 'live',
      sessionId: 'cloud_s1',
      startAt: new Date(nowMs - 31 * 60_000).toISOString(),
    });
    const { scheduler, store } = makeScheduler([live], {
      stopBroadcast: vi.fn(async () => {
        throw new Error('stop failed');
      }),
    });
    await scheduler.tick();
    expect(store.get('sched_1').status).toBe('live');
    expect(store.get('sched_1').lastError).toBe('stop failed');
  });

  it('requires a store and start/stop functions', () => {
    expect(() => createBroadcastScheduler({})).toThrow(/store/);
  });
});
