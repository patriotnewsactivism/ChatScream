/**
 * recordingExport — stream a stored recording out to the user without
 * ever building the whole file in memory (Assembly Bible Phase 3, item 13).
 *
 * Preferred path: File System Access API — chunks stream from IndexedDB
 * straight into the file the user picked. Fallback (browsers without the
 * API, e.g. iOS Safari): assemble a Blob and trigger a download; the
 * caller is warned that long recordings may strain memory there.
 */

import { recordingChunkStore, type RecordingSession } from './recordingChunkStore';

export type ExportMethod = 'file-system' | 'blob-download';

export interface ExportResult {
  method: ExportMethod;
  bytes: number;
  fileName: string;
}

export const buildRecordingFileName = (prefix: string, ext: string): string =>
  `${prefix}-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.${ext}`;

const fileExtensionForMime = (mimeType: string): string =>
  mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';

interface FilePickerHandle {
  createWritable: () => Promise<{
    write: (data: Blob) => Promise<void>;
    close: () => Promise<void>;
    abort?: () => Promise<void>;
  }>;
}

const getSaveFilePicker = (): ((options: unknown) => Promise<FilePickerHandle>) | undefined =>
  (window as unknown as { showSaveFilePicker?: (options: unknown) => Promise<FilePickerHandle> })
    .showSaveFilePicker;

/**
 * Export one stored recording session to a file on the user's device.
 * Streams chunk-by-chunk; RAM stays flat regardless of recording length.
 */
export const exportSessionToFile = async (
  session: RecordingSession,
  suggestedName?: string,
): Promise<ExportResult> => {
  const ext = fileExtensionForMime(session.mimeType);
  const fileName = suggestedName || buildRecordingFileName('chatscream', ext);
  const showSaveFilePicker = typeof window !== 'undefined' ? getSaveFilePicker() : undefined;

  if (showSaveFilePicker) {
    const handle = await showSaveFilePicker({
      suggestedName: fileName,
      types: [
        {
          description: ext === 'mp4' ? 'MP4 video' : 'WebM video',
          accept: { [session.mimeType.split(';')[0]]: [`.${ext}`] },
        },
      ],
    });
    const writable = await handle.createWritable();
    let bytes = 0;
    try {
      await recordingChunkStore.streamChunks(session.id, async (chunk) => {
        bytes += chunk.size;
        await writable.write(chunk);
      });
      await writable.close();
    } catch (error) {
      try { await writable.abort?.(); } catch { /* abort is best-effort */ }
      throw error;
    }
    return { method: 'file-system', bytes, fileName };
  }

  // Fallback: Blob download. Only reached on browsers without the File
  // System Access API; long recordings can still strain memory here.
  const parts: Blob[] = [];
  let bytes = 0;
  await recordingChunkStore.streamChunks(session.id, (chunk) => {
    parts.push(chunk);
    bytes += chunk.size;
  });
  const blob = new Blob(parts, { type: session.mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { method: 'blob-download', bytes, fileName };
};

/** Download a text artifact (transcript VTT/SRT/txt) to the user's device. */
export const downloadTextFile = (fileName: string, text: string, mimeType = 'text/plain'): void => {
  const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};
