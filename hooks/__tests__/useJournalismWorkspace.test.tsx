import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useJournalismWorkspace } from '../useJournalismWorkspace';

vi.mock('../../services/journalism', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../services/journalism')>();
  return {
    ...original,
    journalismApi: {
      listCases: vi.fn(),
      createCase: vi.fn(),
      getCase: vi.fn(),
      deleteCase: vi.fn(),
      listDocuments: vi.fn(),
      uploadDocument: vi.fn(),
      addHighlight: vi.fn(),
      removeHighlight: vi.fn(),
      listMarkers: vi.fn(),
      addMarker: vi.fn(),
      removeMarker: vi.fn(),
      addTranscriptChunks: vi.fn(),
      listTranscript: vi.fn(),
      listTimeline: vi.fn(),
      addTimelineEvent: vi.fn(),
      removeTimelineEvent: vi.fn(),
      listNotes: vi.fn(),
      addNote: vi.fn(),
      removeNote: vi.fn(),
      exportEvidence: vi.fn(),
      hashRecording: vi.fn(),
      preserveRecording: vi.fn(),
      verifyArchive: vi.fn(),
      getArchive: vi.fn(),
      redactRecording: vi.fn(),
      listRedactions: vi.fn(),
    },
  };
});

import { journalismApi } from '../../services/journalism';

const mockedApi = journalismApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

const caseRecord = {
  id: 'case-1',
  userId: 'user-1',
  title: 'City Hall protest',
  description: '',
  createdAt: '2026-12-04T00:00:00.000Z',
  updatedAt: '2026-12-04T00:00:00.000Z',
};

describe('useJournalismWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.listCases.mockResolvedValue({ cases: [caseRecord] });
    mockedApi.listDocuments.mockResolvedValue({ documents: [] });
    mockedApi.listMarkers.mockResolvedValue({ markers: [] });
    mockedApi.listTranscript.mockResolvedValue({ chunks: [] });
    mockedApi.listTimeline.mockResolvedValue({ events: [] });
    mockedApi.listNotes.mockResolvedValue({ notes: [] });
  });

  it('loads cases on mount', async () => {
    const { result } = renderHook(() => useJournalismWorkspace());
    await waitFor(() => expect(result.current.cases).toHaveLength(1));
    expect(result.current.cases[0].title).toBe('City Hall protest');
  });

  it('selecting a case loads its full bundle', async () => {
    mockedApi.listMarkers.mockResolvedValue({
      markers: [
        {
          id: 'm-1',
          caseId: 'case-1',
          userId: 'user-1',
          label: 'Arrest on camera',
          timestamp: 120,
          documentId: null,
          highlightId: null,
          createdAt: '2026-12-04T00:00:00.000Z',
        },
      ],
    });
    const { result } = renderHook(() => useJournalismWorkspace());
    await waitFor(() => expect(result.current.cases).toHaveLength(1));
    await act(async () => {
      await result.current.selectCase('case-1');
    });
    expect(result.current.activeCase?.id).toBe('case-1');
    expect(result.current.markers).toHaveLength(1);
    expect(result.current.markers[0].label).toBe('Arrest on camera');
  });

  it('adds a marker optimistically and keeps it local when the API fails', async () => {
    mockedApi.addMarker.mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useJournalismWorkspace());
    await waitFor(() => expect(result.current.cases).toHaveLength(1));
    await act(async () => {
      await result.current.selectCase('case-1');
    });
    await act(async () => {
      await result.current.addMarker('Officer contact', 42);
    });
    // The marker is not lost to the network blip — it stays, flagged unsynced.
    expect(result.current.markers).toHaveLength(1);
    expect(result.current.markers[0].label).toBe('Officer contact');
    expect(result.current.unsynced).toBe(true);
  });

  it('replaces the optimistic marker with the persisted one on success', async () => {
    mockedApi.addMarker.mockResolvedValue({
      marker: {
        id: 'm-persisted',
        caseId: 'case-1',
        userId: 'user-1',
        label: 'Key statement',
        timestamp: 90,
        documentId: null,
        highlightId: null,
        createdAt: '2026-12-04T00:00:00.000Z',
      },
    });
    const { result } = renderHook(() => useJournalismWorkspace());
    await waitFor(() => expect(result.current.cases).toHaveLength(1));
    await act(async () => {
      await result.current.selectCase('case-1');
    });
    await act(async () => {
      await result.current.addMarker('Key statement', 90);
    });
    expect(result.current.markers).toHaveLength(1);
    expect(result.current.markers[0].id).toBe('m-persisted');
    expect(result.current.unsynced).toBe(false);
  });
});
