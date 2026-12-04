/**
 * Persistent local media store (IndexedDB).
 *
 * Assembly Bible Phase 2, item 7 — the storage plumbing the PWA needs.
 * This is NOT the full media library (item 10 owns that UI and its
 * organisation); this module is the durable blob layer it will build on:
 * media a director saves locally survives a browser kill, an Android
 * suspend, and an offline stretch, because it lives in IndexedDB next to
 * the scene snapshots (`services/sceneAutosave.ts`), not in the HTTP
 * cache the service worker may evict.
 *
 * Database: `chatscream_media`, store `media`, keyed by caller-supplied
 * id. Blobs are stored as `ArrayBuffer` (via `blob.arrayBuffer()`), not
 * as `Blob` objects: ArrayBuffer survives IndexedDB structured clone in
 * every engine, and it is also what the jsdom test double
 * (fake-indexeddb) clones faithfully — a raw Blob round-trips as an
 * empty object there. Callers always get a real `Blob` back.
 * All functions are best-effort and never throw: a failed write must
 * not take the Studio down. Callers check the returned boolean / null.
 */

const DB_NAME = 'chatscream_media';
const STORE_NAME = 'media';

export interface MediaRecord {
  id: string;
  /** Original file name, for display in the future library UI. */
  name: string;
  /** MIME type, e.g. `video/webm` for a local recording. */
  type: string;
  size: number;
  blob: Blob;
  createdAt: string;
  updatedAt: string;
}

/** What is actually persisted in IndexedDB (see the module header). */
interface StoredMediaRecord {
  id: string;
  name: string;
  type: string;
  size: number;
  data: ArrayBuffer;
  createdAt: string;
  updatedAt: string;
}

export interface MediaMeta {
  id: string;
  name: string;
  type: string;
  size: number;
  createdAt: string;
  updatedAt: string;
}

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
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

/**
 * Blob → ArrayBuffer. `Blob.arrayBuffer()` is the fast path; the
 * FileReader fallback covers older Android WebViews and jsdom (whose
 * Blob has no `arrayBuffer` at all).
 */
const blobToArrayBuffer = (blob: Blob): Promise<ArrayBuffer> => {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsArrayBuffer(blob);
  });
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

/** Save (or overwrite) a media blob. Returns false instead of throwing. */
export const saveMedia = async (input: {
  id: string;
  name: string;
  blob: Blob;
}): Promise<boolean> => {
  try {
    const now = new Date().toISOString();
    const existing = (await run('readonly', (store) => store.get(input.id)).catch(
      () => null,
    )) as StoredMediaRecord | null;
    const data = await blobToArrayBuffer(input.blob);
    const record: StoredMediaRecord = {
      id: input.id,
      name: input.name,
      type: input.blob.type,
      size: input.blob.size,
      data,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await run('readwrite', (store) => store.put(record));
    return true;
  } catch (err) {
    console.warn('[mediaStore] Failed to save media:', err);
    return false;
  }
};

/** Read a media blob by id, or null when missing / unreadable. */
export const getMedia = async (id: string): Promise<MediaRecord | null> => {
  try {
    const record = (await run('readonly', (store) => store.get(id))) as
      | Partial<StoredMediaRecord>
      | undefined;
    if (!record || typeof record !== 'object') return null;
    // Duck-type the buffer: fake-indexeddb (tests) clones into its own
    // realm, so `instanceof ArrayBuffer` is false for a genuine buffer.
    const data = record.data as unknown;
    let buffer: ArrayBuffer | null = null;
    if (data instanceof ArrayBuffer) {
      buffer = data;
    } else if (ArrayBuffer.isView(data)) {
      buffer = (data as ArrayBufferView).buffer as ArrayBuffer;
    } else if (
      data &&
      typeof data === 'object' &&
      typeof (data as { byteLength?: unknown }).byteLength === 'number'
    ) {
      buffer = data as ArrayBuffer;
    }
    if (!buffer) return null;
    return {
      id: record.id ?? id,
      name: record.name ?? id,
      type: record.type ?? '',
      size: record.size ?? buffer.byteLength,
      blob: new Blob([buffer], { type: record.type ?? '' }),
      createdAt: record.createdAt ?? '',
      updatedAt: record.updatedAt ?? '',
    };
  } catch (err) {
    console.warn('[mediaStore] Failed to read media:', err);
    return null;
  }
};

/** List metadata for all stored media (no blobs — cheap to render). */
export const listMedia = async (): Promise<MediaMeta[]> => {
  try {
    const records = await run('readonly', (store) => store.getAll());
    if (!Array.isArray(records)) return [];
    return (records as Partial<StoredMediaRecord>[])
      .filter((r) => r && typeof r.id === 'string')
      .map((r) => ({
        id: r.id as string,
        name: r.name ?? (r.id as string),
        type: r.type ?? '',
        size: r.size ?? 0,
        createdAt: r.createdAt ?? '',
        updatedAt: r.updatedAt ?? '',
      }))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  } catch (err) {
    console.warn('[mediaStore] Failed to list media:', err);
    return [];
  }
};

/** Delete one media item. Returns false instead of throwing. */
export const deleteMedia = async (id: string): Promise<boolean> => {
  try {
    await run('readwrite', (store) => store.delete(id));
    return true;
  } catch (err) {
    console.warn('[mediaStore] Failed to delete media:', err);
    return false;
  }
};

/** Total bytes held by the media store (for quota UI in item 10). */
export const getMediaBytesUsed = async (): Promise<number> => {
  const items = await listMedia();
  return items.reduce((sum, item) => sum + (item.size || 0), 0);
};
