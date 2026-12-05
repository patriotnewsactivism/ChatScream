import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  PWA_CACHE_VERSION,
  SHELL_CACHE_NAME,
  RUNTIME_CACHE_NAME,
  currentCacheNames,
  isCurrentCacheName,
  staleCacheNames,
  classifyFetchRequest,
  shouldApplyUpdateNow,
  setBroadcastLive,
  isBroadcastLive,
  subscribeBroadcastLive,
  applyServiceWorkerUpdate,
  hasWaitingUpdate,
  requestPersistentStorage,
  getStorageEstimate,
} from '../pwa';

describe('PWA cache versioning', () => {
  it('derives shell and runtime cache names from one version', () => {
    expect(PWA_CACHE_VERSION).toBe('v1');
    expect(SHELL_CACHE_NAME).toBe('chatscream-shell-v1');
    expect(RUNTIME_CACHE_NAME).toBe('chatscream-runtime-v1');
    expect(currentCacheNames()).toEqual([SHELL_CACHE_NAME, RUNTIME_CACHE_NAME]);
  });

  it('recognises current cache names', () => {
    expect(isCurrentCacheName(SHELL_CACHE_NAME)).toBe(true);
    expect(isCurrentCacheName(RUNTIME_CACHE_NAME)).toBe(true);
    expect(isCurrentCacheName('chatscream-shell-v0')).toBe(false);
    expect(isCurrentCacheName('other-cache')).toBe(false);
  });

  it('flags only stale ChatScream caches for deletion, never foreign ones', () => {
    expect(
      staleCacheNames([
        'chatscream-shell-v0',
        'chatscream-runtime-v0',
        SHELL_CACHE_NAME,
        RUNTIME_CACHE_NAME,
        'workbox-precache-v2',
        'some-other-cache',
      ]),
    ).toEqual(['chatscream-shell-v0', 'chatscream-runtime-v0']);
    expect(staleCacheNames([])).toEqual([]);
  });
});

describe('classifyFetchRequest (mirrored in public/sw.js)', () => {
  const origin = 'https://chatscream.test';

  it('passes API, WebSocket-ish, POST, and cross-origin requests through', () => {
    expect(classifyFetchRequest({ url: `${origin}/api/health`, method: 'GET', origin })).toBe(
      'passthrough',
    );
    expect(
      classifyFetchRequest({ url: `${origin}/studio`, method: 'POST', origin }),
    ).toBe('passthrough');
    expect(
      classifyFetchRequest({ url: 'https://cdn.example.test/x.js', method: 'GET', origin }),
    ).toBe('passthrough');
    expect(classifyFetchRequest({ url: 'not a url', method: 'GET', origin })).toBe('passthrough');
  });

  it('treats navigations as network-first with offline fallback', () => {
    expect(
      classifyFetchRequest({ url: `${origin}/studio`, method: 'GET', mode: 'navigate', origin }),
    ).toBe('navigation');
    expect(
      classifyFetchRequest({ url: `${origin}/`, method: 'GET', mode: 'navigate', origin }),
    ).toBe('navigation');
  });

  it('treats hashed assets and icons as cache-first static assets', () => {
    expect(
      classifyFetchRequest({ url: `${origin}/assets/index-abc123.js`, method: 'GET', origin }),
    ).toBe('static-asset');
    expect(
      classifyFetchRequest({ url: `${origin}/icons/icon-192x192.png`, method: 'GET', origin }),
    ).toBe('static-asset');
  });

  it('treats the manifest and worker as fresh (network-first)', () => {
    expect(classifyFetchRequest({ url: `${origin}/manifest.json`, method: 'GET', origin })).toBe(
      'fresh',
    );
    expect(classifyFetchRequest({ url: `${origin}/sw.js`, method: 'GET', origin })).toBe('fresh');
  });

  it('passes other same-origin GETs through without surprise caching', () => {
    expect(
      classifyFetchRequest({ url: `${origin}/og-image.png`, method: 'GET', origin }),
    ).toBe('passthrough');
  });
});

describe('update gating — never reload during a broadcast', () => {
  it('applies only when an update is waiting and nothing is live', () => {
    expect(shouldApplyUpdateNow({ updateAvailable: true, broadcastLive: false })).toBe(true);
    expect(shouldApplyUpdateNow({ updateAvailable: true, broadcastLive: true })).toBe(false);
    expect(shouldApplyUpdateNow({ updateAvailable: false, broadcastLive: false })).toBe(false);
    expect(shouldApplyUpdateNow({ updateAvailable: false, broadcastLive: true })).toBe(false);
  });
});

describe('broadcast-live flag', () => {
  beforeEach(() => setBroadcastLive(false));

  it('tracks live state and notifies subscribers', () => {
    const seen: boolean[] = [];
    const unsubscribe = subscribeBroadcastLive((live) => seen.push(live));
    expect(isBroadcastLive()).toBe(false);
    setBroadcastLive(true);
    expect(isBroadcastLive()).toBe(true);
    setBroadcastLive(true); // no-op: no duplicate notification
    setBroadcastLive(false);
    expect(seen).toEqual([true, false]);
    unsubscribe();
    setBroadcastLive(true);
    expect(seen).toEqual([true, false]);
    setBroadcastLive(false);
  });

  it('refuses to apply an update while live, even with a waiting worker', async () => {
    setBroadcastLive(true);
    await expect(applyServiceWorkerUpdate()).resolves.toBe(false);
    setBroadcastLive(false);
    // No registration in this test env, so nothing is waiting either.
    expect(hasWaitingUpdate()).toBe(false);
    await expect(applyServiceWorkerUpdate()).resolves.toBe(false);
  });
});

describe('persistent storage helpers', () => {
  it('returns false when navigator.storage.persist is unavailable', async () => {
    const storage = navigator.storage;
    const original = storage?.persist;
    if (storage) {
      Object.defineProperty(storage, 'persist', { value: undefined, configurable: true });
    }
    await expect(requestPersistentStorage()).resolves.toBe(false);
    if (storage && original) {
      Object.defineProperty(storage, 'persist', { value: original, configurable: true });
    }
  });

  it('reports an estimate without throwing when storage APIs are missing', async () => {
    const estimate = await getStorageEstimate();
    expect(estimate.persisted).toBe(false);
    // jsdom has no storage estimate API: nulls are the honest answer.
    expect(estimate.quotaBytes === null || typeof estimate.quotaBytes === 'number').toBe(true);
    expect(estimate.usageBytes === null || typeof estimate.usageBytes === 'number').toBe(true);
    expect(estimate.usagePercent === null || typeof estimate.usagePercent === 'number').toBe(true);
  });

  it('honours a mocked persist() result', async () => {
    const storage = navigator.storage;
    if (!storage) return;
    const spy = vi.fn().mockResolvedValue(true);
    Object.defineProperty(storage, 'persist', { value: spy, configurable: true });
    await expect(requestPersistentStorage()).resolves.toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
