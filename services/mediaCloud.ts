/**
 * Optional cloud storage for the permanent media library
 * (Assembly Bible Phase 3, item 10).
 *
 * Local IndexedDB storage is the default and always works offline.
 * Cloud sync is opt-in: set `VITE_MEDIA_CLOUD_ENABLED=true` and the
 * library offers a per-item "Sync to cloud" action that uploads the
 * blob to the existing server media endpoint (`POST /api/media/upload`)
 * and records the returned URL on the library item, so the same asset
 * can be reused from another device / production.
 *
 * Everything here is best-effort and never throws: cloud being down
 * must never lose the local copy or break the Studio.
 */
import { getLibraryItem, updateMediaMeta } from './mediaStore';

export const isCloudSyncEnabled = (): boolean => {
  try {
    // Vite inlines import.meta.env at transform time, so tests (and any
    // Node-driven host) toggle it through process.env instead.
    const viteFlag =
      typeof import.meta !== 'undefined' &&
      (import.meta as unknown as { env?: Record<string, string | undefined> }).env
        ?.VITE_MEDIA_CLOUD_ENABLED === 'true';
    const nodeFlag =
      (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } })
        .process?.env?.VITE_MEDIA_CLOUD_ENABLED === 'true';
    return viteFlag || nodeFlag;
  } catch {
    return false;
  }
};

export interface CloudUploadResult {
  url: string;
  id?: string;
}

type FetchFn = (
  input: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/**
 * Upload one blob to the server media endpoint. Returns the hosted URL
 * (and server id when provided), or null when the upload is not
 * possible. `fetchImpl` exists so tests can inject a mock fetch.
 */
export const uploadToCloud = async (
  blob: Blob,
  name: string,
  options: { fetchImpl?: FetchFn; token?: string | null } = {},
): Promise<CloudUploadResult | null> => {
  try {
    const fetchImpl =
      options.fetchImpl ?? (globalThis.fetch as unknown as FetchFn | undefined);
    if (!fetchImpl) return null;
    const formData = new FormData();
    formData.append('file', blob, name);
    formData.append('type', blob.type.startsWith('video/') ? 'video' : blob.type.startsWith('audio/') ? 'audio' : 'image');
    const headers: Record<string, string> = {};
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    const res = await fetchImpl('/api/media/upload', {
      method: 'POST',
      body: formData,
      headers,
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      asset?: { url?: string; id?: string };
      url?: string;
    } | null;
    const url = data?.asset?.url ?? data?.url ?? null;
    if (!url) return null;
    return { url, id: data?.asset?.id };
  } catch (err) {
    console.warn('[mediaCloud] Upload failed:', err);
    return null;
  }
};

/** Upload a stored library item and record its cloud URL on the item. */
export const syncLibraryItemToCloud = async (
  itemId: string,
  options: { fetchImpl?: FetchFn; token?: string | null } = {},
): Promise<string | null> => {
  const item = await getLibraryItem(itemId);
  if (!item) return null;
  if (item.cloudUrl) return item.cloudUrl;
  const uploaded = await uploadToCloud(item.blob, item.name, options);
  if (!uploaded) return null;
  const ok = await updateMediaMeta(itemId, { cloudUrl: uploaded.url, source: 'cloud' });
  return ok ? uploaded.url : null;
};
