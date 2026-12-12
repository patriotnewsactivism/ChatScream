import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  hashBlob,
  mediaKindFromMime,
  mediaKindFromFile,
  formatBytes,
  formatDuration,
  searchLibraryItems,
  importMediaFiles,
  loadLibraryAssets,
  generateProxy,
  extractAudio,
  generateThumbnail,
  type LibraryItemMeta,
} from '../mediaLibrary';
import { deleteMedia, listLibraryItems } from '../mediaStore';

const meta = (overrides: Partial<LibraryItemMeta> = {}): LibraryItemMeta => ({
  id: `m-${Math.random().toString(36).slice(2)}`,
  name: 'clip.mp4',
  type: 'video/mp4',
  size: 1000,
  createdAt: '',
  updatedAt: '',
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
  ...overrides,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('mediaLibrary — hashing and kinds', () => {
  it('hashes identical bytes identically and different bytes differently', async () => {
    const a = await hashBlob(new Blob(['same-content']));
    const b = await hashBlob(new Blob(['same-content']));
    const c = await hashBlob(new Blob(['other-content']));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a.length).toBeGreaterThan(8);
  });

  it('maps MIME types and extensions to library kinds', () => {
    expect(mediaKindFromMime('video/webm')).toBe('video');
    expect(mediaKindFromMime('audio/mpeg')).toBe('audio');
    expect(mediaKindFromMime('image/png')).toBe('image');
    expect(mediaKindFromMime('application/pdf')).toBeNull();
    expect(mediaKindFromFile(new File(['x'], 'song.mp3', { type: '' }))).toBe('audio');
    expect(mediaKindFromFile(new File(['x'], 'notes.txt', { type: '' }))).toBeNull();
  });

  it('formats bytes and durations for display', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(500)).toBe('500 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5_242_880)).toBe('5.0 MB');
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3661)).toBe('1:01:01');
  });
});

describe('mediaLibrary — search and filter', () => {
  const items = [
    meta({ name: 'Intro Sting.mp4', type: 'video/mp4', tags: ['opener'], productions: ['primetime'] }),
    meta({ name: 'Theme Song.mp3', type: 'audio/mpeg', folderId: 'f1' }),
    meta({ name: 'Logo.png', type: 'image/png', folderId: 'f1' }),
  ];

  it('filters by query over name, tags and productions', () => {
    expect(searchLibraryItems(items, { query: 'sting' })).toHaveLength(1);
    expect(searchLibraryItems(items, { query: 'opener' })).toHaveLength(1);
    expect(searchLibraryItems(items, { query: 'primetime' })).toHaveLength(1);
    expect(searchLibraryItems(items, { query: 'zzz' })).toHaveLength(0);
  });

  it('filters by kind, folder and playlist membership', () => {
    expect(searchLibraryItems(items, { kind: 'audio' })).toHaveLength(1);
    expect(searchLibraryItems(items, { folderId: 'f1' })).toHaveLength(2);
    expect(searchLibraryItems(items, { folderId: 'unsorted' })).toHaveLength(1);
    expect(searchLibraryItems(items, { playlistItemIds: [items[0].id] })).toHaveLength(1);
    expect(searchLibraryItems(items, { query: '', kind: 'all', folderId: 'all' })).toHaveLength(3);
  });
});

describe('mediaLibrary — import and duplicate detection', () => {
  it('imports a file, then reports the same bytes as a duplicate', async () => {
    const file = new File(['clip-bytes'], 'clip.mp4', { type: 'video/mp4' });
    const first = await importMediaFiles([file]);
    expect(first.imported).toHaveLength(1);
    expect(first.duplicates).toHaveLength(0);
    expect(first.failed).toHaveLength(0);
    expect(first.imported[0].name).toBe('clip.mp4');
    expect(first.imported[0].hash).not.toBeNull();

    const second = await importMediaFiles([
      new File(['clip-bytes'], 'clip-copy.mp4', { type: 'video/mp4' }),
    ]);
    expect(second.imported).toHaveLength(0);
    expect(second.duplicates).toHaveLength(1);
    expect(second.duplicates[0].id).toBe(first.imported[0].id);

    await deleteMedia(first.imported[0].id);
  });

  it('rejects unsupported files without throwing', async () => {
    const result = await importMediaFiles([new File(['x'], 'notes.txt', { type: 'text/plain' })]);
    expect(result.imported).toHaveLength(0);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].reason).toBe('Unsupported file type');
  });

  it('rehydrates stored items as playable assets after a reload', async () => {
    const file = new File(['rehydrate-me'], 'song.mp3', { type: 'audio/mpeg' });
    const { imported } = await importMediaFiles([file]);
    expect(imported).toHaveLength(1);

    // jsdom has no createObjectURL; stub it so the rehydration path runs.
    const createObjectURL = vi.fn(() => 'blob:stubbed-url');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });

    const assets = await loadLibraryAssets();
    const asset = assets.find((a) => a.id === imported[0].id);
    expect(asset).toBeDefined();
    expect(asset?.url).toBe('blob:stubbed-url');
    expect(asset?.type).toBe('audio');
    expect(asset?.persistent).toBe(true);
    expect(createObjectURL).toHaveBeenCalled();

    await deleteMedia(imported[0].id);
    expect(await listLibraryItems().then((list) => list.some((i) => i.id === imported[0].id))).toBe(false);
  });
});

describe('mediaLibrary — capability-gated features degrade gracefully', () => {
  it('proxy generation returns null without MediaRecorder (jsdom)', async () => {
    expect(await generateProxy(new Blob(['v'], { type: 'video/mp4' }))).toBeNull();
  });

  it('audio extraction returns null without AudioContext (jsdom)', async () => {
    expect(await extractAudio(new Blob(['v'], { type: 'video/mp4' }))).toBeNull();
  });

  it('thumbnail generation returns null without a 2D canvas (jsdom)', async () => {
    expect(await generateThumbnail(new Blob(['v'], { type: 'video/mp4' }), 'video')).toBeNull();
  });
});

describe('mediaLibrary — unreadable picker files', () => {
  it('explains a Chromium NotReadableError in words an operator can act on', async () => {
    const original = Blob.prototype.arrayBuffer;
    // @ts-expect-error — deliberate stub of the browser read path
    Blob.prototype.arrayBuffer = () =>
      Promise.reject(
        new DOMException(
          'The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.',
          'NotReadableError',
        ),
      );
    try {
      const result = await importMediaFiles([
        new File(['bytes'], 'picked.mp4', { type: 'video/mp4' }),
      ]);
      expect(result.imported).toHaveLength(0);
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0].reason).toMatch(/couldn't be opened/i);
      expect(result.failed[0].reason).not.toMatch(/reference to a file was acquired/i);
    } finally {
      Blob.prototype.arrayBuffer = original;
    }
  });
});
