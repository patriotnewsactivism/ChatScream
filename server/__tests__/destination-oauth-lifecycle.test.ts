// @vitest-environment node
/**
 * Destination OAuth lifecycle routes (Assembly Bible Phase 4, item 17).
 *
 * Boots the real app with local identity storage and exercises the
 * endpoints services/oauthService.ts and components/DestinationManager.tsx
 * already call: platforms read, code exchange, token refresh, stream-key
 * fetch, YouTube broadcast preparation, disconnect/revoke, Facebook
 * Page live creation, Twitch stream key, and the server preflight probe.
 * Provider calls are stubbed at the global fetch boundary; the test's own
 * HTTP calls to the app pass through untouched.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';

const ORIGINAL_ENV = { ...process.env };
const REAL_FETCH = globalThis.fetch;

let server: http.Server;
let baseUrl: string;
let dataDir: string;
let setConnectedPlatform: (uid: string, platform: string, value: unknown) => Promise<void>;

const jsonResponse = (status: number, payload: unknown) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  }) as unknown as Response;

/** Route provider-URL fetches to `handler`; localhost app calls go to the
 *  real fetch. Returns a restore function. */
const installProviderStub = (
  handler: (url: string, init?: RequestInit) => Promise<Response> | Response,
) => {
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) {
      return REAL_FETCH(input as RequestInfo, init);
    }
    return handler(url, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = REAL_FETCH;
  };
};

const startServer = async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatscream-dest-oauth-'));
  process.env = {
    ...ORIGINAL_ENV,
    IDENTITY_STORAGE_MODE: 'local',
    CHATSCREAM_DATA_DIR: dataDir,
  };
  for (const key of [
    'YOUTUBE_CLIENT_ID',
    'YOUTUBE_CLIENT_SECRET',
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'FACEBOOK_APP_ID',
    'FACEBOOK_APP_SECRET',
    'TWITCH_CLIENT_ID',
    'TWITCH_CLIENT_SECRET',
    'TIKTOK_CLIENT_KEY',
    'TIKTOK_CLIENT_SECRET',
  ]) {
    delete process.env[key];
  }

  const appModule = await import('../app.js');
  const storeModule = await import('../store.js');
  setConnectedPlatform = storeModule.setConnectedPlatform;

  server = http.createServer(appModule.default);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind test server');
  baseUrl = `http://127.0.0.1:${address.port}`;
};

const stopServer = async () => {
  globalThis.fetch = REAL_FETCH;
  process.env = { ...ORIGINAL_ENV };
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
};

const signup = async (email: string): Promise<{ token: string; uid: string }> => {
  const response = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'password123', displayName: email.split('@')[0] }),
  });
  if (!response.ok) throw new Error(`Signup failed for ${email}: ${response.status}`);
  const payload = await response.json();
  return { token: payload.session.token, uid: payload.session.user.uid };
};

const authed = (token: string) => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
});

const youtubeStub = (url: string, init?: RequestInit): Response => {
  const body = String((init as { body?: unknown })?.body || '');
  if (url.includes('oauth2.googleapis.com/token')) {
    if (body.includes('grant_type=refresh_token')) {
      return jsonResponse(200, { access_token: 'yt-at-2', expires_in: 3600 });
    }
    return jsonResponse(200, {
      access_token: 'yt-at-1',
      refresh_token: 'yt-rt-1',
      expires_in: 3600,
      scope: 'https://www.googleapis.com/auth/youtube',
    });
  }
  if (url.includes('oauth2.googleapis.com/revoke')) {
    return jsonResponse(200, {});
  }
  if (url.includes('/youtube/v3/channels')) {
    return jsonResponse(200, {
      items: [
        {
          id: 'UC_TEST',
          snippet: {
            title: 'Test Channel',
            thumbnails: { default: { url: 'https://example.com/t.jpg' } },
          },
        },
      ],
    });
  }
  if (url.includes('/youtube/v3/liveBroadcasts/bind')) {
    return jsonResponse(200, { id: 'BC1', contentDetails: { boundStreamId: 'STREAM1' } });
  }
  if (url.includes('/youtube/v3/liveBroadcasts')) {
    if (String(init?.method || 'GET').toUpperCase() === 'POST') {
      return jsonResponse(200, { id: 'BC1' });
    }
    return jsonResponse(200, { items: [] });
  }
  if (url.includes('/youtube/v3/liveStreams')) {
    return jsonResponse(200, {
      items: [
        {
          id: 'STREAM1',
          snippet: { title: 'ChatScream Stream test', channelId: 'UC_TEST' },
          cdn: {
            ingestionInfo: {
              streamName: 'yt-key-1',
              ingestionAddress: 'rtmp://a.rtmp.youtube.com/live2/',
            },
          },
        },
      ],
    });
  }
  throw new Error(`Unexpected provider URL in YouTube stub: ${url}`);
};

