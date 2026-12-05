/**
 * Persistent local media store (IndexedDB).
 *
 * Assembly Bible Phase 2, item 7 — the storage plumbing the PWA needs.
 * Phase 3, item 10 — the permanent media library builds on it: folders,
 * playlists, per-asset library metadata (hash, thumbnail, trim, loop,
 * speed, proxy, tags, productions, cloud URL) live in the same records,
 * so a director's library survives a browser kill, an Android suspend,
 * and an offline stretch, because it lives in IndexedDB next to the
 * scene snapshots (`services/sceneAutosave.ts`), not in the HTTP cache
 * the service worker may evict.
 *
 * Database: `chatscream_media`, stores `media` (keyed by id),
 * `folders` (keyed by id) and `playlists` (keyed by id).
 * Blobs are stored as `ArrayBuffer` (via `blob.arrayBuffer()`), not
 * as `Blob` objects: ArrayBuffer survives IndexedDB structured clone in
 * every engine, and it is also what the jsdom test double
 * (fake-indexeddb) clones faithfully — a raw Blob round-trips as an
 * empty object there. Callers always get a real `Blob` back.
 * All functions are best-effort and never throw: a failed write must
 * not take the Studio down. Callers check the returned boolean / null.
 */

const DB_NAME = 'chatscream_media';
const DB_VERSION = 2;
const STORE_NAME = 'media';
const FOLDER_STORE = 'folders';
const PLAYLIST_STORE = 'playlists';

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

/** Library organisation fields (Phase 3, item 10). All optional in storage. */
export interface LibraryFields {
  /** Folder this item lives in, or null for unsorted. */
  folderId: string | null;
  /** Content hash (SHA-256 hex, or the FNV-1a fallback) for duplicate detection. */
  hash: string | null;
  /** Duration in seconds, when probed. */
  duration: number | null;
  /** Pixel dimensions for image / video, when probed. */
  width: number | null;
  height: number | null;
  /** Small data-URL thumbnail (video frame / downscaled image). */
  thumbnail: string | null;
  /** Playback trim window in seconds. */
  trimStart: number;
  trimEnd: number | null;
  loop: boolean;
  playbackRate: number;
  /** True when a lower-resolution proxy blob is stored alongside. */
  hasProxy: boolean;
  proxyType: string | null;
  tags: string[];
  /** Production labels this asset is reused across. */
  productions: string[];
  /** Remote URL when the item was synced to optional cloud storage. */
  cloudUrl: string | null;
  source: 'local' | 'cloud' | 'recording';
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
  folderId?: string | null;
  hash?: string | null;
  duration?: number | null;
  width?: number | null;
  height?: number | null;
  thumbnail?: string | null;
  trimStart?: number;
  trimEnd?: number | null;
  loop?: boolean;
  playbackRate?: number;
  proxyType?: string | null;
  proxyData?: ArrayBuffer;
  tags?: string[];
  productions?: string[];
  cloudUrl?: string | null;
  source?: 'local' | 'cloud' | 'recording';
}

export interface MediaMeta {
  id: string;
  name: string;
  type: string;
  size: number;
  createdAt: string;
  updatedAt: string;
  /** Library fields, present when the item was saved through the library. */
  folderId?: string | null;
  hash?: string | null;
  duration?: number | null;
  width?: number | null;
  height?: number | null;
  thumbnail?: string | null;
  trimStart?: number;
  trimEnd?: number | null;
  loop?: boolean;
  playbackRate?: number;
  hasProxy?: boolean;
  proxyType?: string | null;
  tags?: string[];
  productions?: string[];
  cloudUrl?: string | null;
  source?: 'local' | 'cloud' | 'recording';
}

/** Full library metadata for one item (no blob — cheap to render). */
export interface LibraryItemMeta extends MediaMeta {
  folderId: string | null;
  hash: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  thumbnail: string | null;
  trimStart: number;
  trimEnd: number | null;
  loop: boolean;
  playbackRate: number;
  hasProxy: boolean;
  proxyType: string | null;
  tags: string[];
  productions: string[];
  cloudUrl: string | null;
  source: 'local' | 'cloud' | 'recording';
}

/** A library item with its blob (and proxy blob when stored). */
export interface LibraryItem extends LibraryItemMeta {
  blob: Blob;
  proxy: Blob | null;
}

export interface MediaFolder {
  id: string;
  name: string;
  createdAt: string;
}

export interface Playlist {
  id: string;
  name: string;
  /** Library item ids, in play order. */
  itemIds: string[];
  createdAt: string;
  updatedAt: string;
}

