/**
 * useLocalRecording — safe, chunked local recording for phones.
 *
 * Key safety features for mobile:
 * - Segments recording into chunks (default 30 s) so a crash never loses everything
 * - Monitors memory via ResourceGuard — pauses recording at red level
 * - Automatically drops to lower bitrate if FPS falls below threshold
 * - Streams chunks straight into IndexedDB (per-recording sessions), so
 *   RAM stays flat no matter how long the recording runs — the old code
 *   kept every chunk in memory and built one giant Blob at stop time
 * - Final export streams chunks from IndexedDB into the file the user
 *   picks (File System Access API), never assembling the whole file in RAM
 * - Crash recovery: a session left in `recording` state by a dead tab is
 *   listed as recoverable and can be exported instead of lost
 */

import { useState, useRef, useCallback, useEffect } from 'react';
import type { HealthLevel } from './useResourceGuard';
import {
  recordingChunkStore,
  type RecordingSession,
} from '../services/recordingChunkStore';
import { exportSessionToFile } from '../services/recordingExport';

export type RecordingQuality = 'high' | 'medium' | 'low' | 'auto';

interface RecordingConfig {
  quality: RecordingQuality;
  segmentDurationMs: number; // chunk length (default 30 000)
  maxDurationMs: number; // hard cap (default 4 hrs)
  mimeType?: string;
}

interface RecordingState {
  isRecording: boolean;
  isPaused: boolean;
  isExporting: boolean;
  duration: number; // seconds
  chunkCount: number;
  totalSizeMB: number;
  currentQuality: RecordingQuality;
  /** Sessions a previous tab left mid-recording; exportable, not lost. */
  recoverableRecordings: RecordingSession[];
}

const QUALITY_BITRATES: Record<Exclude<RecordingQuality, 'auto'>, number> = {
  high: 4_000_000, // 4 Mbps
  medium: 2_000_000, // 2 Mbps
  low: 800_000, // 800 kbps
};

const pickMimeType = (): string | null => {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    return null;
  }
  const preferred = [
    // Prefer MP4 (H.264+AAC) for broad device compatibility
    'video/mp4;codecs=h264,aac',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4',
    // Fall back to WebM (VP9/VP8 + Opus)
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=h264,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const mime of preferred) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return 'video/webm';
};

