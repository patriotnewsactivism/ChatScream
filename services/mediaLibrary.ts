/**
 * Permanent media library — domain logic (Assembly Bible Phase 3, item 10).
 *
 * Builds on the durable blob layer in `services/mediaStore.ts`:
 * importing, duplicate detection, thumbnails, playback proxies, audio
 * extraction, search, and rehydrating stored blobs into playable
 * `MediaAsset`s after a reload.
 *
 * Everything browser-capability-gated is best-effort: thumbnails need a
 * 2D canvas, proxies need `MediaRecorder` + `canvas.captureStream`,
 * audio extraction needs `AudioContext.decodeAudioData`. Where the
 * browser (or jsdom under test) lacks the capability the function
 * returns null and the library falls back to the original file — the
 * import itself never fails for that reason.
 */
import {
  saveLibraryMedia,
  findMediaByHash,
  getLibraryItem,
  getMedia,
  listLibraryItems,
  type LibraryItemMeta,
  type LibraryFields,
} from './mediaStore';
import type { MediaAsset, MediaType } from '../types';

export type { LibraryItemMeta };

/** Ids of assets persisted in the local library (vs server uploads). */
export const LIBRARY_ID_PREFIX = 'lib_';

export const newLibraryId = (): string =>
  `${LIBRARY_ID_PREFIX}${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

/** Map a MIME type to the bin tab kind. Null when it is not library media. */
export const mediaKindFromMime = (mime: string): MediaType | null => {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return null;
};

export const mediaKindFromFile = (file: File): MediaType | null => {
  const byMime = mediaKindFromMime(file.type);
  if (byMime) return byMime;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'avif'].includes(ext)) return 'image';
  if (['mp4', 'webm', 'mov', 'mkv', 'avi'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(ext)) return 'audio';
  return null;
};

/** Human-readable byte size for the library / quota UI. */
export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
};

/** mm:ss (or hh:mm:ss) for durations shown in the grid. */
export const formatDuration = (seconds: number | null | undefined): string => {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

/** Blob → ArrayBuffer with the jsdom FileReader fallback (see mediaStore). */
const blobToArrayBuffer = (blob: Blob): Promise<ArrayBuffer> => {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsArrayBuffer(blob);
  });
};

const toHex = (buffer: ArrayBuffer): string =>
  Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

/** FNV-1a fallback for environments without WebCrypto (old WebViews). */
const fnv1aHex = (buffer: ArrayBuffer): string => {
  let hash = 0x811c9dc5;
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
};

/**
 * Content hash for duplicate detection. SHA-256 via WebCrypto where
 * available, FNV-1a otherwise. Deterministic for identical bytes.
 */
export const hashBlob = async (blob: Blob): Promise<string> => {
  const buffer = await blobToArrayBuffer(blob);
  try {
    if (typeof globalThis.crypto?.subtle?.digest === 'function') {
      return toHex(await globalThis.crypto.subtle.digest('SHA-256', buffer));
    }
  } catch {
    // Fall through to the non-crypto hash.
  }
  return fnv1aHex(buffer);
};

/** The library item already stored for this exact content, if any. */
export const findDuplicate = async (blob: Blob): Promise<LibraryItemMeta | null> => {
  const hash = await hashBlob(blob);
  return findMediaByHash(hash);
};

/**
 * Create an object URL for a blob. jsdom has no `URL.createObjectURL`
 * and some WebViews throw — return '' instead of taking the caller down.
 */
export const blobToObjectUrl = (blob: Blob): string => {
  try {
    if (typeof URL.createObjectURL === 'function') return URL.createObjectURL(blob);
  } catch (err) {
    console.warn('[mediaLibrary] createObjectURL unavailable:', err);
  }
  return '';
};

// ── Probing, thumbnails, proxies ─────────────────────────────────────────────

export interface ProbedMetadata {
  duration?: number;
  width?: number;
  height?: number;
}

const loadElementMetadata = (
  el: HTMLVideoElement | HTMLAudioElement,
  url: string,
  timeoutMs = 8000,
): Promise<ProbedMetadata> =>
  new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve({}), timeoutMs);
    el.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const meta: ProbedMetadata = {};
      if (Number.isFinite(el.duration) && el.duration > 0) meta.duration = el.duration;
      if ('videoWidth' in el && el.videoWidth > 0) {
        meta.width = el.videoWidth;
        meta.height = el.videoHeight;
      }
      resolve(meta);
    };
    el.onerror = () => {
      window.clearTimeout(timer);
      resolve({});
    };
    el.src = url;
  });

/** Best-effort duration / dimensions for a video or audio blob. */
export const probeMediaMetadata = async (
  blob: Blob,
  kind: MediaType,
): Promise<ProbedMetadata> => {
  try {
    if (typeof document === 'undefined') return {};
    const url = blobToObjectUrl(blob);
    if (!url) return {};
    try {
      if (kind === 'image') {
        const img = new Image();
        const dims = await new Promise<{ width: number; height: number } | null>((resolve) => {
          const timer = window.setTimeout(() => resolve(null), 8000);
          img.onload = () => {
            window.clearTimeout(timer);
            resolve({ width: img.naturalWidth, height: img.naturalHeight });
          };
          img.onerror = () => {
            window.clearTimeout(timer);
            resolve(null);
          };
          img.src = url;
        });
        return dims ? { width: dims.width, height: dims.height } : {};
      }
      const el =
        kind === 'video' ? document.createElement('video') : document.createElement('audio');
      el.preload = 'metadata';
      el.muted = true;
      return await loadElementMetadata(el, url);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return {};
  }
};

/** Best-effort thumbnail data URL (video frame / downscaled image). */
export const generateThumbnail = async (
  blob: Blob,
  kind: MediaType,
  maxWidth = 320,
): Promise<string | null> => {
  try {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const url = blobToObjectUrl(blob);
    if (!url) return null;
    try {
      if (kind === 'image') {
        const img = new Image();
        const loaded = await new Promise<boolean>((resolve) => {
          const timer = window.setTimeout(() => resolve(false), 8000);
          img.onload = () => {
            window.clearTimeout(timer);
            resolve(true);
          };
          img.onerror = () => {
            window.clearTimeout(timer);
            resolve(false);
          };
          img.src = url;
        });
        if (!loaded) return null;
        const scale = Math.min(1, maxWidth / img.naturalWidth);
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', 0.72);
      }
      if (kind !== 'video') return null;
      const video = document.createElement('video');
      video.muted = true;
      video.preload = 'auto';
      const ready = await new Promise<boolean>((resolve) => {
        const timer = window.setTimeout(() => resolve(false), 10000);
        video.onloadeddata = () => {
          window.clearTimeout(timer);
          resolve(true);
        };
        video.onerror = () => {
          window.clearTimeout(timer);
          resolve(false);
        };
        video.src = url;
      });
      if (!ready || video.videoWidth === 0) return null;
      try {
        video.currentTime = Math.min(0.5, (video.duration || 1) / 2);
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(() => resolve(), 3000);
          video.onseeked = () => {
            window.clearTimeout(timer);
            resolve();
          };
        });
      } catch {
        // First frame is good enough.
      }
      const scale = Math.min(1, maxWidth / video.videoWidth);
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.72);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
};

export interface ProxyOptions {
  /** Target width for the proxy (default 640). */
  maxWidth?: number;
  /** Target bitrate in bits/sec (default 800k). */
  videoBitsPerSecond?: number;
  /** Only generate a proxy when the source is at least this large. */
  minSourceBytes?: number;
}

/**
 * Generate a lower-resolution playback proxy for a video blob, for
 * devices that struggle with large files. Draws the source into a
 * downscaled canvas, records it with MediaRecorder, and returns the
 * proxy blob. Returns null when the browser cannot do it (no
 * MediaRecorder / captureStream) or the recording fails — the caller
 * then plays the original.
 */
export const generateProxy = async (
  blob: Blob,
  options: ProxyOptions = {},
): Promise<Blob | null> => {
  const { maxWidth = 640, videoBitsPerSecond = 800_000, minSourceBytes = 0 } = options;
  try {
    if (blob.size < minSourceBytes) return null;
    if (typeof document === 'undefined') return null;
    if (typeof MediaRecorder === 'undefined') return null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const captureStream = (
      canvas as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream }
    ).captureStream;
    if (typeof captureStream !== 'function') return null;
    const url = blobToObjectUrl(blob);
    if (!url) return null;
    try {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      const ready = await new Promise<boolean>((resolve) => {
        const timer = window.setTimeout(() => resolve(false), 15000);
        video.onloadedmetadata = () => {
          window.clearTimeout(timer);
          resolve(true);
        };
        video.onerror = () => {
          window.clearTimeout(timer);
          resolve(false);
        };
        video.src = url;
      });
      if (!ready || video.videoWidth === 0) return null;
      const scale = Math.min(1, maxWidth / video.videoWidth);
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const stream = captureStream.call(canvas, 30);
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      const done = new Promise<Blob | null>((resolve) => {
        recorder.onstop = () => {
          resolve(chunks.length > 0 ? new Blob(chunks, { type: 'video/webm' }) : null);
        };
        recorder.onerror = () => resolve(null);
        window.setTimeout(() => {
          if (recorder.state !== 'inactive') recorder.stop();
        }, Math.max(1000, (video.duration || 10) * 1000 + 2000));
      });
      const draw = () => {
        if (video.ended || video.paused) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        requestAnimationFrame(draw);
      };
      recorder.start(250);
      await video.play().catch(() => undefined);
      draw();
      return await done;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
};

/** Encode decoded PCM into a 16-bit WAV blob (for audio extraction). */
const encodeWav = (audioBuffer: AudioBuffer): Blob => {
  const channels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const length = audioBuffer.length * channels * 2;
  const buffer = new ArrayBuffer(44 + length);
  const view = new DataView(buffer);
  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeString(0, 'RIFF');
  view.setUint32(4, 36 + length, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, length, true);
  const channelData: Float32Array[] = [];
  for (let c = 0; c < channels; c += 1) channelData.push(audioBuffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < audioBuffer.length; i += 1) {
    for (let c = 0; c < channels; c += 1) {
      const sample = Math.max(-1, Math.min(1, channelData[c][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
};

/**
 * Extract the audio track of a video blob as a WAV file. Returns null
 * when the browser cannot decode the audio — extraction is best-effort.
 */
export const extractAudio = async (blob: Blob): Promise<Blob | null> => {
  try {
    const AudioContextCtor =
      typeof window !== 'undefined'
        ? window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (!AudioContextCtor) return null;
    const buffer = await blobToArrayBuffer(blob);
    const ctx = new AudioContextCtor();
    try {
      const decoded = await ctx.decodeAudioData(buffer);
      return encodeWav(decoded);
    } finally {
      await ctx.close().catch(() => undefined);
    }
  } catch {
    return null;
  }
};

// ── Import ───────────────────────────────────────────────────────────────────

/**
 * Read a picked file into memory exactly once.
 *
 * A `File` handed over by a file picker is not a plain byte array: on Android
 * it can be backed by a `content://` URI that allows a single open, and the
 * reference is released when the input is reset, when the picker activity is
 * torn down, or after a few concurrent reads. Every later read then throws
 * `NotReadableError` ("The requested file could not be read, typically due to
 * permission problems that have occurred after a reference to a file was
 * acquired"), which is what an operator sees as a dead end after picking a
 * video. Copying the bytes once up front makes the rest of the import
 * (hash, probe, thumbnail, proxy, store) read from memory, so it cannot fail
 * on a stale reference.
 */
const materializeFile = async (file: File): Promise<Blob> => {
  const type = file.type || 'application/octet-stream';
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const buffer = await blobToArrayBuffer(file);
      return new Blob([buffer], { type });
    } catch (err) {
      lastError = err;
      // A transient read failure is worth one more try before giving up.
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }
  throw lastError ?? new Error('Could not read the file');
};