export const DEFAULT_LIBRARY_FIELDS: LibraryFields = {
  folderId: null,
  hash: null,
  duration: null,
  width: null,
  height: null,
  thumbnail: null,
  trimStart: 0,
  trimEnd: null,
  loop: false,
  playbackRate: 1,
  hasProxy: false,
  proxyType: null,
  tags: [],
  productions: [],
  cloudUrl: null,
  source: 'local',
};

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(FOLDER_STORE)) {
        db.createObjectStore(FOLDER_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(PLAYLIST_STORE)) {
        db.createObjectStore(PLAYLIST_STORE, { keyPath: 'id' });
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

/** Duck-type an IndexedDB round-tripped buffer back into an ArrayBuffer. */
const toArrayBuffer = (data: unknown): ArrayBuffer | null => {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) return (data as ArrayBufferView).buffer as ArrayBuffer;
  if (
    data &&
    typeof data === 'object' &&
    typeof (data as { byteLength?: unknown }).byteLength === 'number'
  ) {
    return data as ArrayBuffer;
  }
  return null;
};

const runOn = <T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> =>
  getDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const req = fn(tx.objectStore(storeName));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        tx.onabort = () => reject(tx.error);
      }),
  );

const run = <T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
  runOn(STORE_NAME, mode, fn);

const toLibraryMeta = (r: Partial<StoredMediaRecord>): LibraryItemMeta => ({
  id: r.id as string,
  name: r.name ?? (r.id as string),
  type: r.type ?? '',
  size: r.size ?? 0,
  createdAt: r.createdAt ?? '',
  updatedAt: r.updatedAt ?? '',
  folderId: r.folderId ?? null,
  hash: r.hash ?? null,
  duration: r.duration ?? null,
  width: r.width ?? null,
  height: r.height ?? null,
  thumbnail: r.thumbnail ?? null,
  trimStart: r.trimStart ?? 0,
  trimEnd: r.trimEnd ?? null,
  loop: r.loop ?? false,
  playbackRate: r.playbackRate ?? 1,
  hasProxy: !!r.proxyData,
  proxyType: r.proxyType ?? null,
  tags: r.tags ?? [],
  productions: r.productions ?? [],
  cloudUrl: r.cloudUrl ?? null,
  source: r.source ?? 'local',
});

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
      ...(existing ?? {}),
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
    const buffer = toArrayBuffer(record.data);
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
      .map((r) => toLibraryMeta(r))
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

// ── Library (Phase 3, item 10) ───────────────────────────────────────────────

/** Save a media blob together with its library metadata in one write. */
export const saveLibraryMedia = async (input: {
  id: string;
  name: string;
  blob: Blob;
  proxy?: Blob | null;
  fields?: Partial<LibraryFields>;
}): Promise<boolean> => {
  try {
    const now = new Date().toISOString();
    const existing = (await run('readonly', (store) => store.get(input.id)).catch(
      () => null,
    )) as StoredMediaRecord | null;
    const data = await blobToArrayBuffer(input.blob);
    const proxyData = input.proxy ? await blobToArrayBuffer(input.proxy) : undefined;
    const fields = { ...DEFAULT_LIBRARY_FIELDS, ...(existing ? toLibraryMeta(existing) : {}), ...(input.fields ?? {}) };
    const record: StoredMediaRecord = {
      id: input.id,
      name: input.name,
      type: input.blob.type,
      size: input.blob.size,
      data,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      folderId: fields.folderId,
      hash: fields.hash,
      duration: fields.duration,
      width: fields.width,
      height: fields.height,
      thumbnail: fields.thumbnail,
      trimStart: fields.trimStart,
      trimEnd: fields.trimEnd,
      loop: fields.loop,
      playbackRate: fields.playbackRate,
      proxyType: input.proxy ? input.proxy.type : (existing?.proxyType ?? null),
      ...(proxyData ? { proxyData } : existing?.proxyData ? { proxyData: existing.proxyData } : {}),
      tags: fields.tags,
      productions: fields.productions,
      cloudUrl: fields.cloudUrl,
      source: fields.source,
    };
    await run('readwrite', (store) => store.put(record));
    return true;
  } catch (err) {
    console.warn('[mediaStore] Failed to save library media:', err);
    return false;
  }
};

/** Patch the library metadata of one item (blob untouched). */
export const updateMediaMeta = async (
  id: string,
  patch: Partial<LibraryFields> & { name?: string },
): Promise<boolean> => {
  try {
    const existing = (await run('readonly', (store) => store.get(id))) as
      | StoredMediaRecord
      | undefined;
    if (!existing) return false;
    const record: StoredMediaRecord = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.folderId !== undefined ? { folderId: patch.folderId } : {}),
      ...(patch.hash !== undefined ? { hash: patch.hash } : {}),
      ...(patch.duration !== undefined ? { duration: patch.duration } : {}),
      ...(patch.width !== undefined ? { width: patch.width } : {}),
      ...(patch.height !== undefined ? { height: patch.height } : {}),
      ...(patch.thumbnail !== undefined ? { thumbnail: patch.thumbnail } : {}),
      ...(patch.trimStart !== undefined ? { trimStart: patch.trimStart } : {}),
      ...(patch.trimEnd !== undefined ? { trimEnd: patch.trimEnd } : {}),
      ...(patch.loop !== undefined ? { loop: patch.loop } : {}),
      ...(patch.playbackRate !== undefined ? { playbackRate: patch.playbackRate } : {}),
      ...(patch.proxyType !== undefined ? { proxyType: patch.proxyType } : {}),
      ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
      ...(patch.productions !== undefined ? { productions: patch.productions } : {}),
      ...(patch.cloudUrl !== undefined ? { cloudUrl: patch.cloudUrl } : {}),
      ...(patch.source !== undefined ? { source: patch.source } : {}),
      updatedAt: new Date().toISOString(),
    };
    await run('readwrite', (store) => store.put(record));
    return true;
  } catch (err) {
    console.warn('[mediaStore] Failed to update media metadata:', err);
    return false;
  }
};