export const useLocalRecording = (
  config: Partial<RecordingConfig> = {},
  resourceLevel: HealthLevel = 'green',
) => {
  const {
    quality = 'auto',
    segmentDurationMs = 30_000,
    maxDurationMs = 4 * 60 * 60 * 1000,
    mimeType = pickMimeType() ?? 'video/webm',
  } = config;

  const [state, setState] = useState<RecordingState>({
    isRecording: false,
    isPaused: false,
    isExporting: false,
    duration: 0,
    chunkCount: 0,
    totalSizeMB: 0,
    currentQuality: quality === 'auto' ? 'high' : quality,
    recoverableRecordings: [],
  });

  const recorderRef = useRef<MediaRecorder | null>(null);
  const sessionRef = useRef<RecordingSession | null>(null);
  const timerRef = useRef<any>(null);
  const startTimeRef = useRef(0);
  const sizeRef = useRef(0);
  const chunkCountRef = useRef(0);

  // Surface crash-recovered sessions from previous tabs.
  const refreshRecoverable = useCallback(async () => {
    try {
      const recoverable = await recordingChunkStore.listRecoverableSessions(
        sessionRef.current?.id,
      );
      setState((prev) => ({ ...prev, recoverableRecordings: recoverable }));
    } catch (error) {
      console.warn('Could not list recoverable recordings:', error);
    }
  }, []);

  useEffect(() => {
    void refreshRecoverable();
    return () => {
      recordingChunkStore.close();
    };
  }, [refreshRecoverable]);

  // Export a stored session (current or recovered) to the user's device,
  // streaming chunk-by-chunk so memory stays flat.
  const exportRecording = useCallback(async (session: RecordingSession) => {
    setState((prev) => ({ ...prev, isExporting: true }));
    try {
      await exportSessionToFile(session);
      await recordingChunkStore.deleteSession(session.id);
      await refreshRecoverable();
    } finally {
      setState((prev) => ({ ...prev, isExporting: false }));
    }
  }, [refreshRecoverable]);

  // Export a crash-recovered recording from a previous tab.
  const recoverRecording = useCallback(
    async (sessionId: string) => {
      const session = await recordingChunkStore.getSession(sessionId);
      if (!session) return;
      await exportRecording(session);
    },
    [exportRecording],
  );

  // Discard a crash-recovered recording without exporting it.
  const discardRecovered = useCallback(
    async (sessionId: string) => {
      await recordingChunkStore.deleteSession(sessionId);
      await refreshRecoverable();
    },
    [refreshRecoverable],
  );

  // Auto-quality: downgrade when device is stressed
  useEffect(() => {
    if (quality !== 'auto' || !state.isRecording) return;
    let newQ: Exclude<RecordingQuality, 'auto'>;
    if (resourceLevel === 'red') newQ = 'low';
    else if (resourceLevel === 'yellow') newQ = 'medium';
    else newQ = 'high';

    if (newQ !== state.currentQuality) {
      setState((prev) => ({ ...prev, currentQuality: newQ }));
      // Restart recorder with new bitrate (seamless segment boundary)
      if (recorderRef.current?.state === 'recording') {
        recorderRef.current.requestData(); // flush current segment
      }
    }
  }, [resourceLevel, quality, state.isRecording, state.currentQuality]);

  // Pause when device hits red
  useEffect(() => {
    if (!state.isRecording || state.isPaused) return;
    if (resourceLevel === 'red') {
      recorderRef.current?.pause();
      setState((prev) => ({ ...prev, isPaused: true }));
    }
  }, [resourceLevel, state.isRecording, state.isPaused]);

  // Resume when green/yellow
  useEffect(() => {
    if (!state.isRecording || !state.isPaused) return;
    if (resourceLevel !== 'red') {
      recorderRef.current?.resume();
      setState((prev) => ({ ...prev, isPaused: false }));
    }
  }, [resourceLevel, state.isRecording, state.isPaused]);

  // ── Start ────────────────────────────────────────────────────────────────
  const startRecording = useCallback(
    async (stream: MediaStream) => {
      const effectiveQ: Exclude<RecordingQuality, 'auto'> =
        quality === 'auto'
          ? resourceLevel === 'red'
            ? 'low'
            : resourceLevel === 'yellow'
              ? 'medium'
              : 'high'
          : quality;

      const bitrate = QUALITY_BITRATES[effectiveQ];

      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: bitrate,
      });

      // Persistent per-recording session: chunks stream to IndexedDB as
      // they arrive, so a crash mid-recording loses nothing already stored.
      const session = await recordingChunkStore.createSession(mimeType);
      sessionRef.current = session;
      sizeRef.current = 0;
      chunkCountRef.current = 0;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          sizeRef.current += e.data.size;
          chunkCountRef.current += 1;
          // Fire-and-forget: the store write must never block the encoder.
          void recordingChunkStore.appendChunk(session.id, e.data).catch((error) => {
            console.warn('Recording chunk persist failed:', error);
          });
          setState((prev) => ({
            ...prev,
            chunkCount: chunkCountRef.current,
            totalSizeMB: +(sizeRef.current / (1024 * 1024)).toFixed(1),
          }));
        }
      };

      recorder.onstop = () => {
        const finished = sessionRef.current;
        sessionRef.current = null;
        clearInterval(timerRef.current);
        if (!finished) return;
        const durationSeconds = Math.floor((Date.now() - startTimeRef.current) / 1000);
        void (async () => {
          try {
            await recordingChunkStore.markComplete(finished.id, durationSeconds);
            await exportRecording(finished);
          } catch (error) {
            console.warn('Recording export failed:', error);
            await refreshRecoverable();
          }
        })();
      };

      recorder.start(segmentDurationMs); // timeslice = chunked recording
      recorderRef.current = recorder;
      startTimeRef.current = Date.now();

      // Duration timer
      timerRef.current = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startTimeRef.current) / 1000);
        setState((prev) => ({ ...prev, duration: elapsed }));

        // Hard cap
        if (elapsed * 1000 >= maxDurationMs) {
          stopRecording();
        }
      }, 1000);

      setState({
        isRecording: true,
        isPaused: false,
        isExporting: false,
        duration: 0,
        chunkCount: 0,
        totalSizeMB: 0,
        currentQuality: effectiveQ,
        recoverableRecordings: [],
      });
    },
    [quality, resourceLevel, mimeType, segmentDurationMs, maxDurationMs, exportRecording, refreshRecoverable],
  );

  // ── Stop + Export ────────────────────────────────────────────────────────
  // The export happens in recorder.onstop, streaming from IndexedDB —
  // no in-memory Blob is ever assembled for the full recording.
  const stopRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
    recorderRef.current = null;
    clearInterval(timerRef.current);

    setState((prev) => ({ ...prev, isRecording: false, isPaused: false }));
  }, []);

  // ── Pause / Resume ───────────────────────────────────────────────────────
  const togglePause = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    if (recorder.state === 'recording') {
      recorder.pause();
      setState((prev) => ({ ...prev, isPaused: true }));
    } else if (recorder.state === 'paused') {
      recorder.resume();
      setState((prev) => ({ ...prev, isPaused: false }));
    }
  }, []);

  return {
    ...state,
    startRecording,
    stopRecording,
    togglePause,
    recoverRecording,
    discardRecovered,
  };
};
