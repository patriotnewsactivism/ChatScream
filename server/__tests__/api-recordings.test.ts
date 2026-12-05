// @vitest-environment node
/**
 * api/recordings handler tests — quotas, retention pruning, transcripts,
 * delete. The identity store is mocked in-memory; storage deletion is
 * exercised against the real (unconfigured) storage module, which safely
 * reports false with no backend.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const state = vi.hoisted(() => ({
  profiles: new Map<string, { uid: string; email: string; profile: Record<string, unknown> }>(),
}));

vi.mock('../store.js', () => ({
  applyAccessOverrides: (profile: Record<string, unknown>) => profile,
  getSession: async (token: string) =>
    token === 'good-token' ? { uid: 'user-1' } : null,
  getUserByUid: async (uid: string) => state.profiles.get(uid) || null,
  initIdentityStorage: async () => 'local',
  putUser: async (record: { uid: string; email: string; profile: Record<string, unknown> }) => {
    state.profiles.set(record.uid, record);
  },
}));

const makeReq = (overrides: Record<string, unknown> = {}) => ({
  method: 'GET',
  headers: { authorization: 'Bearer good-token' },
  query: {},
  body: {},
  ...overrides,
});

const makeRes = () => {
  const res: Record<string, unknown> & {
    statusCode: number;
    body: unknown;
    headers: Record<string, string>;
  } = {
    statusCode: 0,
    body: undefined,
    headers: {},
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(data: unknown) {
      res.body = data;
      return res;
    },
    send(data: unknown) {
      res.body = data;
      return res;
    },
    setHeader(key: string, value: string) {
      res.headers[key] = value;
    },
  };
  return res;
};

const seedProfile = (recordings: Array<Record<string, unknown>> = [], plan = 'free') => {
  state.profiles.set('user-1', {
    uid: 'user-1',
    email: 'user@example.com',
    profile: { subscription: { plan }, recordings },
  });
};

describe('api/recordings', () => {
  beforeEach(() => {
    vi.resetModules();
    state.profiles.clear();
  });

  const loadHandler = async () => (await import('../../api/recordings.js')).default;

  it('requires authentication', async () => {
    const handler = await loadHandler();
    seedProfile();
    const res = makeRes();
    await handler(makeReq({ headers: {} }) as never, res as never);
    expect(res.statusCode).toBe(401);
  });

  it('lists recordings with quota + retention info', async () => {
    const handler = await loadHandler();
    const recent = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    seedProfile([
      { id: 'r1', sizeBytes: 100, createdAt: recent },
    ]);
    const res = makeRes();
    await handler(makeReq() as never, res as never);
    expect(res.statusCode).toBe(200);
    const body = res.body as { recordings: unknown[]; storage: Record<string, unknown>; retention: unknown };
    expect(body.recordings).toHaveLength(1);
    expect(body.storage.plan).toBe('free');
    expect(body.storage.quotaBytes).toBe(1 * 1024 * 1024 * 1024);
    expect(body.storage.usedBytes).toBe(100);
    expect(body.storage.retentionDays).toBe(30);
    expect(body.retention).toEqual({ removed: [] });
  });

  it('registers a recording with expiry and rejects over-quota uploads', async () => {
    const handler = await loadHandler();
    seedProfile([], 'free');
    const ok = makeRes();
    await handler(
      makeReq({
        method: 'POST',
        body: {
          id: 'r1',
          url: 'https://example.com/r1.mp4',
          storageKey: 'recordings/user-1/r1.mp4',
          sizeBytes: 1024,
          durationSeconds: 60,
          format: 'mp4',
          createdAt: '2026-12-04T00:00:00.000Z',
        },
      }) as never,
      ok as never,
    );
    expect(ok.statusCode).toBe(201);
    const created = (ok.body as { recording: Record<string, unknown> }).recording;
    expect(created.expiresAt).toBe('2027-01-03T00:00:00.000Z');
    expect(created.retentionDays).toBe(30);

    const over = makeRes();
    await handler(
      makeReq({
        method: 'POST',
        body: {
          id: 'r2',
          url: 'https://example.com/r2.mp4',
          storageKey: 'recordings/user-1/r2.mp4',
          sizeBytes: 2 * 1024 * 1024 * 1024,
          durationSeconds: 60,
        },
      }) as never,
      over as never,
    );
    expect(over.statusCode).toBe(403);
  });

  it('prunes expired recordings on read and reports their storage keys', async () => {
    const handler = await loadHandler();
    const oldDate = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
    const newDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    seedProfile([
      { id: 'old', sizeBytes: 10, storageKey: 'recordings/user-1/old.mp4', createdAt: oldDate },
      { id: 'new', sizeBytes: 20, storageKey: 'recordings/user-1/new.mp4', createdAt: newDate },
    ]);
    const res = makeRes();
    await handler(makeReq() as never, res as never);
    expect(res.statusCode).toBe(200);
    const body = res.body as { recordings: Array<{ id: string }>; retention: { removed: Array<{ id: string; storageKey: string }> } };
    expect(body.recordings.map((r) => r.id)).toEqual(['new']);
    expect(body.retention.removed).toEqual([{ id: 'old', storageKey: 'recordings/user-1/old.mp4', audioStorageKey: null }]);
    // Pruning persisted: a second read shows only the kept recording.
    const res2 = makeRes();
    await handler(makeReq() as never, res2 as never);
    expect((res2.body as { recordings: unknown[] }).recordings).toHaveLength(1);
  });

  it('stores a transcript and serves it as WebVTT and SRT', async () => {
    const handler = await loadHandler();
    seedProfile();
    const post = makeRes();
    await handler(
      makeReq({
        method: 'POST',
        body: {
          id: 't1',
          url: 'https://example.com/t1.mp4',
          storageKey: 'recordings/user-1/t1.mp4',
          sizeBytes: 512,
          durationSeconds: 30,
          transcript: [
            { text: 'Hello world', timestamp: 2 },
            { text: 'Second line', timestamp: 7.5 },
          ],
        },
      }) as never,
      post as never,
    );
    expect(post.statusCode).toBe(201);
    expect((post.body as { recording: Record<string, unknown> }).recording.hasTranscript).toBe(true);

    const vtt = makeRes();
    await handler(makeReq({ query: { id: 't1', format: 'vtt' } }) as never, vtt as never);
    expect(vtt.statusCode).toBe(200);
    expect(String(vtt.body)).toContain('WEBVTT');
    expect(String(vtt.body)).toContain('Hello world');
    expect(vtt.headers['Content-Disposition']).toContain('t1.vtt');

    const srt = makeRes();
    await handler(makeReq({ query: { id: 't1', format: 'srt' } }) as never, srt as never);
    expect(srt.statusCode).toBe(200);
    expect(String(srt.body)).toContain('00:00:02,000 --> 00:00:07,500');

    const missing = makeRes();
    await handler(makeReq({ query: { id: 'nope', format: 'vtt' } }) as never, missing as never);
    expect(missing.statusCode).toBe(404);
  });

  it('deletes a recording record and reports its storage keys', async () => {
    const handler = await loadHandler();
    const recent = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    seedProfile([
      { id: 'del', sizeBytes: 10, storageKey: 'recordings/user-1/del.mp4', createdAt: recent },
    ]);
    const res = makeRes();
    await handler(makeReq({ method: 'DELETE', query: { id: 'del' } }) as never, res as never);
    expect(res.statusCode).toBe(200);
    expect((res.body as { deleted: string }).deleted).toBe('del');
    expect((res.body as { storageKeys: string[] }).storageKeys).toEqual(['recordings/user-1/del.mp4']);

    const gone = makeRes();
    await handler(makeReq({ method: 'DELETE', query: { id: 'del' } }) as never, gone as never);
    expect(gone.statusCode).toBe(404);
  });

  it('rejects invalid recording metadata', async () => {
    const handler = await loadHandler();
    seedProfile();
    const res = makeRes();
    await handler(
      makeReq({
        method: 'POST',
        body: { id: 'bad', storageKey: 'media/not-recordings.mp4', sizeBytes: 10 },
      }) as never,
      res as never,
    );
    expect(res.statusCode).toBe(400);
  });
});
