/**
 * PWA shell: service-worker registration, update lifecycle, and the pure
 * rules the worker itself enforces.
 *
 * Assembly Bible Phase 2, item 7 — complete the PWA implementation.
 *
 * Update policy (the safety rule that matters most here):
 * - A new service worker NEVER forces a reload and NEVER takes over while
 *   a broadcast is live. An update is detected, the director is told, and
 *   it applies only on the next clean start or when the director taps
 *   "Update now" in the banner while NOT live. `setBroadcastLive()` is
 *   wired to `appState.isStreaming` in App.tsx; the banner hides while
 *   live and `applyServiceWorkerUpdate()` refuses while live.
 *
 * The service worker itself lives in `public/sw.js` (plain JS — Vite does
 * not bundle `public/`). The version constant and the fetch-classification
 * rules below are the single source of truth; `public/sw.js` mirrors them
 * and says so in its header. Bump `PWA_CACHE_VERSION` in BOTH files when
 * the cached shell changes incompatibly.
 */

export const PWA_CACHE_VERSION = 'v1';

export const SHELL_CACHE_NAME = `chatscream-shell-${PWA_CACHE_VERSION}`;
export const RUNTIME_CACHE_NAME = `chatscream-runtime-${PWA_CACHE_VERSION}`;

/** Every cache name the current service worker owns. */
export const currentCacheNames = (): string[] => [SHELL_CACHE_NAME, RUNTIME_CACHE_NAME];

/** True when `name` is a ChatScream cache from the current version. */
export const isCurrentCacheName = (name: string): boolean => currentCacheNames().includes(name);

/**
 * ChatScream caches a previous version owns that an activate step may
 * delete. Foreign caches are never touched.
 */
export const staleCacheNames = (names: readonly string[]): string[] =>
  names.filter((n) => n.startsWith('chatscream-') && !isCurrentCacheName(n));

export type FetchStrategy = 'navigation' | 'static-asset' | 'fresh' | 'passthrough';

/**
 * Pure fetch-classification rule, mirrored in `public/sw.js`.
 *
 * - Non-GET, cross-origin, `/api/*`, and WebSocket upgrades: passthrough,
 *   never cached (API responses and live sockets must never go stale).
 * - Navigations: network-first with the cached app shell as the offline
 *   fallback, so saved projects (localStorage + IndexedDB) stay reachable
 *   with no connection.
 * - Same-origin hashed `/assets/*` and `/icons/*`: cache-first; Vite
 *   content-hashes the filenames, so a cached copy cannot be stale.
 * - Manifest / service worker: network-first ("fresh"), cached fallback.
 * - Everything else same-origin GET: passthrough (no surprise caching).
 */
export const classifyFetchRequest = (input: {
  url: string;
  method: string;
  mode?: string;
  origin: string;
}): FetchStrategy => {
  const { url, method, mode, origin } = input;
  if (method !== 'GET') return 'passthrough';
  let parsed: URL;
  try {
    parsed = new URL(url, origin);
  } catch {
    return 'passthrough';
  }
  if (parsed.origin !== origin) return 'passthrough';
  if (parsed.pathname.startsWith('/api/')) return 'passthrough';
  if (mode === 'navigate') return 'navigation';
  if (parsed.pathname.startsWith('/assets/') || parsed.pathname.startsWith('/icons/')) {
    return 'static-asset';
  }
  if (parsed.pathname === '/manifest.json' || parsed.pathname === '/sw.js') return 'fresh';
  return 'passthrough';
};

/** The client message that tells a waiting worker it may activate. */
export const SKIP_WAITING_MESSAGE = 'SKIP_WAITING' as const;

/**
 * Update gate: an update may apply only when one is waiting AND no
 * broadcast is live. Callers check this before `applyServiceWorkerUpdate()`.
 */
export const shouldApplyUpdateNow = (input: {
  updateAvailable: boolean;
  broadcastLive: boolean;
}): boolean => input.updateAvailable && !input.broadcastLive;

// ── Broadcast-live flag ──────────────────────────────────────────────────
// The app (App.tsx) reports live state here so registration/update code
// and the update banner share one source of truth. Defaults to false.

let broadcastLive = false;
const broadcastLiveListeners = new Set<(live: boolean) => void>();

export const setBroadcastLive = (live: boolean): void => {
  if (broadcastLive === live) return;
  broadcastLive = live;
  broadcastLiveListeners.forEach((listener) => listener(live));
};

export const isBroadcastLive = (): boolean => broadcastLive;

/** Subscribe to broadcast-live changes (the update banner uses this). */
export const subscribeBroadcastLive = (listener: (live: boolean) => void): (() => void) => {
  broadcastLiveListeners.add(listener);
  return () => {
    broadcastLiveListeners.delete(listener);
  };
};

// ── Registration ─────────────────────────────────────────────────────────

