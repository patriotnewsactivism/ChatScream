/**
 * recordingExport tests — streaming export via the File System Access API
 * (chunks flow IndexedDB -> file, never a whole-file Blob) and the
 * Blob-download fallback for browsers without the API.
 *
 * jsdom's Blob cannot round-trip through fake-indexeddb, so Node's Blob
 * is installed as the global for these tests (see recordingChunkStore
 * test header for the full note).
 */
import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { recordingChunkStore } from '../recordingChunkStore';
import { exportSessionToFile, downloadTextFile } from '../recordingExport';

describe('recordingExport', () => {
  beforeEach(() => {
    vi.stubGlobal('Blob', NodeBlob);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
  });

  it('streams chunks into a picked file without building a Blob', async () => {
    const written: Blob[] = [];
    let closed = false;
    (window as unknown as Record<string, unknown>).showSaveFilePicker = vi.fn(async () => ({
      createWritable: async () => ({
        write: async (data: Blob) => {
          written.push(data);
        },
        close: async () => {
          closed = true;
        },
      }),
    }));
    const session = await recordingChunkStore.createSession('video/webm');
    await recordingChunkStore.appendChunk(session.id, new Blob(['aaa'], { type: 'video/webm' }));
    await recordingChunkStore.appendChunk(session.id, new Blob(['bbbb'], { type: 'video/webm' }));

    const result = await exportSessionToFile(session);
    expect(result.method).toBe('file-system');
    expect(result.bytes).toBe(7);
    expect(result.fileName).toMatch(/^chatscream-.*\.webm$/);
    expect(written.map((b) => b.size)).toEqual([3, 4]);
    expect(closed).toBe(true);
    await recordingChunkStore.deleteSession(session.id);
  });

  it('falls back to a Blob download when the File System Access API is absent', async () => {
    const createObjectURL = vi.fn(() => 'blob:fake');
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.fn();
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, ...args: unknown[]) => {
      const el = origCreateElement(tag as never, ...(args as never[])) as HTMLAnchorElement;
      if (tag === 'a') el.click = click;
      return el as never;
    }) as never);

    const session = await recordingChunkStore.createSession('video/mp4');
    await recordingChunkStore.appendChunk(session.id, new Blob(['0123456789'], { type: 'video/mp4' }));

    const result = await exportSessionToFile(session);
    expect(result.method).toBe('blob-download');
    expect(result.bytes).toBe(10);
    expect(result.fileName.endsWith('.mp4')).toBe(true);
    expect(click).toHaveBeenCalled();
    await recordingChunkStore.deleteSession(session.id);
  });

  it('downloads a text file via an anchor', () => {
    const createObjectURL = vi.fn(() => 'blob:text');
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.fn();
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, ...args: unknown[]) => {
      const el = origCreateElement(tag as never, ...(args as never[])) as HTMLAnchorElement;
      if (tag === 'a') el.click = click;
      return el as never;
    }) as never);

    downloadTextFile('transcript.vtt', 'WEBVTT\n', 'text/vtt');
    expect(createObjectURL).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
  });
});
