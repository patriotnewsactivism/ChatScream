/**
 * recordingChunkStore — persistent, per-recording chunk storage.
 *
 * The local recording hook and the recording manager both stream
 * MediaRecorder chunks straight into IndexedDB instead of holding them
 * in memory (Assembly Bible Phase 3, item 13: the old code built one
 * giant in-memory Blob at stop time, which breaks on long recordings).
 *
 * Crash recovery: every recording is a session with a status. A session
 * left in `recording` state when the store opens again belongs to a tab
 * that died mid-recording — its chunks are still on disk and can be
 * exported instead of lost.
 */

export interface RecordingSession {
  id: string;
  startedAt: number;
  mimeType: string;
  status: 'recording' | 'complete';
  chunkCount: number;
  totalBytes: number;
  durationSeconds?: number;
}

interface ChunkRecord {
  sessionId: string;
  index: number;
  data: Blob;
  bytes: number;
}

const DB_NAME = 'chatscream_recordings';
const DB_VERSION = 2;

const randomSuffix = () =>
  Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);

export class RecordingChunkStore {
  private dbName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(dbName: string = DB_NAME) {
    this.dbName = dbName;
  }

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        // v1 left orphaned chunks with no session id; they belong to no
        // recording and cannot be recovered, so drop them on upgrade.
        if (!db.objectStoreNames.contains('sessions')) {
          db.createObjectStore('sessions', { keyPath: 'id' });
        }
        let chunks: IDBObjectStore;
        if (db.objectStoreNames.contains('chunks')) {
          chunks = req.transaction!.objectStore('chunks');
          chunks.clear();
        } else {
          chunks = db.createObjectStore('chunks', { autoIncrement: true });
        }
        if (!chunks.indexNames.contains('bySession')) {
          chunks.createIndex('bySession', 'sessionId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.dbPromise;
  }

  async createSession(mimeType: string): Promise<RecordingSession> {
    const db = await this.open();
    const session: RecordingSession = {
      id: `rec_${Date.now()}_${randomSuffix()}`,
      startedAt: Date.now(),
      mimeType,
      status: 'recording',
      chunkCount: 0,
      totalBytes: 0,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('sessions', 'readwrite');
      tx.objectStore('sessions').put(session);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return session;
  }

  async getSession(id: string): Promise<RecordingSession | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction('sessions', 'readonly').objectStore('sessions').get(id);
      req.onsuccess = () => resolve((req.result as RecordingSession) || null);
      req.onerror = () => reject(req.error);
    });
  }

  async listSessions(): Promise<RecordingSession[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction('sessions', 'readonly').objectStore('sessions').getAll();
      req.onsuccess = () => resolve(((req.result as RecordingSession[]) || []).sort((a, b) => b.startedAt - a.startedAt));
      req.onerror = () => reject(req.error);
    });
  }

  /** Sessions a previous tab left mid-recording — recoverable, not lost. */
  async listRecoverableSessions(excludeId?: string): Promise<RecordingSession[]> {
    const sessions = await this.listSessions();
    return sessions.filter((s) => s.status === 'recording' && s.id !== excludeId);
  }

  async appendChunk(sessionId: string, data: Blob): Promise<void> {
    if (data.size === 0) return;
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['chunks', 'sessions'], 'readwrite');
      const sessionReq = tx.objectStore('sessions').get(sessionId);
      sessionReq.onsuccess = () => {
        const session = sessionReq.result as RecordingSession | undefined;
        if (!session) {
          reject(new Error(`Unknown recording session ${sessionId}`));
          return;
        }
        const record: ChunkRecord = {
          sessionId,
          index: session.chunkCount,
          data,
          bytes: data.size,
        };
        tx.objectStore('chunks').add(record);
        tx.objectStore('sessions').put({
          ...session,
          chunkCount: session.chunkCount + 1,
          totalBytes: session.totalBytes + data.size,
        });
      };
      sessionReq.onerror = () => reject(sessionReq.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /** Stream chunks in order without loading them all into memory. */
  async streamChunks(
    sessionId: string,
    onChunk: (data: Blob) => void | Promise<void>,
  ): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('chunks', 'readonly');
      const store = tx.objectStore('chunks');
      const index = store.index('bySession');
      const range = IDBKeyRange.only(sessionId);
      const req = index.openCursor(range);
      let count = 0;
      let pending: Promise<void> = Promise.resolve();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          pending.then(() => resolve(count)).catch(reject);
          return;
        }
        const record = cursor.value as ChunkRecord;
        count += 1;
        pending = pending.then(() => onChunk(record.data));
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  async markComplete(sessionId: string, durationSeconds: number): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('sessions', 'readwrite');
      const req = tx.objectStore('sessions').get(sessionId);
      req.onsuccess = () => {
        const session = req.result as RecordingSession | undefined;
        if (session) {
          tx.objectStore('sessions').put({ ...session, status: 'complete', durationSeconds });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async deleteSession(sessionId: string): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['chunks', 'sessions'], 'readwrite');
      const store = tx.objectStore('chunks');
      const index = store.index('bySession');
      const range = IDBKeyRange.only(sessionId);
      const req = index.openKeyCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        store.delete(cursor.primaryKey);
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
      tx.objectStore('sessions').delete(sessionId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  close(): void {
    this.dbPromise?.then((db) => db.close()).catch(() => {});
    this.dbPromise = null;
  }
}

/** Shared store for the app's local recordings. */
export const recordingChunkStore = new RecordingChunkStore();