const isUnreadableFileError = (err: unknown): boolean => {
  const name = (err as { name?: unknown } | null)?.name;
  const message = err instanceof Error ? err.message : String(err ?? '');
  return (
    name === 'NotReadableError' ||
    name === 'NotFoundError' ||
    /could not be read|could not be accessed|permission problems|not readable/i.test(message)
  );
};

/** Turn a raw DOMException / storage error into something an operator can act on. */
export const describeImportError = (err: unknown): string => {
  if (isUnreadableFileError(err)) {
    return "That file couldn't be opened. Pick it again from your device, and if it lives in cloud storage, download it to the device first.";
  }
  const message = err instanceof Error ? err.message : '';
  if (/quota|storage/i.test(message)) {
    return 'The device is out of local storage for media. Free up space and try again.';
  }
  if (message && !/^[A-Z][a-z]+Error/.test(message)) return message;
  return 'That file could not be imported. Try picking it again.';
};

export interface ImportResult {
  /** Items newly saved to the library. */
  imported: LibraryItemMeta[];
  /** Items that were already in the library (same content hash). */
  duplicates: LibraryItemMeta[];
  /** File names that could not be imported, with the reason. */
  failed: { name: string; reason: string }[];
}

export interface ImportOptions {
  folderId?: string | null;
  tags?: string[];
  productions?: string[];
  /** Generate a playback proxy for videos (default true, best-effort). */
  proxy?: boolean;
  /** Minimum source size before a proxy is attempted (default 5 MB). */
  proxyMinBytes?: number;
}

