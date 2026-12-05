/**
 * journalism — client API + types for the journalism workspace
 * (Assembly Bible Phase 6, item 24).
 *
 * All calls go through services/apiClient (never ad-hoc fetch) with the
 * session token from services/backend. Research notes are never attached
 * to a broadcast or public-export payload: stripProtectedFields() is
 * applied client-side as well as server-side, so a bug on either side
 * alone cannot leak a note.
 */

import { apiRequest } from './apiClient';
import { getCurrentSessionToken } from './backend';

export interface JournalismCase {
  id: string;
  userId: string;
  title: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentHighlight {
  id: string;
  text: string;
  startOffset: number;
  endOffset: number;
  linkedTimestamp: number | null;
  linkedMarkerId: string | null;
  createdBy: string;
  createdAt: string;
}

export interface SourceDocument {
  id: string;
  caseId: string;
  userId: string;
  title: string;
  originalName: string;
  mimeType: string;
  bytes: number;
  storedPath: string;
  textAvailable: boolean;
  textContent: string | null;
  highlights: DocumentHighlight[];
  createdAt: string;
}

export interface EvidenceMarkerRecord {
  id: string;
  caseId: string;
  userId: string;
  label: string;
  timestamp: number;
  documentId: string | null;
  highlightId: string | null;
  createdAt: string;
}

export interface TimelineEvent {
  id: string;
  caseId: string;
  userId: string;
  title: string;
  description: string;
  atSeconds: number;
  markerId: string | null;
  documentId: string | null;
  createdAt: string;
}

export interface ResearchNote {
  id: string;
  caseId: string;
  userId: string;
  body: string;
  linkedTimestamp: number | null;
  linkedMarkerId: string | null;
  protected: true;
  createdAt: string;
}

export interface TranscriptChunkRecord {
  id: string;
  caseId: string;
  userId: string;
  text: string;
  timestamp: number;
  createdAt: string;
}

export interface ArchiveManifest {
  recordingId: string;
  title: string;
  algorithm: 'sha256';
  hash: string;
  bytes: number;
  sourcePath: string;
  archivedPath: string;
  preservedBy: string;
  preservedAt: string;
  immutable: true;
}

export interface ArchiveVerification extends ArchiveManifest {
  ok: boolean;
  actualHash?: string;
  actualBytes?: number;
  verifiedAt: string;
  reason?: string;
}

export interface RedactionRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  startSeconds?: number;
  endSeconds?: number;
  label?: string;
}

export interface RedactionRecord {
  id: string;
  caseId: string | null;
  userId: string;
  recordingId: string;
  regions: RedactionRegion[];
  stripMetadata: boolean;
  redactedMetadata: Record<string, unknown> | null;
  outputPath: string;
  sourceHash: string;
  createdAt: string;
}

export const formatTimestamp = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
};

/**
 * Keys that must never leave the journalism workspace. Mirrors
 * PROTECTED_EXPORT_KEYS in server/services/journalism.js — keep the two
 * lists in sync.
 */
export const PROTECTED_EXPORT_KEYS = [
  'notes',
  'protectedNotes',
  'researchNotes',
  'internalNotes',
  'sourceContacts',
  'sourceIdentity',
  'sourceName',
] as const;

/** Deep-strip protected keys from any payload before broadcast/export. */
export const stripProtectedFields = <T>(value: T, depth = 0): T => {
  if (depth > 10) return '[redacted]' as T;
  if (Array.isArray(value)) {
    return value.map((item) => stripProtectedFields(item, depth + 1)) as T;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !(PROTECTED_EXPORT_KEYS as readonly string[]).includes(key))
        .map(([key, item]) => [key, stripProtectedFields(item, depth + 1)]),
    ) as T;
  }
  return value;
};

/** Client-side guard: never hand research notes to a broadcast destination. */
export const sanitizeForBroadcast = <T>(payload: T): T => stripProtectedFields(payload);

const call = <T>(path: string, options: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown } = {}) => {
  const token = getCurrentSessionToken();
  if (!token) return Promise.reject(new Error('You must be signed in to use the journalism workspace.'));
  return apiRequest<T>(path, { method: options.method || 'GET', body: options.body, token });
};

