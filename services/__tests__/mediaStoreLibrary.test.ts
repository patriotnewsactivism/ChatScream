import { describe, it, expect } from 'vitest';
import {
  saveLibraryMedia,
  getLibraryItem,
  listLibraryItems,
  updateMediaMeta,
  findMediaByHash,
  listFolders,
  saveFolder,
  renameFolder,
  deleteFolder,
  listPlaylists,
  savePlaylist,
  updatePlaylist,
  deletePlaylist,
} from '../mediaStore';

const blob = (content: string, type = 'video/webm') => new Blob([content], { type });

describe('mediaStore — library metadata, folders, playlists (item 10)', () => {
  const freshId = () => `lib-test-${Math.random().toString(36).slice(2)}`;

  it('saves and reads library metadata with the blob', async () => {
    const id = freshId();
    expect(
      await saveLibraryMedia({
        id,
        name: 'clip.webm',
        blob: blob('library-bytes'),
        fields: {
          hash: 'abc123',
          duration: 12.5,
          width: 640,
          height: 360,
          thumbnail: 'data:image/jpeg;base64,xx',
          tags: ['intro', 'b-roll'],
          productions: ['primetime'],
          folderId: 'folder-1',
          loop: true,
          playbackRate: 1.5,
          trimStart: 1,
          trimEnd: 10,
        },
      }),
    ).toBe(true);
    const item = await getLibraryItem(id);
    expect(item?.name).toBe('clip.webm');
    expect(item?.hash).toBe('abc123');
    expect(item?.duration).toBe(12.5);
    expect(item?.width).toBe(640);
    expect(item?.thumbnail).toBe('data:image/jpeg;base64,xx');
    expect(item?.tags).toEqual(['intro', 'b-roll']);
    expect(item?.productions).toEqual(['primetime']);
    expect(item?.folderId).toBe('folder-1');
    expect(item?.loop).toBe(true);
    expect(item?.playbackRate).toBe(1.5);
    expect(item?.trimStart).toBe(1);
    expect(item?.trimEnd).toBe(10);
    expect(item?.hasProxy).toBe(false);
    expect(item?.proxy).toBeNull();
    expect(item?.blob.size).toBe(13);
  });

  it('round-trips a proxy blob alongside the original', async () => {
    const id = freshId();
    await saveLibraryMedia({
      id,
      name: 'big.mp4',
      blob: blob('original-bytes', 'video/mp4'),
      proxy: blob('proxy-bytes', 'video/webm'),
    });
    const item = await getLibraryItem(id);
    expect(item?.hasProxy).toBe(true);
    expect(item?.proxyType).toBe('video/webm');
    expect(item?.proxy?.size).toBe(11);
  });

  it('patches metadata without touching the blob', async () => {
    const id = freshId();
    await saveLibraryMedia({ id, name: 'a.webm', blob: blob('data') });
    expect(await updateMediaMeta(id, { folderId: 'f2', loop: true, tags: ['x'] })).toBe(true);
    const item = await getLibraryItem(id);
    expect(item?.folderId).toBe('f2');
    expect(item?.loop).toBe(true);
    expect(item?.tags).toEqual(['x']);
    expect(item?.blob.size).toBe(4);
    expect(await updateMediaMeta(freshId(), { loop: true })).toBe(false);
  });

  it('finds an item by content hash', async () => {
    const id = freshId();
    await saveLibraryMedia({ id, name: 'dup.webm', blob: blob('same'), fields: { hash: 'hash-1' } });
    expect((await findMediaByHash('hash-1'))?.id).toBe(id);
    expect(await findMediaByHash('no-such-hash')).toBeNull();
  });

  it('lists library items with defaults for plain blobs', async () => {
    const id = freshId();
    await saveLibraryMedia({ id, name: 'plain.webm', blob: blob('p') });
    const found = (await listLibraryItems()).find((i) => i.id === id);
    expect(found?.trimStart).toBe(0);
    expect(found?.trimEnd).toBeNull();
    expect(found?.loop).toBe(false);
    expect(found?.playbackRate).toBe(1);
    expect(found?.tags).toEqual([]);
    expect(found?.productions).toEqual([]);
    expect(found?.folderId).toBeNull();
    expect(found?.cloudUrl).toBeNull();
  });

  it('manages folders and unfiles items when a folder is deleted', async () => {
    const folderId = freshId();
    await saveFolder({ id: folderId, name: 'B-Roll', createdAt: new Date().toISOString() });
    expect((await listFolders()).some((f) => f.id === folderId)).toBe(true);
    expect(await renameFolder(folderId, 'B-Roll 2')).toBe(true);
    expect((await listFolders()).find((f) => f.id === folderId)?.name).toBe('B-Roll 2');

    const itemId = freshId();
    await saveLibraryMedia({
      id: itemId,
      name: 'in-folder.webm',
      blob: blob('f'),
      fields: { folderId },
    });
    expect(await deleteFolder(folderId)).toBe(true);
    expect((await listFolders()).some((f) => f.id === folderId)).toBe(false);
    expect((await getLibraryItem(itemId))?.folderId).toBeNull();
  });

  it('manages playlists: create, update order, delete', async () => {
    const playlistId = freshId();
    const now = new Date().toISOString();
    await savePlaylist({ id: playlistId, name: 'Opener', itemIds: [], createdAt: now, updatedAt: now });
    expect((await listPlaylists()).some((p) => p.id === playlistId)).toBe(true);
    expect(await updatePlaylist(playlistId, { itemIds: ['a', 'b'] })).toBe(true);
    expect((await listPlaylists()).find((p) => p.id === playlistId)?.itemIds).toEqual(['a', 'b']);
    expect(await updatePlaylist(playlistId, { name: 'Opener 2' })).toBe(true);
    expect((await listPlaylists()).find((p) => p.id === playlistId)?.name).toBe('Opener 2');
    expect(await deletePlaylist(playlistId)).toBe(true);
    expect((await listPlaylists()).some((p) => p.id === playlistId)).toBe(false);
  });
});