/**
 * Import files into the permanent library: hash + duplicate check,
 * probe metadata, thumbnail, optional proxy, then persist the blob in
 * IndexedDB. Never throws — failures are reported per file.
 */
export const importMediaFiles = async (
  files: File[] | FileList,
  options: ImportOptions = {},
): Promise<ImportResult> => {
  const result: ImportResult = { imported: [], duplicates: [], failed: [] };
  const list = Array.from(files);
  for (const file of list) {
    try {
      const kind = mediaKindFromFile(file);
      if (!kind) {
        result.failed.push({ name: file.name, reason: 'Unsupported file type' });
        continue;
      }
      // One read, then everything works off memory (see materializeFile).
      const source = await materializeFile(file);
      const hash = await hashBlob(source);
      const existing = await findMediaByHash(hash);
      if (existing) {
        result.duplicates.push(existing);
        continue;
      }
      const id = newLibraryId();
      const [meta, thumbnail] = await Promise.all([
        probeMediaMetadata(source, kind),
        generateThumbnail(source, kind),
      ]);
      let proxy: Blob | null = null;
      if (kind === 'video' && options.proxy !== false) {
        proxy = await generateProxy(source, { minSourceBytes: options.proxyMinBytes ?? 5_000_000 });
      }
      const fields: Partial<LibraryFields> = {
        folderId: options.folderId ?? null,
        hash,
        duration: meta.duration ?? null,
        width: meta.width ?? null,
        height: meta.height ?? null,
        thumbnail,
        tags: options.tags ?? [],
        productions: options.productions ?? [],
        source: 'local',
      };
      const ok = await saveLibraryMedia({ id, name: file.name, blob: source, proxy, fields });
      if (!ok) {
        result.failed.push({ name: file.name, reason: 'Could not save to local storage' });
        continue;
      }
      const saved = (await listLibraryItems()).find((item) => item.id === id);
      if (saved) result.imported.push(saved);
    } catch (err) {
      result.failed.push({ name: file.name, reason: describeImportError(err) });
    }
  }
  return result;
};

