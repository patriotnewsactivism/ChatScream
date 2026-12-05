import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

type RunningServer = {
  server: http.Server;
  baseUrl: string;
  dataDir: string;
  store: typeof import('../store.js');
};

const startServer = async (): Promise<RunningServer> => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatscream-chat-config-test-'));
  process.env = {
    ...ORIGINAL_ENV,
    IDENTITY_STORAGE_MODE: 'local',
    CHATSCREAM_DATA_DIR: dataDir,
  };

  const { default: app } = await import('../app.js');
  const store = await import('../store.js');
  const server = http.createServer(app);

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind test server');
  }

  return { server, baseUrl: `http://127.0.0.1:${address.port}`, dataDir, store };
};

const stopServer = async ({ server, dataDir }: RunningServer) => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  fs.rmSync(dataDir, { recursive: true, force: true });
};

const signup = async (baseUrl: string, email: string) => {
  const response = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'TestPassword123!', displayName: 'Chat Tester' }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`Signup failed: ${JSON.stringify(payload)}`);
  return { token: payload.session.token as string, uid: payload.session.user.uid as string };
};

const getChatConfig = async (baseUrl: string, token?: string, query = '') => {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${baseUrl}/api/streaming/chat-config${query}`, { headers });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
};

/** Intercept only Google API calls; the test's own requests pass through. */
const stubYouTubeApi = (liveChatId: string | null) => {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url || input || '');
    if (url.includes('googleapis.com/youtube/v3/liveBroadcasts')) {
      const items = liveChatId ? [{ snippet: { liveChatId } }] : [];
      return new Response(JSON.stringify({ items }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return ORIGINAL_FETCH(input, init);
  }) as typeof fetch;
};

afterEach(() => {
  vi.resetModules();
  globalThis.fetch = ORIGINAL_FETCH;
  process.env = { ...ORIGINAL_ENV };
});

describe('GET /api/streaming/chat-config', () => {
  it('requires authentication', async () => {
    const running = await startServer();
    try {
      const { response } = await getChatConfig(running.baseUrl);
      expect(response.status).toBe(401);
    } finally {
      await stopServer(running);
    }
  });

  it('reports every platform unconnected when nothing is connected', async () => {
    const running = await startServer();
    try {
      const me = await signup(running.baseUrl, 'none@example.com');
      const { response, payload } = await getChatConfig(running.baseUrl, me.token);
      expect(response.status).toBe(200);
      expect(payload.config).toEqual({});
      expect(payload.platforms.youtube.connected).toBe(false);
      expect(payload.platforms.youtube.reason).toContain('not connected');
      expect(payload.platforms.twitch.connected).toBe(false);
      expect(payload.platforms.facebook.connected).toBe(false);
    } finally {
      await stopServer(running);
    }
  });

  it('resolves the YouTube liveChatId from the active broadcast', async () => {
    const running = await startServer();
    try {
      const me = await signup(running.baseUrl, 'yt@example.com');
      await running.store.setConnectedPlatform(me.uid, 'youtube', {
        accessToken: 'ya29.test-access-token',
        refreshToken: 'refresh.test',
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        scope: 'https://www.googleapis.com/auth/youtube',
      });
      stubYouTubeApi('Cg0KC2xpdmVjaGF0MTIz');

      const { response, payload } = await getChatConfig(running.baseUrl, me.token);
      expect(response.status).toBe(200);
      expect(payload.config.youtube).toEqual({
        accessToken: 'ya29.test-access-token',
        liveChatId: 'Cg0KC2xpdmVjaGF0MTIz',
      });
      expect(payload.platforms.youtube).toEqual({ connected: true });
    } finally {
      await stopServer(running);
    }
  });

  it('reports YouTube connected-but-no-broadcast when nothing is live', async () => {
    const running = await startServer();
    try {
      const me = await signup(running.baseUrl, 'yt2@example.com');
      await running.store.setConnectedPlatform(me.uid, 'youtube', {
        accessToken: 'ya29.test-access-token',
        refreshToken: 'refresh.test',
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      });
      stubYouTubeApi(null);

      const { payload } = await getChatConfig(running.baseUrl, me.token);
      expect(payload.config.youtube).toBeUndefined();
      expect(payload.platforms.youtube.connected).toBe(false);
      expect(payload.platforms.youtube.reason).toContain('no active live broadcast');
    } finally {
      await stopServer(running);
    }
  });

  it('honours stored Twitch and Facebook accounts when present', async () => {
    const running = await startServer();
    try {
      const me = await signup(running.baseUrl, 'multi@example.com');
      await running.store.setConnectedPlatform(me.uid, 'twitch', {
        accessToken: 'twitch.test-token',
        channel: 'somechannel',
        username: 'SomeChannel',
      });
      await running.store.setConnectedPlatform(me.uid, 'facebook', {
        accessToken: 'fb.test-page-token',
        graphApiVersion: 'v21.0',
      });
      stubYouTubeApi(null);

      const { payload } = await getChatConfig(
        running.baseUrl,
        me.token,
        '?facebookLiveVideoId=123456789',
      );
      expect(payload.config.twitch).toEqual({
        accessToken: 'twitch.test-token',
        channel: 'somechannel',
        username: 'SomeChannel',
      });
      expect(payload.config.facebook).toEqual({
        accessToken: 'fb.test-page-token',
        liveVideoId: '123456789',
        graphApiVersion: 'v21.0',
      });
      expect(payload.platforms.twitch.connected).toBe(true);
      expect(payload.platforms.facebook.connected).toBe(true);
    } finally {
      await stopServer(running);
    }
  });

  it('does not expose Facebook chat without a live video id', async () => {
    const running = await startServer();
    try {
      const me = await signup(running.baseUrl, 'fb@example.com');
      await running.store.setConnectedPlatform(me.uid, 'facebook', {
        accessToken: 'fb.test-page-token',
      });
      stubYouTubeApi(null);

      const { payload } = await getChatConfig(running.baseUrl, me.token);
      expect(payload.config.facebook).toBeUndefined();
      expect(payload.platforms.facebook.connected).toBe(false);
      expect(payload.platforms.facebook.reason).toContain('live video id');
    } finally {
      await stopServer(running);
    }
  });
});