// Importing the app (bcrypt, routers, Stripe) is slow: the default 10s
// hook timeout is not enough.
beforeAll(startServer, 60_000);
afterAll(stopServer);

describe('destination OAuth lifecycle', () => {
  it('requires auth for platform reads', async () => {
    const response = await fetch(`${baseUrl}/api/oauth/platforms`);
    expect(response.status).toBe(401);
  });

  it('returns all four platforms as null for a fresh user', async () => {
    const { token } = await signup('fresh@example.com');
    const response = await fetch(`${baseUrl}/api/oauth/platforms`, {
      headers: authed(token),
    });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.platforms).toEqual({
      youtube: null,
      facebook: null,
      twitch: null,
      tiktok: null,
    });
  });

  it('rejects disconnect for an unknown platform', async () => {
    const { token } = await signup('bad-platform@example.com');
    const response = await fetch(`${baseUrl}/api/oauth/disconnect`, {
      method: 'POST',
      headers: authed(token),
      body: JSON.stringify({ platform: 'myspace' }),
    });
    expect(response.status).toBe(400);
  });

  it('refuses YouTube exchange when the server credentials are missing', async () => {
    const { token } = await signup('no-creds@example.com');
    const response = await fetch(`${baseUrl}/api/oauth/exchange`, {
      method: 'POST',
      headers: authed(token),
      body: JSON.stringify({
        platform: 'youtube',
        code: 'code-1',
        redirectUri: 'https://api.chatscream.live/api/auth/oauth/google/callback',
      }),
    });
    expect(response.status).toBe(500);
    const payload = await response.json();
    expect(payload.message).toMatch(/YOUTUBE_CLIENT_SECRET/);
  });

  it('refuses TikTok exchange when the server credentials are missing', async () => {
    const { token } = await signup('no-tiktok-creds@example.com');
    const response = await fetch(`${baseUrl}/api/oauth/exchange`, {
      method: 'POST',
      headers: authed(token),
      body: JSON.stringify({
        platform: 'tiktok',
        code: 'code-1',
        redirectUri: 'https://www.chatscream.live/oauth/callback',
      }),
    });
    expect(response.status).toBe(500);
    const payload = await response.json();
    expect(payload.message).toMatch(/TIKTOK_CLIENT_SECRET/);
  });

  it('runs the full YouTube lifecycle: exchange, stream key, refresh, broadcast, revoke', async () => {
    process.env.YOUTUBE_CLIENT_ID = 'yt-client-id';
    process.env.YOUTUBE_CLIENT_SECRET = 'yt-client-secret';
    const restoreFetch = installProviderStub(async (url, init) => youtubeStub(url, init));
    try {
      const { token, uid } = await signup('youtube@example.com');
      void uid;

      const exchange = await fetch(`${baseUrl}/api/oauth/exchange`, {
        method: 'POST',
        headers: authed(token),
        body: JSON.stringify({
          platform: 'youtube',
          code: 'auth-code-1',
          redirectUri: 'https://api.chatscream.live/api/auth/oauth/google/callback',
        }),
      });
      expect(exchange.status).toBe(200);
      const exchanged = await exchange.json();
      expect(exchanged.account.channelId).toBe('UC_TEST');
      expect(exchanged.account.channelName).toBe('Test Channel');
      // Secrets never leak in the response.
      expect(exchanged.account.accessToken).toBeUndefined();
      expect(exchanged.account.refreshToken).toBeUndefined();

      const platforms = await fetch(`${baseUrl}/api/oauth/platforms`, {
        headers: authed(token),
      });
      const platformsPayload = await platforms.json();
      expect(platformsPayload.platforms.youtube.channelId).toBe('UC_TEST');
      expect(platformsPayload.platforms.youtube.accessToken).toBeUndefined();

      const streamKey = await fetch(`${baseUrl}/api/oauth/stream-key`, {
        method: 'POST',
        headers: authed(token),
        body: JSON.stringify({ platform: 'youtube' }),
      });
      expect(streamKey.status).toBe(200);
      const keyPayload = await streamKey.json();
      expect(keyPayload.streamKey).toBe('yt-key-1');
      expect(keyPayload.ingestUrl).toBe('rtmp://a.rtmp.youtube.com/live2/');

      const refresh = await fetch(`${baseUrl}/api/oauth/refresh`, {
        method: 'POST',
        headers: authed(token),
        body: JSON.stringify({ platform: 'youtube' }),
      });
      expect(refresh.status).toBe(200);
      const refreshed = await refresh.json();
      expect(Number.isFinite(new Date(refreshed.account.expiresAt).getTime())).toBe(true);

      const broadcast = await fetch(`${baseUrl}/api/destinations/youtube/prepare-broadcast`, {
        method: 'POST',
        headers: authed(token),
        body: JSON.stringify({ title: 'Test Stream', channelId: 'UC_TEST' }),
      });
      expect(broadcast.status).toBe(200);
      const broadcastPayload = await broadcast.json();
      expect(broadcastPayload.broadcastId).toBe('BC1');
      expect(broadcastPayload.streamId).toBe('STREAM1');
      expect(broadcastPayload.streamKey).toBe('yt-key-1');

      const revoke = await fetch(`${baseUrl}/api/oauth/revoke`, {
        method: 'POST',
        headers: authed(token),
        body: JSON.stringify({ platform: 'youtube' }),
      });
      expect(revoke.status).toBe(200);

      const after = await fetch(`${baseUrl}/api/oauth/platforms`, {
        headers: authed(token),
      });
      const afterPayload = await after.json();
      expect(afterPayload.platforms.youtube).toBeNull();
    } finally {
      restoreFetch();
      delete process.env.YOUTUBE_CLIENT_ID;
      delete process.env.YOUTUBE_CLIENT_SECRET;
    }
  });

  it('answers stream-key fetch for Facebook with the create-live pointer', async () => {
    const { token } = await signup('fb-pointer@example.com');
    const response = await fetch(`${baseUrl}/api/oauth/stream-key`, {
      method: 'POST',
      headers: authed(token),
      body: JSON.stringify({ platform: 'facebook' }),
    });
    expect(response.status).toBe(501);
    const payload = await response.json();
    expect(payload.message).toMatch(/create-live/);
  });

  it('requires a selected Page before creating a Facebook live destination', async () => {
    const { token } = await signup('fb-nopage@example.com');
    const response = await fetch(`${baseUrl}/api/destinations/facebook/create-live`, {
      method: 'POST',
      headers: authed(token),
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(400);
    const payload = await response.json();
    expect(payload.message).toBe('Select a managed Facebook Page to go live.');
  });

  it('lists Facebook Pages and creates a live video on one', async () => {
    const restoreFetch = installProviderStub(async (url, init) => {
      if (url.includes('/me/accounts')) {
        return jsonResponse(200, {
          data: [
            {
              id: '123456789',
              name: 'Test Page',
              fan_count: 12,
              picture: { data: { url: 'https://example.com/p.jpg' } },
            },
          ],
        });
      }
      if (url.includes('/123456789?fields=access_token')) {
        return jsonResponse(200, { access_token: 'page-token' });
      }
      if (url.includes('/123456789/live_videos')) {
        expect(JSON.parse(String(init?.body))).toMatchObject({ status: 'LIVE_NOW' });
        return jsonResponse(200, {
          id: 'LV1',
          secure_stream_url: 'rtmps://live-api-s.facebook.com:443/rtmp/fb-key-9',
        });
      }
      throw new Error(`Unexpected provider URL in Facebook stub: ${url}`);
    });
    try {
      const { token, uid } = await signup('fb-pages@example.com');
      await setConnectedPlatform(uid, 'facebook', {
        accountId: 'FBUSER1',
        accountName: 'FB User',
        accessToken: 'fb-user-token',
        expiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(),
      });

      const pages = await fetch(`${baseUrl}/api/destinations/facebook/pages`, {
        headers: authed(token),
      });
      expect(pages.status).toBe(200);
      const pagesPayload = await pages.json();
      expect(pagesPayload.pages).toEqual([
        { id: '123456789', name: 'Test Page', fanCount: 12, pictureUrl: 'https://example.com/p.jpg' },
      ]);

      const created = await fetch(`${baseUrl}/api/destinations/facebook/create-live`, {
        method: 'POST',
        headers: authed(token),
        body: JSON.stringify({ pageId: '123456789' }),
      });
      expect(created.status).toBe(200);
      const createdPayload = await created.json();
      expect(createdPayload.liveVideoId).toBe('LV1');
      expect(createdPayload.serverUrl).toBe('rtmps://live-api-s.facebook.com:443/rtmp');
      expect(createdPayload.streamKey).toBe('fb-key-9');
    } finally {
      restoreFetch();
    }
  });

  it('fetches a Twitch stream key for a connected account', async () => {
    process.env.TWITCH_CLIENT_ID = 'tw-client-id';
    process.env.TWITCH_CLIENT_SECRET = 'tw-client-secret';
    const restoreFetch = installProviderStub(async (url) => {
      if (url.includes('/helix/streams/key')) {
        return jsonResponse(200, { data: [{ stream_key: 'tw-key-1' }] });
      }
      throw new Error(`Unexpected provider URL in Twitch stub: ${url}`);
    });
    try {
      const { token, uid } = await signup('twitch@example.com');
      await setConnectedPlatform(uid, 'twitch', {
        accountId: 'TW123',
        accountName: 'TestStreamer',
        accessToken: 'tw-at',
        refreshToken: 'tw-rt',
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      });

      const response = await fetch(`${baseUrl}/api/destinations/twitch/stream-key`, {
        headers: authed(token),
      });
      expect(response.status).toBe(200);
      const payload = await response.json();
      expect(payload.streamKey).toBe('tw-key-1');
      expect(payload.serverUrl).toBe('rtmp://live.twitch.tv/app/');

      // Same key through the generic endpoint.
      const generic = await fetch(`${baseUrl}/api/oauth/stream-key`, {
        method: 'POST',
        headers: authed(token),
        body: JSON.stringify({ platform: 'twitch' }),
      });
      expect(generic.status).toBe(200);
      expect((await generic.json()).streamKey).toBe('tw-key-1');
    } finally {
      restoreFetch();
      delete process.env.TWITCH_CLIENT_ID;
      delete process.env.TWITCH_CLIENT_SECRET;
    }
  });

  it('preflights destinations from the server', async () => {
    const listener = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const ingestPort = (listener.address() as net.AddressInfo).port;
    try {
      const { token } = await signup('preflight@example.com');

      const unauthenticated = await fetch(`${baseUrl}/api/destinations/preflight`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ destinations: [] }),
      });
      expect(unauthenticated.status).toBe(401);

      const empty = await fetch(`${baseUrl}/api/destinations/preflight`, {
        method: 'POST',
        headers: authed(token),
        body: JSON.stringify({ destinations: [] }),
      });
      expect(empty.status).toBe(400);

      const response = await fetch(`${baseUrl}/api/destinations/preflight`, {
        method: 'POST',
        headers: authed(token),
        body: JSON.stringify({
          destinations: [
            {
              id: 'good',
              platform: 'YouTube',
              serverUrl: `rtmp://127.0.0.1:${ingestPort}/live/`,
              streamKey: 'key-1',
            },
            { id: 'bad', platform: 'Twitch', serverUrl: 'rtmp://live.twitch.tv/app/', streamKey: '' },
          ],
        }),
      });
      expect(response.status).toBe(200);
      const payload = await response.json();
      expect(payload.ready).toBe(false);
      expect(payload.results).toHaveLength(2);
      expect(payload.results[0].ready).toBe(true);
      expect(payload.results[1].ready).toBe(false);
    } finally {
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
  });
});
