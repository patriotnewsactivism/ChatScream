/**
 * recordingChunkStore tests — persistent per-recording chunk storage and
 * crash recovery (sessions left in `recording` state are recoverable).
 *
 * jsdom's Blob cannot round-trip through fake-indexeddb (no .text() /
 * .arrayBuffer, and the clone drops its parts), so these tests run with
 * Node's Blob installed as the global. Production browsers use their
 * native Blob, which IndexedDB stores correctly.
 */
import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RecordingChunkStore } from '../recordingChunkStore';

let dbCounter = 0;
const freshStore = () => new RecordingChunkStore(`test-recordings-${++dbCounter}-${Date.now()}`);

const blob = (text: string) => new Blob([text], { type: 'video/webm' });

describe('RecordingChunkStore', () => {
  let store: RecordingChunkStore;

  beforeEach(() => {
    vi.stubGlobal('Blob', NodeBlob);
  });

  afterEach(() => {
    store?.close();
    vi.unstubAllGlobals();
  });

  it('creates a session and streams chunks back in order', async () => {
    store = freshStore();
    const session = await store.createSession('video/webm');
    await store.appendChunk(session.id, blob('one'));
    await store.appendChunk(session.id, blob('two'));
    await store.appendChunk(session.id, blob('three'));

    const stored = await store.getSession(session.id);
    expect(stored).toMatchObject({ chunkCount: 3, totalBytes: 11, status: 'recording' });

    const seen: string[] = [];
    const count = await store.streamChunks(session.id, async (chunk) => {
      seen.push(await chunk.text());
    });
    expect(count).toBe(3);
    expect(seen).toEqual(['one', 'two', 'three']);
  });

  it('ignores empty chunks', async () => {
    store = freshStore();
    const session = await store.createSession('video/webm');
    await store.appendChunk(session.id, new Blob([], { type: 'video/webm' }));
    const stored = await store.getSession(session.id);
    expect(stored?.chunkCount).toBe(0);
  });

  it('lists sessions left recording as recoverable', async () => {
    store = freshStore();
    const crashed = await store.createSession('video/webm');
    await store.appendChunk(crashed.id, blob('data'));
    const finished = await store.createSession('video/webm');
    await store.markComplete(finished.id, 42);

    const recoverable = await store.listRecoverableSessions();
    expect(recoverable.map((s) => s.id)).toEqual([crashed.id]);

    const finishedSession = await store.getSession(finished.id);
    expect(finishedSession?.status).toBe('complete');
    expect(finishedSession?.durationSeconds).toBe(42);
  });

  it('deletes a session and all its chunks', async () => {
    store = freshStore();
    const session = await store.createSession('video/webm');
    await store.appendChunk(session.id, blob('data'));
    const other = await store.createSession('video/webm');
    await store.appendChunk(other.id, blob('keep'));

    await store.deleteSession(session.id);
    expect(await store.getSession(session.id)).toBeNull();
    expect(await store.streamChunks(session.id, () => {})).toBe(0);
    expect(await store.streamChunks(other.id, () => {})).toBe(1);
  });

  it('rejects chunks for an unknown session', async () => {
    store = freshStore();
    await expect(store.appendChunk('nope', blob('x'))).rejects.toThrow(/Unknown recording session/);
  });
});
