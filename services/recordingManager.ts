/**
 * recordingManager — programmatic recording control (local, cloud, or both).
 *
 * Assembly Bible Phase 3, item 13: the old implementation kept every
 * MediaRecorder chunk in an in-memory array and built one giant Blob at
 * stop time, and its "cloud upload" only set a fake URL. This version:
 *
 * - Streams chunks straight into IndexedDB (recordingChunkStore) as they
 *   arrive — memory stays flat for long recordings.
 * - Local save streams the stored chunks out through the File System
 *   Access API (no whole-file Blob).
 * - Cloud save uploads the stored chunks to the relay in bounded parts
 *   (POST /recordings/upload), where they are reassembled, exported to
 *   standardized MP4/H.264/AAC and registered — no giant Blob anywhere.
 */

import { getCurrentSessionToken } from './backend';
import {
  recordingChunkStore,
  type RecordingSession,
} from './recordingChunkStore';
import { exportSessionToFile, buildRecordingFileName } from './recordingExport';
import { getRelayBaseUrl } from './recordingService';

export interface Recording {
  id: string;
  userId: string;
  title: string;
  description?: string;
  startTime: Date;
  endTime?: Date;
  duration: number;
  fileSize: number;
  format: 'mp4' | 'mkv' | 'flv' | 'webm';
  resolution: string;
  bitrate: number;
  fps: number;
  audioCodec: string;
  videoCodec: string;
  status: 'recording' | 'processing' | 'completed' | 'failed';
  storageUrl?: string;
  storageKey?: string;
  /** IndexedDB chunk-session id holding this recording's chunks. */
  chunkSessionId?: string;
  thumbnailUrl?: string;
  destinations: string[];
  metadata: RecordingMetadata;
}

export interface RecordingMetadata {
  streamTitle?: string;
  streamDescription?: string;
  tags?: string[];
  category?: string;
  visibility: 'public' | 'unlisted' | 'private';
  chatLog?: boolean;
  overlays?: boolean;
}

export interface RecordingConfig {
  enabled: boolean;
  format: 'mp4' | 'mkv' | 'flv' | 'webm';
  quality: 'source' | 'high' | 'medium' | 'low';
  resolution: string;
  bitrate: number;
  fps: number;
  audioCodec: 'aac' | 'opus' | 'mp3';
  videoCodec: 'h264' | 'h265' | 'vp9' | 'av1';
  saveToCloud: boolean;
  saveToLocal: boolean;
  localPath?: string;
  includeChat: boolean;
  includeOverlays: boolean;
  autoSplitSize?: number;
  autoSplitDuration?: number;
}

/** Bytes per cloud-upload part (5 MB): bounded, resumable, streamable. */
export const CLOUD_UPLOAD_PART_BYTES = 5 * 1024 * 1024;

const DEFAULT_CONFIG: RecordingConfig = {
  enabled: true,
  format: 'mp4',
  quality: 'high',
  resolution: '1920x1080',
  bitrate: 6000,
  fps: 30,
  audioCodec: 'aac',
  videoCodec: 'h264',
  saveToCloud: true,
  saveToLocal: false,
  includeChat: true,
  includeOverlays: true,
};

export class RecordingManager {
  private recordings: Map<string, Recording> = new Map();
  private activeRecording: string | null = null;
  private config: RecordingConfig;
  private recordingInterval: number | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private chunkSession: RecordingSession | null = null;

  constructor(config?: Partial<RecordingConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  public async startRecording(
    stream: MediaStream,
    title: string,
    userId: string,
    destinations: string[],
    metadata?: Partial<RecordingMetadata>,
  ): Promise<{ success: boolean; recordingId?: string; error?: string }> {
    if (this.activeRecording) {
      return { success: false, error: 'Recording already in progress' };
    }

    try {
      console.log('🔴 Starting recording:', title);

      const recordingId = `rec_${Date.now()}`;
      const recording: Recording = {
        id: recordingId,
        userId,
        title,
        description: metadata?.streamDescription,
        startTime: new Date(),
        duration: 0,
        fileSize: 0,
        format: this.config.format,
        resolution: this.config.resolution,
        bitrate: this.config.bitrate,
        fps: this.config.fps,
        audioCodec: this.config.audioCodec,
        videoCodec: this.config.videoCodec,
        status: 'recording',
        destinations,
        metadata: {
          visibility: 'private',
          chatLog: this.config.includeChat,
          overlays: this.config.includeOverlays,
          ...metadata,
        },
      };

      this.recordings.set(recordingId, recording);
      this.activeRecording = recordingId;

      await this.initializeMediaRecorder(stream, recording);

      this.recordingInterval = window.setInterval(() => {
        this.updateRecordingProgress(recordingId);
      }, 1000);

      console.log('✅ Recording started:', recordingId);
      return { success: true, recordingId };
    } catch (error) {
      console.error('❌ Failed to start recording:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to start recording',
      };
    }
  }

  private async initializeMediaRecorder(stream: MediaStream, recording: Recording): Promise<void> {
    const mimeType = this.getMimeType(this.config.format);

    if (!MediaRecorder.isTypeSupported(mimeType)) {
      throw new Error(`Format ${this.config.format} not supported`);
    }

    this.mediaRecorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: this.config.bitrate * 1000,
    });