/** Extract a video item's audio and save it as a new library audio item. */
export const extractAudioToLibrary = async (
  itemId: string,
): Promise<LibraryItemMeta | null> => {
  const item = await getLibraryItem(itemId);
  if (!item) return null;
  const wav = await extractAudio(item.blob);
  if (!wav) return null;
  const baseName = item.name.replace(/\.[^.]+$/, '');
  const id = newLibraryId();
  const hash = await hashBlob(wav);
  const existing = await findMediaByHash(hash);
  if (existing) return existing;
  const ok = await saveLibraryMedia({
    id,
    name: `${baseName} (audio).wav`,
    blob: wav,
    fields: {
      hash,
      folderId: item.folderId,
      tags: [...item.tags, 'extracted-audio'],
      productions: item.productions,
      source: 'local',
    },
  });
  if (!ok) return null;
  return (await listLibraryItems()).find((entry) => entry.id === id) ?? null;
};

// ── Search / filter ──────────────────────────────────────────────────────────

export interface LibraryFilter {
  query?: string;
  folderId?: string | null | 'all' | 'unsorted';
  kind?: MediaType | 'all';
  playlistItemIds?: string[] | null;
}

/** Case-insensitive match over name, tags and productions. */
export const searchLibraryItems = (
  items: LibraryItemMeta[],
  filter: LibraryFilter,
): LibraryItemMeta[] => {
  const query = (filter.query ?? '').trim().toLowerCase();
  return items.filter((item) => {
    if (filter.kind && filter.kind !== 'all') {
      if (mediaKindFromMime(item.type) !== filter.kind) return false;
    }
    if (filter.folderId === 'unsorted') {
      if (item.folderId) return false;
    } else if (filter.folderId && filter.folderId !== 'all') {
      if (item.folderId !== filter.folderId) return false;
    }
    if (filter.playlistItemIds) {
      if (!filter.playlistItemIds.includes(item.id)) return false;
    }
    if (query) {
      const haystack = [item.name, ...item.tags, ...item.productions]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
};

// ── Rehydration ──────────────────────────────────────────────────────────────

/**
 * Load every persisted library item as a playable `MediaAsset`: the blob
 * is read back out of IndexedDB and a fresh object URL minted for this
 * session, so media survives a reload (the old temp-URL bin lost it).
 * Items whose type the bin does not handle are skipped here — they
 * still exist in the library store and the library UI lists them.
 */
export const loadLibraryAssets = async (): Promise<MediaAsset[]> => {
  const items = await listLibraryItems();
  const assets: MediaAsset[] = [];
  for (const item of items) {
    const kind = mediaKindFromMime(item.type);
    if (!kind) continue;
    const record = await getMedia(item.id);
    if (!record) continue;
    const url = blobToObjectUrl(record.blob);
    if (!url) continue;
    assets.push({
      id: item.id,
      type: kind,
      url,
      name: item.name,
      libraryId: item.id,
      persistent: true,
    });
  }
  return assets;
};
