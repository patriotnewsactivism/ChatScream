// ChatScream Service Worker v1 — production PWA worker.
//
// Replaces the old v3 "nuclear unregister" stub. This worker provides:
//  - Versioned app-shell caching (offline studio + saved projects)
//  - Safe updates: a new worker NEVER activates itself or reloads a
//    client. It waits until the app sends { type: 'SKIP_WAITING' } —
//    which only happens on director confirmation while NOT live.
//  - Offline navigation fallback to the cached shell, then offline.html.
//  - No caching of /api/*, WebSockets, POSTs, or cross-origin requests.
//
// Cache version + fetch rules are mirrored in `services/pwa.ts` (the
// single source of truth for the TS side). Bump PWA_CACHE_VERSION in
// BOTH files when the cached shell changes incompatibly.

const CACHE_VERSION = 'v1';
const SHELL_CACHE = `chatscream-shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `chatscream-runtime-${CACHE_VERSION}`;
const CURRENT_CACHES = [SHELL_CACHE, RUNTIME_CACHE];

// App shell: enough to boot the studio offline. Saved scene projects live
// in localStorage + IndexedDB (see services/sceneAutosave.ts), so once the
// shell loads offline, the director's projects are already there.
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/offline.html',
  '/manifest.json',
  '/icons/icon-192x192.png',
  '/icons/icon-512x512.png',
  '/icons/icon-96x96.png',
];

self.addEventListener('install', (event) => {
  // Precache the shell, but do NOT skipWaiting: the new worker stays in
  // "waiting" until the app explicitly applies it (never mid-broadcast).
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch((err) => {
        // A failed precache must not wedge installs; runtime caching
        // still fills the shell on the next online visit.
        console.warn('[sw] Shell precache failed:', err);
      }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Delete only our own stale caches; never touch foreign ones.
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith('chatscream-') && !CURRENT_CACHES.includes(name))
          .map((name) => caches.delete(name)),
      );
      // Take control of open pages so the NEXT navigation is served from
      // this worker. No reload is forced — clients keep running as-is.
      await self.clients.claim();
    })(),
  );
});

// Director-confirmed update only. The app sends this after the director
// taps "Update now" while not live; `services/pwa.ts` enforces the gate.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isCacheableRequest(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return false;
  return true;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!isCacheableRequest(request)) return; // passthrough: API, WS, POST, cross-origin

  const url = new URL(request.url);

  // Navigations: network-first so the director always gets the newest
  // shell when online; cached shell (then offline.html) when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const network = await fetch(request);
          // Keep the shell fresh in the background for the next offline visit.
          const cache = await caches.open(SHELL_CACHE);
          cache.put('/index.html', network.clone()).catch(() => {});
          return network;
        } catch {
          const cached =
            (await caches.match(request, { ignoreSearch: true })) ||
            (await caches.match('/index.html')) ||
            (await caches.match('/offline.html'));
          if (cached) return cached;
          return new Response('ChatScream is offline and the app shell is not cached yet.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain' },
          });
        }
      })(),
    );
    return;
  }

  // Hashed static assets + icons: cache-first (Vite content-hashes the
  // filenames, so a cached copy cannot be stale).
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        const network = await fetch(request);
        if (network.ok) {
          const cache = await caches.open(RUNTIME_CACHE);
          cache.put(request, network.clone()).catch(() => {});
        }
        return network;
      })(),
    );
    return;
  }

  // Manifest / worker itself: network-first, cached fallback.
  if (url.pathname === '/manifest.json' || url.pathname === '/sw.js') {
    event.respondWith(
      (async () => {
        try {
          const network = await fetch(request);
          if (network.ok) {
            const cache = await caches.open(SHELL_CACHE);
            cache.put(request, network.clone()).catch(() => {});
          }
          return network;
        } catch {
          const cached = await caches.match(request);
          if (cached) return cached;
          throw new Error('offline');
        }
      })(),
    );
    return;
  }

  // Everything else same-origin GET: passthrough, no surprise caching.
});
