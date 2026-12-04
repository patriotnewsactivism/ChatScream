import type { Scene } from '../types';

/**
 * IndexedDB autosave mirror for the scene library.
 *
 * localStorage (`chatscream.scenes.v1`, owned by hooks/useScenes.ts) stays
 * the authoritative, synchronously-read store — that contract is unchanged.
 * This module mirrors every saved layout into IndexedDB so a crash that
 * leaves localStorage empty or corrupt can still be recovered from, and so
 * layouts larger than the localStorage quota have a second copy. Writes are
 * best-effort and never throw: a failed mirror must not take the Studio
 * down. Reads return null when there is nothing usable stored.
 *
 * Follows the open-pattern already used by hooks/useLocalRecording.ts.
 * Database: `chatscream_scenes`, store `snapshots`, key `v1`.
 */
const DB_NAME = 'chatscream_scenes';
const STORE_NAME = 'snapshots';
const SNAPSHOT_KEY = 'v1';

export interface SceneSnapshot {
  scenes: Scene[];
  activeSceneId: string | null;
  savedAt: string;
}

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

let dbPromise: Promise<IDBDatabase> | null = null;
const getDb = (): Promise<IDBDatabase> => {
  if (!dbPromise) {
    dbPromise = openDb().catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
};

const run = <T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
  getDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, mode);
        const req = fn(tx.objectStore(STORE_NAME));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        tx.onabort = () => reject(tx.error);
      }),
  );

/** Mirror a layout snapshot into IndexedDB. Never rejects. */
export const saveSceneSnapshot = async (snapshot: SceneSnapshot): Promise<void> => {
  try {
    await run('readwrite', (store) => store.put(snapshot, SNAPSHOT_KEY));
  } catch (err) {
    console.warn('[sceneAutosave] Failed to mirror scenes to IndexedDB:', err);
  }
};

/** Read the mirrored snapshot, or null when there is none / it is unusable. */
export const loadSceneSnapshot = async (): Promise<SceneSnapshot | null> => {
  try {
    const snapshot = await run('readonly', (store) => store.get(SNAPSHOT_KEY));
    if (!snapshot || typeof snapshot !== 'object') return null;
    const s = snapshot as Partial<SceneSnapshot>;
    if (!Array.isArray(s.scenes)) return null;
    return { scenes: s.scenes, activeSceneId: s.activeSceneId ?? null, savedAt: s.savedAt ?? '' };
  } catch (err) {
    console.warn('[sceneAutosave] Failed to read scenes from IndexedDB:', err);
    return null;
  }
};

/** Delete the mirrored snapshot. Never rejects. */
export const clearSceneSnapshot = async (): Promise<void> => {
  try {
    await run('readwrite', (store) => store.delete(SNAPSHOT_KEY));
  } catch (err) {
    console.warn('[sceneAutosave] Failed to clear IndexedDB scene snapshot:', err);
  }
};
