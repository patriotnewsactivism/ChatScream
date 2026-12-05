/**
 * Broadcast-session resume persistence.
 *
 * Assembly Bible Phase 2, item 7 — recovery when Android suspends or
 * terminates the browser.
 *
 * The studio already kept the last broadcast session id in
 * `sessionStorage`, which survives a tab reload but NOT a browser kill:
 * Android routinely terminates a backgrounded browser, and on the next
 * launch the director lost the "Reconnect" button. This module mirrors
 * the id into `localStorage` with a timestamp so a killed browser can
 * still offer the rejoin — but only while the session could plausibly
 * still be live (12 hours). A stale id is dropped, never offered, and a
 * failed rejoin clears both copies (the existing App.tsx behaviour).
 *
 * The storage objects are injectable so tests run without a DOM.
 */

export const RESUME_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const SESSION_KEY = 'chatscream:lastBroadcastSession';

interface StoredResumeSession {
  sessionId: string;
  savedAt: number;
}

export interface ResumeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const safeStorage = (storage: Storage | undefined | null): ResumeStorage | null => {
  if (!storage) return null;
  return {
    getItem: (key) => {
      try {
        return storage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (key, value) => {
      try {
        storage.setItem(key, value);
      } catch {
        // Quota / private mode: the sessionStorage copy still exists.
      }
    },
    removeItem: (key) => {
      try {
        storage.removeItem(key);
      } catch {
        // Ignore.
      }
    },
  };
};

/** Persist a live broadcast session id to both storages. */
export const saveResumeSession = (
  sessionId: string,
  storages: { session?: Storage | null; local?: Storage | null } = {},
): void => {
  const session = safeStorage(storages.session ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null));
  const local = safeStorage(storages.local ?? (typeof localStorage !== 'undefined' ? localStorage : null));
  session?.setItem(SESSION_KEY, sessionId);
  local?.setItem(
    SESSION_KEY,
    JSON.stringify({ sessionId, savedAt: Date.now() } satisfies StoredResumeSession),
  );
};

/**
 * Load the resume session id: sessionStorage first (the live tab's own
 * copy), then the localStorage mirror when it is still within TTL.
 * Returns null when there is nothing resumable. A stale or corrupt
 * mirror is removed as a side effect.
 */
export const loadResumeSession = (
  storages: { session?: Storage | null; local?: Storage | null } = {},
  now: number = Date.now(),
): string | null => {
  const session = safeStorage(storages.session ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null));
  const local = safeStorage(storages.local ?? (typeof localStorage !== 'undefined' ? localStorage : null));
  const fromSession = session?.getItem(SESSION_KEY);
  if (fromSession) return fromSession;
  const raw = local?.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredResumeSession>;
    if (typeof parsed.sessionId !== 'string' || typeof parsed.savedAt !== 'number') {
      local?.removeItem(SESSION_KEY);
      return null;
    }
    if (now - parsed.savedAt > RESUME_SESSION_TTL_MS) {
      local?.removeItem(SESSION_KEY);
      return null;
    }
    return parsed.sessionId;
  } catch {
    local?.removeItem(SESSION_KEY);
    return null;
  }
};

/** Clear the resume session id from both storages. */
export const clearResumeSession = (
  storages: { session?: Storage | null; local?: Storage | null } = {},
): void => {
  const session = safeStorage(storages.session ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null));
  const local = safeStorage(storages.local ?? (typeof localStorage !== 'undefined' ? localStorage : null));
  session?.removeItem(SESSION_KEY);
  local?.removeItem(SESSION_KEY);
};
