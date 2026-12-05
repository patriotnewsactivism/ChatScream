/**
 * recordingService — client API for the recording/DVR system
 * (Assembly Bible Phase 3, item 13).
 *
 * Talks to the account API (/api/recordings) for listing, registering,
 * deleting and transcript downloads, and to the relay for server-side
 * trim/preview jobs that need the stored object.
 */

import { apiRequest, getApiBaseUrl } from './apiClient';
import { getCurrentSessionToken } from './backend';
import type { TranscriptChunk } from '../hooks/useStreamTranscript';

export interface CloudRecording {
  id: string;
  title: string;
  url: string;
  storageKey: string;
  audioStorageKey?: string;
  audioUrl?: string;
  sizeBytes: number;
  durationSeconds: number;
  format: string;
  createdAt: string;
  expiresAt?: string | null;
  retentionDays?: number;
  hasTranscript?: boolean;
  destinations?: string[];
}

export interface RecordingStorageSummary {
  plan: string;
  quotaBytes: number;
  usedBytes: number;
  remainingBytes: number;
  cloudRecordingAllowed: boolean;
  retentionDays: number;
}

export interface RecoveredRecordingManifest {
  recordingId: string;
  userId: string;
  storageKey: string;
  url: string;
  sizeBytes: number;
  durationSeconds: number;
  startedAt: string;
  recoveredAt?: string;
}

export const getRelayBaseUrl = (): string => {
  const configured = String(import.meta.env.VITE_RELAY_BASE_URL || '').trim();
  return (configured || 'https://chatscream-relay.onrender.com').replace(/\/$/, '');
};

export interface ListRecordingsResult {
  recordings: CloudRecording[];
  storage: RecordingStorageSummary;
  retention?: { removed: Array<{ id: string; storageKey: string; audioStorageKey: string | null }> };
}

export const listRecordings = async (): Promise<ListRecordingsResult> => {
  const token = getCurrentSessionToken();
  return apiRequest<ListRecordingsResult>('/api/recordings', { token: token || undefined });
};

export interface RegisterRecordingInput {
  id: string;
  title?: string;
  url: string;
  storageKey: string;
  audioStorageKey?: string;
  audioUrl?: string;
  sizeBytes: number;
  durationSeconds: number;
  format?: string;
  createdAt?: string;
  destinations?: string[];
  transcript?: TranscriptChunk[];
}

export const registerRecording = async (input: RegisterRecordingInput): Promise<CloudRecording> => {
  const token = getCurrentSessionToken();
  const { recording } = await apiRequest<{ recording: CloudRecording }>('/api/recordings', {
    method: 'POST',
    token: token || undefined,
    body: input,
  });
  return recording;
};

/**
 * Register a crash-recovered recording the relay uploaded at startup.
 * The relay hands the client the manifest; the client registers it with
 * its own token (the relay never persists auth tokens).
 */
export const registerRecoveredRecording = async (
  manifest: RecoveredRecordingManifest,
): Promise<CloudRecording> =>
  registerRecording({
    id: manifest.recordingId,
    title: `Recovered recording ${new Date(manifest.startedAt).toLocaleString()}`,
    url: manifest.url,
    storageKey: manifest.storageKey,
    sizeBytes: manifest.sizeBytes,
    durationSeconds: manifest.durationSeconds,
    format: 'mp4',
    createdAt: manifest.startedAt,
    destinations: [],
  });

export const deleteRecording = async (id: string): Promise<{ deleted: string; storageDeleted: boolean }> => {
  const token = getCurrentSessionToken();
  return apiRequest<{ deleted: string; storageDeleted: boolean }>(
    `/api/recordings?id=${encodeURIComponent(id)}`,
    { method: 'DELETE', token: token || undefined },
  );
};

/** Download a stored transcript (WebVTT or SRT) as text. */
export const fetchTranscript = async (id: string, format: 'vtt' | 'srt'): Promise<string> => {
  const token = getCurrentSessionToken();
  const base = getApiBaseUrl();
  const url = `${base}/api/recordings?id=${encodeURIComponent(id)}&format=${format}`;
  const response = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new Error(`Transcript download failed (${response.status}).`);
  return response.text();
};

export interface TrimResult {
  recordingId: string;
  storageKey: string;
  url: string;
  sizeBytes: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  format: string;
}

/** Server-side trim of a stored recording; returns the new derivative. */
export const trimRecording = async (
  key: string,
  startSeconds: number,
  endSeconds: number,
  title?: string,
): Promise<TrimResult> => {
  const token = getCurrentSessionToken();
  if (!token) throw new Error('You must be signed in to trim a recording.');
  const response = await fetch(`${getRelayBaseUrl()}/recordings/trim`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, startSeconds, endSeconds, title }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || `Trim failed (${response.status}).`);
  return data as TrimResult;
};

export interface PreviewResult {
  recordingId: string;
  previewKey: string;
  previewUrl: string;
  previewSizeBytes: number;
  previewSeconds: number;
  posterKey: string;
  posterUrl: string;
  atSeconds: number;
  durationSeconds: number;
}

/** Server-side preview (short clip + poster frame) for a stored recording. */
export const previewRecording = async (
  key: string,
  atSeconds = 0,
  previewSeconds = 15,
): Promise<PreviewResult> => {
  const token = getCurrentSessionToken();
  if (!token) throw new Error('You must be signed in to preview a recording.');
  const response = await fetch(`${getRelayBaseUrl()}/recordings/preview`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, atSeconds, previewSeconds }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || `Preview failed (${response.status}).`);
  return data as PreviewResult;
};
