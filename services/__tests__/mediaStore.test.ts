import { describe, it, expect, beforeEach } from 'vitest';
import { saveMedia, getMedia, listMedia, deleteMedia, getMediaBytesUsed } from '../mediaStore';

const blob = (content: string, type = 'video/webm') => new Blob([content], { type });

/** jsdom's Blob has no .text()/.arrayBuffer() — read via FileReader. */
const readText = (b: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(b);
  });

describe('mediaStore — persistent local media (IndexedDB)', () => {
  // fake-indexeddb (vitest.setup.ts) shares one in-memory DB per test
  // file, so use a fresh id per test.
  const freshId = () => `media-${Math.random().toString(36).slice(2)}`;

  it('saves and reads a blob back intact', async () => {
    const id = freshId();
    expect(await saveMedia({ id, name: 'clip.webm', blob: blob('hello-media') })).toBe(true);
    const record = await getMedia(id);
    expect(record).not.toBeNull();
    expect(record?.name).toBe('clip.webm');
    expect(record?.type).toBe('video/webm');
    expect(record?.size).toBe(11);
    expect(await readText(record?.blob as Blob)).toBe('hello-media');
  });

  it('returns null for a missing id', async () => {
    expect(await getMedia(freshId())).toBeNull();
  });

  it('lists metadata newest-first without blobs', async () => {
    const a = freshId();
    const b = freshId();
    await saveMedia({ id: a, name: 'a.webm', blob: blob('aaa') });
    await saveMedia({ id: b, name: 'b.webm', blob: blob('bbbb') });
    const list = await listMedia();
    const ids = list.map((m) => m.id);
    expect(ids).toContain(a);
    expect(ids).toContain(b);
    expect(list.find((m) => m.id === b)?.size).toBe(4);
    expect(list.find((m) => m.id === b)?.name).toBe('b.webm');
    // Newest first: b was saved after a.
    expect(ids.indexOf(b)).toBeLessThan(ids.indexOf(a));
  });

  it('overwrites an existing id and keeps the original createdAt', async () => {
    const id = freshId();
    await saveMedia({ id, name: 'v1.webm', blob: blob('one') });
    const first = await getMedia(id);
    await saveMedia({ id, name: 'v2.webm', blob: blob('two-two') });
    const second = await getMedia(id);
    expect(second?.name).toBe('v2.webm');
    expect(second?.size).toBe(7);
    expect(second?.createdAt).toBe(first?.createdAt);
  });

  it('deletes an item', async () => {
    const id = freshId();
    await saveMedia({ id, name: 'gone.webm', blob: blob('x') });
    expect(await deleteMedia(id)).toBe(true);
    expect(await getMedia(id)).toBeNull();
    // Deleting a missing id is still a success, not an error.
    expect(await deleteMedia(freshId())).toBe(true);
  });

  it('sums stored bytes', async () => {
    const before = await getMediaBytesUsed();
    const id = freshId();
    await saveMedia({ id, name: 'counted.webm', blob: blob('12345678') });
    expect(await getMediaBytesUsed()).toBe(before + 8);
    await deleteMedia(id);
    expect(await getMediaBytesUsed()).toBe(before);
  });
});
