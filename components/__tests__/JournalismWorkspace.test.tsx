import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import JournalismWorkspace from '../JournalismWorkspace';
import type { JournalismWorkspaceState } from '../../hooks/useJournalismWorkspace';
import type { JournalismCase } from '../../services/journalism';

const baseWorkspace = (overrides: Partial<JournalismWorkspaceState> = {}): JournalismWorkspaceState => ({
  cases: [],
  activeCase: null,
  documents: [],
  markers: [],
  transcript: [],
  timeline: [],
  notes: [],
  loading: false,
  error: null,
  unsynced: false,
  selectCase: vi.fn(),
  createCase: vi.fn(),
  refreshCases: vi.fn(),
  uploadDocument: vi.fn(),
  addHighlight: vi.fn(),
  removeHighlight: vi.fn(),
  addMarker: vi.fn(),
  removeMarker: vi.fn(),
  addTranscriptChunks: vi.fn(),
  addTimelineEvent: vi.fn(),
  removeTimelineEvent: vi.fn(),
  addNote: vi.fn(),
  removeNote: vi.fn(),
  preserveRecording: vi.fn(),
  verifyArchive: vi.fn(),
  redactRecording: vi.fn(),
  exportEvidence: vi.fn(),
  ...overrides,
});

const activeCase: JournalismCase = {
  id: 'case-1',
  userId: 'user-1',
  title: 'City Hall protest',
  description: '',
  createdAt: '2026-12-04T00:00:00.000Z',
  updatedAt: '2026-12-04T00:00:00.000Z',
};

describe('JournalismWorkspace', () => {
  it('asks for a case when none is selected', () => {
    render(
      <JournalismWorkspace
        workspace={baseWorkspace()}
        liveMarkers={[]}
        liveTranscript={[]}
        streamDuration={0}
        isStreaming={false}
      />,
    );
    expect(screen.getByText('Journalism Workspace')).toBeInTheDocument();
    expect(screen.getByText(/Create or select a case/)).toBeInTheDocument();
  });

  it('shows the documents tab with the active case and its documents', () => {
    const workspace = baseWorkspace({
      cases: [activeCase],
      activeCase,
      documents: [
        {
          id: 'doc-1',
          caseId: 'case-1',
          userId: 'user-1',
          title: 'Permit denial note',
          originalName: 'permit.txt',
          mimeType: 'text/plain',
          bytes: 42,
          storedPath: '/tmp/permit.txt',
          textAvailable: true,
          textContent: 'The permit was denied at noon.',
          highlights: [],
          createdAt: '2026-12-04T00:00:00.000Z',
        },
      ],
    });
    render(
      <JournalismWorkspace
        workspace={workspace}
        liveMarkers={[]}
        liveTranscript={[]}
        streamDuration={0}
        isStreaming={false}
      />,
    );
    // Title appears both as the document tab and in the viewer header.
    expect(screen.getAllByText('Permit denial note').length).toBeGreaterThan(0);
    expect(screen.getByText('The permit was denied at noon.')).toBeInTheDocument();
    expect(screen.getByText(/Upload source document/)).toBeInTheDocument();
  });

  it('flags unsynced state and surfaces workspace errors', () => {
    const workspace = baseWorkspace({ unsynced: true, error: 'Could not save the note.' });
    render(
      <JournalismWorkspace
        workspace={workspace}
        liveMarkers={[]}
        liveTranscript={[]}
        streamDuration={0}
        isStreaming={false}
      />,
    );
    expect(screen.getByText('UNSYNCED')).toBeInTheDocument();
    expect(screen.getByText('Could not save the note.')).toBeInTheDocument();
  });

  it('notes tab explains that notes never leave the workspace', () => {
    const workspace = baseWorkspace({
      cases: [activeCase],
      activeCase,
      notes: [
        {
          id: 'n-1',
          caseId: 'case-1',
          userId: 'user-1',
          body: 'Source will talk off the record only.',
          linkedTimestamp: null,
          linkedMarkerId: null,
          protected: true,
          createdAt: '2026-12-04T00:00:00.000Z',
        },
      ],
    });
    render(
      <JournalismWorkspace
        workspace={workspace}
        liveMarkers={[]}
        liveTranscript={[]}
        streamDuration={0}
        isStreaming={false}
      />,
    );
    fireEvent.click(screen.getByText('Notes'));
    expect(screen.getByText('Source will talk off the record only.')).toBeInTheDocument();
    expect(screen.getByText(/excluded from evidence exports/)).toBeInTheDocument();
  });

  it('markers tab offers to save live session markers into the case', () => {
    const workspace = baseWorkspace({ cases: [activeCase], activeCase });
    render(
      <JournalismWorkspace
        workspace={workspace}
        liveMarkers={[{ id: 'ev-1', timestamp: 65, label: 'Permit denied on camera', createdAt: new Date() }]}
        liveTranscript={[]}
        streamDuration={65}
        isStreaming
      />,
    );
    fireEvent.click(screen.getByText('Markers'));
    expect(screen.getByText(/Save 1 live session marker to this case/)).toBeInTheDocument();
  });

  it('archive tab explains the immutability guarantee', () => {
    const workspace = baseWorkspace({ cases: [activeCase], activeCase });
    render(
      <JournalismWorkspace
        workspace={workspace}
        liveMarkers={[]}
        liveTranscript={[]}
        streamDuration={0}
        isStreaming={false}
      />,
    );
    fireEvent.click(screen.getByText('Archive'));
    expect(screen.getByText('Preserve unedited original')).toBeInTheDocument();
    expect(screen.getByText(/Trimming or overwriting it in place is refused/)).toBeInTheDocument();
    expect(screen.getByText(/Export evidence package \(notes excluded\)/)).toBeInTheDocument();
  });
});
