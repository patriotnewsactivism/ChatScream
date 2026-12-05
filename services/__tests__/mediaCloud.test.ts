import { describe, it, expect, vi, afterEach } from 'vitest';
import { isCloudSyncEnabled, uploadToCloud, syncLibraryItemToCloud } from '../mediaCloud';
import { saveLibraryMedia, deleteMedia, getLibraryItem } from '../mediaStore';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('mediaCloud — optional cloud storage (item 10)', () => {
  it('is disabled by default', () => {
    expect(isCloudSyncEnabled()).toBe(false);
  });

  it('is enabled when VITE_MEDIA_CLOUD_ENABLED=true', () => {
    vi.stubEnv('VITE_MEDIA_CLOUD_ENABLED', 'true');
    expect(isCloudSyncEnabled()).toBe(true);
  });

  it('uploads a blob and returns the hosted URL', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ asset: { id: 'srv-1', url: 'https://cdn.example.com/clip.mp4' } }),
    });
    const result = await uploadToCloud(new Blob(['x'], { type: 'video/mp4' }), 'clip.mp4', {
      fetchImpl: fetchImpl as never,
      token: 'tok',
    });
    expect(result).toEqual({ url: 'https://cdn.example.com/clip.mp4', id: 'srv-1' });
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/media/upload',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer tok' }),
      }),
    );
    const body = fetchImpl.mock.calls[0][1].body as FormData;
    expect(body.get('file')).toBeInstanceOf(Blob);
  });

  it('returns null on a failed upload instead of throwing', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    expect(
      await uploadToCloud(new Blob(['x']), 'clip.mp4', { fetchImpl: fetchImpl as never }),
    ).toBeNull();
    const throwing = vi.fn().mockRejectedValue(new Error('offline'));
    expect(
      await uploadToCloud(new Blob(['x']), 'clip.mp4', { fetchImpl: throwing as never }),
    ).toBeNull();
  });

  it('syncs a stored item and records its cloud URL', async () => {
    const id = `cloud-${Math.random().toString(36).slice(2)}`;
    await saveLibraryMedia({ id, name: 'clip.mp4', blob: new Blob(['x'], { type: 'video/mp4' }) });
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ asset: { url: 'https://cdn.example.com/clip.mp4' } }),
    });
    const url = await syncLibraryItemToCloud(id, { fetchImpl: fetchImpl as never });
    expect(url).toBe('https://cdn.example.com/clip.mp4');
    const item = await getLibraryItem(id);
    expect(item?.cloudUrl).toBe('https://cdn.example.com/clip.mp4');
    expect(item?.source).toBe('cloud');
    // A second sync reuses the recorded URL without re-uploading.
    expect(await syncLibraryItemToCloud(id, { fetchImpl: fetchImpl as never })).toBe(
      'https://cdn.example.com/clip.mp4',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await deleteMedia(id);
  });

  it('returns null when the item does not exist', async () => {
    expect(await syncLibraryItemToCloud('missing-id')).toBeNull();
  });
});