/** Full library metadata for every stored item, newest first. */
export const listLibraryItems = async (): Promise<LibraryItemMeta[]> => {
  const items = await listMedia();
  return items as LibraryItemMeta[];
};

/** One library item with its blob (and proxy blob when stored). */
export const getLibraryItem = async (id: string): Promise<LibraryItem | null> => {
  try {
    const record = (await run('readonly', (store) => store.get(id))) as
      | Partial<StoredMediaRecord>
      | undefined;
    if (!record || typeof record !== 'object') return null;
    const buffer = toArrayBuffer(record.data);
    if (!buffer) return null;
    const meta = toLibraryMeta(record);
    const proxyBuffer = record.proxyData ? toArrayBuffer(record.proxyData) : null;
    return {
      ...meta,
      blob: new Blob([buffer], { type: record.type ?? '' }),
      proxy:
        proxyBuffer && record.proxyType
          ? new Blob([proxyBuffer], { type: record.proxyType })
          : proxyBuffer
            ? new Blob([proxyBuffer])
            : null,
    };
  } catch (err) {
    console.warn('[mediaStore] Failed to read library item:', err);
    return null;
  }
};

/** Find the item with a given content hash, for duplicate detection. */
export const findMediaByHash = async (hash: string): Promise<LibraryItemMeta | null> => {
  const items = await listLibraryItems();
  return items.find((item) => item.hash === hash) ?? null;
};

// ── Folders ──────────────────────────────────────────────────────────────────

export const listFolders = async (): Promise<MediaFolder[]> => {
  try {
    const records = await runOn(FOLDER_STORE, 'readonly', (store) => store.getAll());
    if (!Array.isArray(records)) return [];
    return (records as MediaFolder[])
      .filter((r) => r && typeof r.id === 'string')
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  } catch (err) {
    console.warn('[mediaStore] Failed to list folders:', err);
    return [];
  }
};

export const saveFolder = async (folder: MediaFolder): Promise<boolean> => {
  try {
    await runOn(FOLDER_STORE, 'readwrite', (store) => store.put(folder));
    return true;
  } catch (err) {
    console.warn('[mediaStore] Failed to save folder:', err);
    return false;
  }
};

export const renameFolder = async (id: string, name: string): Promise<boolean> => {
  try {
    const folder = (await runOn(FOLDER_STORE, 'readonly', (store) =>
      store.get(id),
    )) as MediaFolder | undefined;
    if (!folder) return false;
    return saveFolder({ ...folder, name });
  } catch (err) {
    console.warn('[mediaStore] Failed to rename folder:', err);
    return false;
  }
};

/** Delete a folder; its items become unsorted rather than deleted. */
export const deleteFolder = async (id: string): Promise<boolean> => {
  try {
    await runOn(FOLDER_STORE, 'readwrite', (store) => store.delete(id));
    const items = await listLibraryItems();
    await Promise.all(
      items
        .filter((item) => item.folderId === id)
        .map((item) => updateMediaMeta(item.id, { folderId: null })),
    );
    return true;
  } catch (err) {
    console.warn('[mediaStore] Failed to delete folder:', err);
    return false;
  }
};

// ── Playlists ────────────────────────────────────────────────────────────────

export const listPlaylists = async (): Promise<Playlist[]> => {
  try {
    const records = await runOn(PLAYLIST_STORE, 'readonly', (store) => store.getAll());
    if (!Array.isArray(records)) return [];
    return (records as Playlist[])
      .filter((r) => r && typeof r.id === 'string')
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  } catch (err) {
    console.warn('[mediaStore] Failed to list playlists:', err);
    return [];
  }
};

export const savePlaylist = async (playlist: Playlist): Promise<boolean> => {
  try {
    await runOn(PLAYLIST_STORE, 'readwrite', (store) => store.put(playlist));
    return true;
  } catch (err) {
    console.warn('[mediaStore] Failed to save playlist:', err);
    return false;
  }
};

export const updatePlaylist = async (
  id: string,
  patch: Partial<Pick<Playlist, 'name' | 'itemIds'>>,
): Promise<boolean> => {
  try {
    const existing = (await runOn(PLAYLIST_STORE, 'readonly', (store) =>
      store.get(id),
    )) as Playlist | undefined;
    if (!existing) return false;
    return savePlaylist({
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('[mediaStore] Failed to update playlist:', err);
    return false;
  }
};

export const deletePlaylist = async (id: string): Promise<boolean> => {
  try {
    await runOn(PLAYLIST_STORE, 'readwrite', (store) => store.delete(id));
    return true;
  } catch (err) {
    console.warn('[mediaStore] Failed to delete playlist:', err);
    return false;
  }
};