export interface ServiceWorkerRegistrationOptions {
  /** Called when a waiting worker is ready to install (never auto-applied). */
  onUpdateAvailable?: () => void;
  /** Called when the worker first takes control (offline shell ready). */
  onReady?: () => void;
  /**
   * Test seam: in production registration is skipped outside a production
   * build (Vite dev serves unhashed chunks a worker would pin stale).
   * Pass `true` in tests / non-prod previews to register anyway.
   */
  force?: boolean;
  /** Test seam for `navigator.serviceWorker`. Defaults to the real one. */
  serviceWorkerContainer?: ServiceWorkerContainer | undefined;
}

let activeRegistration: ServiceWorkerRegistration | null = null;
let waitingWorker: ServiceWorker | null = null;

/**
 * Register `/sw.js` and watch for updates. Returns a cleanup function.
 * Never reloads the page and never calls `skipWaiting` itself — that only
 * happens via `applyServiceWorkerUpdate()` after director confirmation.
 */
export const registerServiceWorker = (
  options: ServiceWorkerRegistrationOptions = {},
): (() => void) => {
  const noop = () => {};
  if (typeof window === 'undefined') return noop;
  const isProd = (() => {
    try {
      return import.meta.env.PROD === true;
    } catch {
      return false;
    }
  })();
  if (!options.force && !isProd) return noop;
  const container = options.serviceWorkerContainer ?? navigator.serviceWorker;
  if (!container) return noop;

  let cancelled = false;

  const watchForUpdate = (registration: ServiceWorkerRegistration) => {
    const onUpdateFound = () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (cancelled) return;
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          waitingWorker = installing;
          options.onUpdateAvailable?.();
        }
      });
    };
    registration.addEventListener('updatefound', onUpdateFound);
  };

  container
    .register('/sw.js', { scope: '/' })
    .then((registration) => {
      if (cancelled) return;
      activeRegistration = registration;
      if (registration.waiting) {
        waitingWorker = registration.waiting;
        options.onUpdateAvailable?.();
      } else {
        watchForUpdate(registration);
      }
      options.onReady?.();
    })
    .catch((err) => {
      console.warn('[pwa] Service worker registration failed:', err);
    });

  // A new controller means the waiting worker activated (only ever after
  // an explicit apply). Reload once — but never mid-broadcast.
  const onControllerChange = () => {
    if (cancelled || isBroadcastLive()) return;
    window.location.reload();
  };
  container.addEventListener('controllerchange', onControllerChange);

  return () => {
    cancelled = true;
    container.removeEventListener('controllerchange', onControllerChange);
  };
};

/**
 * Apply a waiting update: tell the worker to activate, then reload on the
 * resulting `controllerchange`. Refuses while a broadcast is live and
 * returns false in that case (or when no update is waiting).
 */
export const applyServiceWorkerUpdate = async (): Promise<boolean> => {
  if (isBroadcastLive()) return false;
  const worker = waitingWorker ?? activeRegistration?.waiting ?? null;
  if (!worker) return false;
  try {
    worker.postMessage({ type: SKIP_WAITING_MESSAGE });
    return true;
  } catch (err) {
    console.warn('[pwa] Failed to apply service worker update:', err);
    return false;
  }
};

/** True when a waiting worker is available to apply. Test seam. */
export const hasWaitingUpdate = (): boolean =>
  Boolean(waitingWorker ?? activeRegistration?.waiting);

// ── Persistent storage ───────────────────────────────────────────────────
// IndexedDB/localStorage survive a browser kill; the storage manager may
// still evict them under pressure. Requesting persistence (Android honors
// it for installed PWAs) makes eviction far less likely.

export const requestPersistentStorage = async (): Promise<boolean> => {
  try {
    if (!navigator.storage?.persist) return false;
    return await navigator.storage.persist();
  } catch (err) {
    console.warn('[pwa] Failed to request persistent storage:', err);
    return false;
  }
};

export interface StorageEstimate {
  quotaBytes: number | null;
  usageBytes: number | null;
  usagePercent: number | null;
  persisted: boolean;
}

export const getStorageEstimate = async (): Promise<StorageEstimate> => {
  const estimate: StorageEstimate = {
    quotaBytes: null,
    usageBytes: null,
    usagePercent: null,
    persisted: false,
  };
  try {
    if (navigator.storage?.estimate) {
      const { quota, usage } = await navigator.storage.estimate();
      estimate.quotaBytes = quota ?? null;
      estimate.usageBytes = usage ?? null;
      if (quota && usage != null && quota > 0) {
        estimate.usagePercent = Math.round((usage / quota) * 1000) / 10;
      }
    }
    if (navigator.storage?.persisted) {
      estimate.persisted = await navigator.storage.persisted();
    }
  } catch (err) {
    console.warn('[pwa] Failed to estimate storage:', err);
  }
  return estimate;
};
