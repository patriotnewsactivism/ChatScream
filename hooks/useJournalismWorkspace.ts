/**
 * useJournalismWorkspace — state for the journalism workspace (item 24).
 *
 * Loads one case's bundle (documents, markers, transcript, timeline,
 * notes) from /api/journalism and keeps it in sync as the studio runs.
 * When the API is unreachable the workspace keeps working locally and
 * marks the affected items unsynced instead of losing them — a field
 * journalist mid-stream must never lose a marker to a network blip.
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import {
  journalismApi,
  type ArchiveManifest,
  type ArchiveVerification,
  type EvidenceMarkerRecord,
  type JournalismCase,
  type RedactionRecord,
  type RedactionRegion,
  type ResearchNote,
  type SourceDocument,
  type TimelineEvent,
  type TranscriptChunkRecord,
} from '../services/journalism';

export interface JournalismWorkspaceState {
  cases: JournalismCase[];
  activeCase: JournalismCase | null;
  documents: SourceDocument[];
  markers: EvidenceMarkerRecord[];
  transcript: TranscriptChunkRecord[];
  timeline: TimelineEvent[];
  notes: ResearchNote[];
  loading: boolean;
  error: string | null;
  unsynced: boolean;
  selectCase: (caseId: string | null) => Promise<void>;
  createCase: (title: string, description?: string) => Promise<JournalismCase | null>;
  refreshCases: () => Promise<void>;
  uploadDocument: (file: File, title?: string) => Promise<SourceDocument | null>;
  addHighlight: (
    docId: string,
    highlight: { text: string; startOffset: number; endOffset: number; linkedTimestamp?: number | null; linkedMarkerId?: string | null },
  ) => Promise<void>;
  removeHighlight: (docId: string, highlightId: string) => Promise<void>;
  addMarker: (label: string, timestamp: number) => Promise<void>;
  removeMarker: (markerId: string) => Promise<void>;
  addTranscriptChunks: (chunks: { text: string; timestamp: number }[]) => Promise<void>;
  addTimelineEvent: (title: string, atSeconds: number, description?: string) => Promise<void>;
  removeTimelineEvent: (eventId: string) => Promise<void>;
  addNote: (body: string, linkedTimestamp?: number | null) => Promise<void>;
  removeNote: (noteId: string) => Promise<void>;
  preserveRecording: (recordingId: string, sourcePath: string, title?: string) => Promise<ArchiveManifest | null>;
  verifyArchive: (recordingId: string) => Promise<ArchiveVerification | null>;
  redactRecording: (recordingId: string, regions: RedactionRegion[], stripMetadata?: boolean) => Promise<RedactionRecord | null>;
  exportEvidence: () => Promise<string | null>;
}

export const useJournalismWorkspace = (): JournalismWorkspaceState => {
  const [cases, setCases] = useState<JournalismCase[]>([]);
  const [activeCase, setActiveCase] = useState<JournalismCase | null>(null);
  const [documents, setDocuments] = useState<SourceDocument[]>([]);
  const [markers, setMarkers] = useState<EvidenceMarkerRecord[]>([]);
  const [transcript, setTranscript] = useState<TranscriptChunkRecord[]>([]);
  const [timeline, setTimeline] = useState<TimelineEvent[]>([]);
  const [notes, setNotes] = useState<ResearchNote[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsynced, setUnsynced] = useState(false);
  const activeCaseRef = useRef<JournalismCase | null>(null);
  activeCaseRef.current = activeCase;

  const refreshCases = useCallback(async () => {
    try {
      const { cases: loaded } = await journalismApi.listCases();
      setCases(loaded);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load journalism cases.');
    }
  }, []);

  const loadCaseBundle = useCallback(async (caseRecord: JournalismCase) => {
    setLoading(true);
    try {
      const [docs, markerList, chunks, events, noteList] = await Promise.all([
        journalismApi.listDocuments(caseRecord.id),
        journalismApi.listMarkers(caseRecord.id),
        journalismApi.listTranscript(caseRecord.id),
        journalismApi.listTimeline(caseRecord.id),
        journalismApi.listNotes(caseRecord.id),
      ]);
      setDocuments(docs.documents);
      setMarkers(markerList.markers);
      setTranscript(chunks.chunks);
      setTimeline(events.events);
      setNotes(noteList.notes);
      setUnsynced(false);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the case.');
    } finally {
      setLoading(false);
    }
  }, []);

  const selectCase = useCallback(
    async (caseId: string | null) => {
      if (!caseId) {
        setActiveCase(null);
        setDocuments([]);
        setMarkers([]);
        setTranscript([]);
        setTimeline([]);
        setNotes([]);
        return;
      }
      const found = cases.find((c) => c.id === caseId);
      if (!found) return;
      setActiveCase(found);
      await loadCaseBundle(found);
    },
    [cases, loadCaseBundle],
  );

  const createCase = useCallback(
    async (title: string, description = '') => {
      try {
        const { case: created } = await journalismApi.createCase(title, description);
        setCases((prev) => [created, ...prev]);
        setActiveCase(created);
        setDocuments([]);
        setMarkers([]);
        setTranscript([]);
        setTimeline([]);
        setNotes([]);
        setError(null);
        return created;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not create the case.');
        return null;
      }
    },
    [],
  );

  const uploadDocument = useCallback(
    async (file: File, title?: string) => {
      const current = activeCaseRef.current;
      if (!current) return null;
      try {
        const { document } = await journalismApi.uploadDocument(current.id, file, title);
        setDocuments((prev) => [document, ...prev]);
        setError(null);
        return document;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Document upload failed.');
        return null;
      }
    },
    [],
  );

  const addHighlight = useCallback(
    async (
      docId: string,
      highlight: { text: string; startOffset: number; endOffset: number; linkedTimestamp?: number | null; linkedMarkerId?: string | null },
    ) => {
      const current = activeCaseRef.current;
      if (!current) return;
      try {
        const { highlight: created } = await journalismApi.addHighlight(current.id, docId, {
          text: highlight.text,
          startOffset: highlight.startOffset,
          endOffset: highlight.endOffset,
          linkedTimestamp: highlight.linkedTimestamp ?? null,
          linkedMarkerId: highlight.linkedMarkerId ?? null,
        });
        setDocuments((prev) =>
          prev.map((doc) =>
            doc.id === docId ? { ...doc, highlights: [...doc.highlights, created] } : doc,
          ),
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save the highlight.');
      }
    },
    [],
  );

  const removeHighlight = useCallback(async (docId: string, highlightId: string) => {
    const current = activeCaseRef.current;
    if (!current) return;
    try {
      await journalismApi.removeHighlight(current.id, docId, highlightId);
      setDocuments((prev) =>
        prev.map((doc) =>
          doc.id === docId
            ? { ...doc, highlights: doc.highlights.filter((h) => h.id !== highlightId) }
            : doc,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove the highlight.');
    }
  }, []);

  const addMarker = useCallback(async (label: string, timestamp: number) => {
    const current = activeCaseRef.current;
    const optimistic: EvidenceMarkerRecord = {
      id: `local-${Date.now()}`,
      caseId: current?.id || '',
      userId: '',
      label,
      timestamp,
      documentId: null,
      highlightId: null,
      createdAt: new Date().toISOString(),
    };
    // Optimistic: the marker shows immediately; the API call persists it.
    setMarkers((prev) => [...prev, optimistic]);
    if (!current) return;
    try {
      const { marker } = await journalismApi.addMarker(current.id, { label, timestamp });
      setMarkers((prev) => prev.map((m) => (m.id === optimistic.id ? marker : m)));
      setUnsynced(false);
    } catch {
      // Keep the local marker and flag it — it is not lost, just unsynced.
      setUnsynced(true);
    }
  }, []);

  const removeMarker = useCallback(async (markerId: string) => {
    const current = activeCaseRef.current;
    setMarkers((prev) => prev.filter((m) => m.id !== markerId));
    if (!current || markerId.startsWith('local-')) return;
    try {
      await journalismApi.removeMarker(current.id, markerId);
    } catch {
      setUnsynced(true);
    }
  }, []);

  const addTranscriptChunks = useCallback(async (chunks: { text: string; timestamp: number }[]) => {
    const current = activeCaseRef.current;
    if (!current || chunks.length === 0) return;
    try {
      await journalismApi.addTranscriptChunks(current.id, chunks);
      const { chunks: fresh } = await journalismApi.listTranscript(current.id);
      setTranscript(fresh);
      setUnsynced(false);
    } catch {
      setUnsynced(true);
    }
  }, []);

  const addTimelineEvent = useCallback(async (title: string, atSeconds: number, description = '') => {
    const current = activeCaseRef.current;
    if (!current) return;
    try {
      const { event } = await journalismApi.addTimelineEvent(current.id, { title, atSeconds, description });
      setTimeline((prev) => [...prev, event].sort((a, b) => a.atSeconds - b.atSeconds));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the timeline event.');
    }
  }, []);

  const removeTimelineEvent = useCallback(async (eventId: string) => {
    const current = activeCaseRef.current;
    if (!current) return;
    try {
      await journalismApi.removeTimelineEvent(current.id, eventId);
      setTimeline((prev) => prev.filter((e) => e.id !== eventId));
    } catch {
      setUnsynced(true);
    }
  }, []);

  const addNote = useCallback(async (body: string, linkedTimestamp: number | null = null) => {
    const current = activeCaseRef.current;
    if (!current) return;
    try {
      const { note } = await journalismApi.addNote(current.id, { body, linkedTimestamp });
      setNotes((prev) => [note, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the note.');
    }
  }, []);

  const removeNote = useCallback(async (noteId: string) => {
    const current = activeCaseRef.current;
    if (!current) return;
    try {
      await journalismApi.removeNote(current.id, noteId);
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
    } catch {
      setUnsynced(true);
    }
  }, []);

  const preserveRecording = useCallback(
    async (recordingId: string, sourcePath: string, title = '') => {
      const current = activeCaseRef.current;
      try {
        const { archive } = await journalismApi.preserveRecording(recordingId, sourcePath, title, current?.id);
        setError(null);
        return archive;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not preserve the recording.');
        return null;
      }
    },
    [],
  );

  const verifyArchive = useCallback(async (recordingId: string) => {
    try {
      const { verification } = await journalismApi.verifyArchive(recordingId);
      setError(null);
      return verification;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Archive verification failed.');
      return null;
    }
  }, []);

  const redactRecording = useCallback(
    async (recordingId: string, regions: RedactionRegion[], stripMetadata = true) => {
      const current = activeCaseRef.current;
      try {
        const { redaction } = await journalismApi.redactRecording(
          recordingId,
          regions,
          stripMetadata,
          current?.id,
        );
        setError(null);
        return redaction;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Redacted export failed.');
        return null;
      }
    },
    [],
  );

  const exportEvidence = useCallback(async () => {
    const current = activeCaseRef.current;
    if (!current) return null;
    try {
      const text = (await journalismApi.exportEvidence(current.id, 'text')) as string;
      return text;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Evidence export failed.');
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshCases();
  }, [refreshCases]);

  return {
    cases,
    activeCase,
    documents,
    markers,
    transcript,
    timeline,
    notes,
    loading,
    error,
    unsynced,
    selectCase,
    createCase,
    refreshCases,
    uploadDocument,
    addHighlight,
    removeHighlight,
    addMarker,
    removeMarker,
    addTranscriptChunks,
    addTimelineEvent,
    removeTimelineEvent,
    addNote,
    removeNote,
    preserveRecording,
    verifyArchive,
    redactRecording,
    exportEvidence,
  };
};