    // Persistent chunk session: chunks stream to IndexedDB, never to RAM.
    this.chunkSession = await recordingChunkStore.createSession(mimeType);
    recording.chunkSessionId = this.chunkSession.id;

    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0 && this.chunkSession) {
        recording.fileSize += event.data.size;
        void recordingChunkStore.appendChunk(this.chunkSession.id, event.data).catch((error) => {
          console.warn('Recording chunk persist failed:', error);
        });
      }
    };

    this.mediaRecorder.onstop = async () => {
      await this.finalizeRecording(recording.id);
    };

    this.mediaRecorder.onerror = (event) => {
      console.error('MediaRecorder error:', event);
      recording.status = 'failed';
    };

    this.mediaRecorder.start(1000);
  }

  private getMimeType(format: string): string {
    const mimeTypes: Record<string, string> = {
      mp4: 'video/mp4',
      webm: 'video/webm',
      mkv: 'video/x-matroska',
      flv: 'video/x-flv',
    };
    return mimeTypes[format] || 'video/webm';
  }

  private updateRecordingProgress(recordingId: string): void {
    const recording = this.recordings.get(recordingId);
    if (!recording || recording.status !== 'recording') return;

    recording.duration = Math.floor((Date.now() - recording.startTime.getTime()) / 1000);

    if (this.config.autoSplitDuration && recording.duration >= this.config.autoSplitDuration) {
      console.log('⏱️ Auto-splitting recording due to duration limit');
      void this.stopRecording(recordingId);
    }

    if (
      this.config.autoSplitSize &&
      recording.fileSize >= this.config.autoSplitSize * 1024 * 1024
    ) {
      console.log('💾 Auto-splitting recording due to file size limit');
      void this.stopRecording(recordingId);
    }
  }

  public async stopRecording(recordingId?: string): Promise<{
    success: boolean;
    recording?: Recording;
    error?: string;
  }> {
    const targetId = recordingId || this.activeRecording;
    if (!targetId) {
      return { success: false, error: 'No active recording' };
    }

    const recording = this.recordings.get(targetId);
    if (!recording) {
      return { success: false, error: 'Recording not found' };
    }

    try {
      console.log('⏹️ Stopping recording:', targetId);

      if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
        this.mediaRecorder.stop();
      }

      if (this.recordingInterval) {
        clearInterval(this.recordingInterval);
        this.recordingInterval = null;
      }

      recording.endTime = new Date();
      recording.status = 'processing';
      this.activeRecording = null;

      console.log('✅ Recording stopped:', targetId);
      return { success: true, recording };
    } catch (error) {
      console.error('❌ Failed to stop recording:', error);
      recording.status = 'failed';
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to stop recording',
      };
    }
  }

  private async finalizeRecording(recordingId: string): Promise<void> {
    const recording = this.recordings.get(recordingId);
    if (!recording) return;

    console.log('📦 Finalizing recording:', recordingId);

    try {
      const session = this.chunkSession;
      this.chunkSession = null;
      if (!session) throw new Error('Recording chunk session is missing.');
      await recordingChunkStore.markComplete(session.id, recording.duration);
      const stored = await recordingChunkStore.getSession(session.id);
      if (stored) recording.fileSize = stored.totalBytes;

      if (this.config.saveToLocal) {
        await this.saveToLocal(session, recording);
      }

      if (this.config.saveToCloud) {
        await this.uploadToCloud(session, recording);
      }

      // Every requested destination consumed the stored chunks; the
      // session can be deleted. A failed finalize keeps them for recovery.
      await recordingChunkStore.deleteSession(session.id).catch(() => {});
      recording.chunkSessionId = undefined;

      recording.status = 'completed';
      console.log('✅ Recording finalized:', recordingId);
    } catch (error) {
      console.error('❌ Failed to finalize recording:', error);
      recording.status = 'failed';
    }
  }

  private async saveToLocal(session: RecordingSession, recording: Recording): Promise<void> {
    console.log('💾 Saving recording to local storage...');
    const ext = this.config.format;
    await exportSessionToFile(session, buildRecordingFileName(
      recording.title.replace(/[^a-z0-9]/gi, '_') || 'chatscream',
      ext,
    ));
    console.log('✅ Recording saved locally');
  }

  /**
   * Real chunked cloud upload: stored chunks stream to the relay in
   * bounded parts (5 MB), the relay reassembles, exports MP4/H.264/AAC
   * and registers the recording. No whole-file Blob is ever built.
   */
  private async uploadToCloud(session: RecordingSession, recording: Recording): Promise<void> {
    console.log('☁️ Uploading recording to cloud storage...');

    const token = getCurrentSessionToken();
    if (!token) throw new Error('You must be signed in to save a recording to the cloud.');

    const relayBase = getRelayBaseUrl();
    const recordingId = recording.id;
    const stored = await recordingChunkStore.getSession(session.id);
    if (!stored) throw new Error('Recording chunk session is missing.');

    // Resume support: ask the relay which parts it already has.
    let uploadedParts = new Set<number>();
    try {
      const res = await fetch(
        `${relayBase}/recordings/upload?recordingId=${encodeURIComponent(recordingId)}&action=parts`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        uploadedParts = new Set<number>(Array.isArray(data.parts) ? data.parts : []);
      }
    } catch {
      uploadedParts = new Set<number>();
    }

    let part = 0;
    let partBytes = 0;
    let current: Blob[] = [];
    const flushPart = async () => {
      if (current.length === 0) return;
      const blob = new Blob(current, { type: stored.mimeType });
      current = [];
      const index = part;
      part += 1;
      if (uploadedParts.has(index)) return; // already on the relay
      const response = await fetch(
        `${relayBase}/recordings/upload?recordingId=${encodeURIComponent(recordingId)}&part=${index}`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
          body: blob,
        },
      );
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`Cloud upload part ${index} failed (${response.status}): ${detail}`);
      }
    };

    await recordingChunkStore.streamChunks(session.id, async (chunk) => {
      current.push(chunk);
      partBytes += chunk.size;
      if (partBytes >= CLOUD_UPLOAD_PART_BYTES) {
        await flushPart();
        partBytes = 0;
      }
    });
    await flushPart();

    const complete = await fetch(
      `${relayBase}/recordings/upload?recordingId=${encodeURIComponent(recordingId)}&action=complete&totalParts=${part}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          totalParts: part,
          title: recording.title,
          durationSeconds: recording.duration,
        }),
      },
    );
    const result = await complete.json().catch(() => ({}));
    if (!complete.ok) {
      throw new Error(result.message || `Cloud upload finalize failed (${complete.status}).`);
    }

    recording.storageKey = result.storageKey;
    recording.storageUrl = result.url || `https://storage.chatscream.com/recordings/${recording.userId}/${recording.id}.mp4`;
    recording.thumbnailUrl = undefined;

    console.log('✅ Recording uploaded to cloud:', result.storageKey);
  }

  public getRecording(recordingId: string): Recording | null {
    return this.recordings.get(recordingId) || null;
  }

  public getAllRecordings(userId?: string): Recording[] {
    const allRecordings = Array.from(this.recordings.values());
    return userId ? allRecordings.filter((r) => r.userId === userId) : allRecordings;
  }

  public getActiveRecording(): Recording | null {
    return this.activeRecording ? this.recordings.get(this.activeRecording) || null : null;
  }

  public async deleteRecording(recordingId: string): Promise<{
    success: boolean;
    error?: string;
  }> {
    const recording = this.recordings.get(recordingId);
    if (!recording) {
      return { success: false, error: 'Recording not found' };
    }

    if (recording.status === 'recording') {
      return { success: false, error: 'Cannot delete active recording' };
    }

    this.recordings.delete(recordingId);
    if (recording.chunkSessionId) {
      await recordingChunkStore.deleteSession(recording.chunkSessionId).catch(() => {});
    }
    if (this.chunkSession) {
      await recordingChunkStore.deleteSession(this.chunkSession.id).catch(() => {});
      this.chunkSession = null;
    }
    console.log('🗑️ Recording deleted:', recordingId);
    return { success: true };
  }

  public updateConfig(config: Partial<RecordingConfig>): void {
    this.config = { ...this.config, ...config };
    console.log('⚙️ Recording config updated');
  }

  public getConfig(): RecordingConfig {
    return { ...this.config };
  }

  public isRecording(): boolean {
    return this.activeRecording !== null;
  }

  public getRecordingDuration(): number {
    const recording = this.getActiveRecording();
    return recording ? recording.duration : 0;
  }

  public getRecordingSize(): number {
    const recording = this.getActiveRecording();
    return recording ? recording.fileSize : 0;
  }
}