export const journalismApi = {
  listCases: () => call<{ cases: JournalismCase[] }>('/api/journalism/cases'),
  createCase: (title: string, description = '') =>
    call<{ case: JournalismCase }>('/api/journalism/cases', {
      method: 'POST',
      body: { title, description },
    }),
  getCase: (caseId: string) =>
    call<{ case: JournalismCase; counts: Record<string, number> }>(`/api/journalism/cases/${caseId}`),
  deleteCase: (caseId: string) =>
    call<{ success: boolean }>(`/api/journalism/cases/${caseId}`, { method: 'DELETE' }),

  listDocuments: (caseId: string) =>
    call<{ documents: SourceDocument[] }>(`/api/journalism/cases/${caseId}/documents`),
  uploadDocument: async (caseId: string, file: File, title?: string) => {
    const token = getCurrentSessionToken();
    if (!token) throw new Error('You must be signed in to use the journalism workspace.');
    const form = new FormData();
    form.append('file', file);
    if (title) form.append('title', title);
    const response = await fetch(`/api/journalism/cases/${caseId}/documents`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(detail || `Document upload failed (${response.status}).`);
    }
    return (await response.json()) as { document: SourceDocument };
  },
  addHighlight: (caseId: string, docId: string, highlight: Omit<DocumentHighlight, 'id' | 'createdBy' | 'createdAt'>) =>
    call<{ highlight: DocumentHighlight }>(
      `/api/journalism/cases/${caseId}/documents/${docId}/highlights`,
      { method: 'POST', body: highlight },
    ),
  removeHighlight: (caseId: string, docId: string, highlightId: string) =>
    call<{ success: boolean }>(
      `/api/journalism/cases/${caseId}/documents/${docId}/highlights/${highlightId}`,
      { method: 'DELETE' },
    ),

  listMarkers: (caseId: string) =>
    call<{ markers: EvidenceMarkerRecord[] }>(`/api/journalism/cases/${caseId}/markers`),
  addMarker: (caseId: string, marker: { label: string; timestamp: number; documentId?: string | null; highlightId?: string | null }) =>
    call<{ marker: EvidenceMarkerRecord }>(`/api/journalism/cases/${caseId}/markers`, {
      method: 'POST',
      body: marker,
    }),
  removeMarker: (caseId: string, markerId: string) =>
    call<{ success: boolean }>(`/api/journalism/cases/${caseId}/markers/${markerId}`, {
      method: 'DELETE',
    }),

  addTranscriptChunks: (caseId: string, chunks: { text: string; timestamp: number }[]) =>
    call<{ added: number }>(`/api/journalism/cases/${caseId}/transcript/chunks`, {
      method: 'POST',
      body: { chunks },
    }),
  listTranscript: (caseId: string) =>
    call<{ chunks: TranscriptChunkRecord[] }>(`/api/journalism/cases/${caseId}/transcript`),

  listTimeline: (caseId: string) =>
    call<{ events: TimelineEvent[] }>(`/api/journalism/cases/${caseId}/timeline`),
  addTimelineEvent: (
    caseId: string,
    event: { title: string; description?: string; atSeconds: number; markerId?: string | null; documentId?: string | null },
  ) =>
    call<{ event: TimelineEvent }>(`/api/journalism/cases/${caseId}/timeline`, {
      method: 'POST',
      body: event,
    }),
  removeTimelineEvent: (caseId: string, eventId: string) =>
    call<{ success: boolean }>(`/api/journalism/cases/${caseId}/timeline/${eventId}`, {
      method: 'DELETE',
    }),

  listNotes: (caseId: string) =>
    call<{ notes: ResearchNote[] }>(`/api/journalism/cases/${caseId}/notes`),
  addNote: (caseId: string, note: { body: string; linkedTimestamp?: number | null; linkedMarkerId?: string | null }) =>
    call<{ note: ResearchNote }>(`/api/journalism/cases/${caseId}/notes`, {
      method: 'POST',
      body: note,
    }),
  removeNote: (caseId: string, noteId: string) =>
    call<{ success: boolean }>(`/api/journalism/cases/${caseId}/notes/${noteId}`, {
      method: 'DELETE',
    }),

  exportEvidence: async (caseId: string, format: 'text' | 'json' = 'text') => {
    const token = getCurrentSessionToken();
    if (!token) throw new Error('You must be signed in to use the journalism workspace.');
    const response = await fetch(`/api/journalism/cases/${caseId}/export?format=${format}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`Evidence export failed (${response.status}).`);
    return format === 'json' ? response.json() : response.text();
  },

  hashRecording: (recordingId: string, sourcePath: string) =>
    call<{ integrity: { algorithm: string; hash: string; bytes: number; recordingId: string } }>(
      `/api/journalism/recordings/${recordingId}/hash`,
      { method: 'POST', body: { sourcePath } },
    ),
  preserveRecording: (recordingId: string, sourcePath: string, title = '', caseId?: string) =>
    call<{ archive: ArchiveManifest }>(`/api/journalism/archive/${recordingId}/preserve`, {
      method: 'POST',
      body: { sourcePath, title, caseId },
    }),
  verifyArchive: (recordingId: string) =>
    call<{ verification: ArchiveVerification }>(`/api/journalism/archive/${recordingId}/verify`),
  getArchive: (recordingId: string) =>
    call<{ archive: ArchiveManifest }>(`/api/journalism/archive/${recordingId}`),
  redactRecording: (recordingId: string, regions: RedactionRegion[], stripMetadata = true, caseId?: string) =>
    call<{ redaction: RedactionRecord }>(`/api/journalism/archive/${recordingId}/redact`, {
      method: 'POST',
      body: { regions, stripMetadata, caseId },
    }),
  listRedactions: (recordingId: string, caseId?: string) =>
    call<{ redactions: RedactionRecord[] }>(
      `/api/journalism/archive/${recordingId}/redactions${caseId ? `?caseId=${encodeURIComponent(caseId)}` : ''}`,
    ),
};
