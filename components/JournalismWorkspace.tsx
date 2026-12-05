/**
 * JournalismWorkspace — the journalism studio panel (item 24).
 *
 * Ties the pieces together in one place: source documents (with
 * highlighting), timestamped evidence markers, the broadcast transcript,
 * the investigative timeline, protected research notes, and the archive /
 * integrity / redaction tools. Live session markers and transcript
 * chunks from the studio can be saved into the active case.
 *
 * Research notes are shown here and nowhere else: they are excluded from
 * evidence exports and from anything sent to a broadcast destination.
 */

import { useMemo, useState } from 'react';
import {
  Newspaper,
  FileText,
  Bookmark,
  Captions,
  Milestone,
  Lock,
  Archive,
  Download,
  Plus,
  ShieldCheck,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import type { EvidenceMarker } from '../hooks/useEvidenceMarkers';
import type { TranscriptChunk } from '../hooks/useStreamTranscript';
import type { JournalismWorkspaceState } from '../hooks/useJournalismWorkspace';
import { formatTimestamp } from '../services/journalism';
import SourceDocumentViewer from './SourceDocumentViewer';
import InvestigativeTimeline from './InvestigativeTimeline';
import RedactionTool from './RedactionTool';

type Tab = 'documents' | 'markers' | 'transcript' | 'timeline' | 'notes' | 'archive';

const TABS: { id: Tab; label: string; icon: typeof FileText }[] = [
  { id: 'documents', label: 'Documents', icon: FileText },
  { id: 'markers', label: 'Markers', icon: Bookmark },
  { id: 'transcript', label: 'Transcript', icon: Captions },
  { id: 'timeline', label: 'Timeline', icon: Milestone },
  { id: 'notes', label: 'Notes', icon: Lock },
  { id: 'archive', label: 'Archive', icon: Archive },
];

interface JournalismWorkspaceProps {
  workspace: JournalismWorkspaceState;
  liveMarkers: EvidenceMarker[];
  liveTranscript: TranscriptChunk[];
  streamDuration: number;
  isStreaming: boolean;
  onSeekToTimestamp?: (seconds: number) => void;
}

const JournalismWorkspace = ({
  workspace,
  liveMarkers,
  liveTranscript,
  streamDuration,
  isStreaming,
  onSeekToTimestamp,
}: JournalismWorkspaceProps) => {
  const [tab, setTab] = useState<Tab>('documents');
  const [newCaseTitle, setNewCaseTitle] = useState('');
  const [showNewCase, setShowNewCase] = useState(false);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [timelineTitle, setTimelineTitle] = useState('');
  const [timelineSeconds, setTimelineSeconds] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [archiveRecordingId, setArchiveRecordingId] = useState('');
  const [archiveSourcePath, setArchiveSourcePath] = useState('');
  const [archiveStatus, setArchiveStatus] = useState<string | null>(null);
  const [archiveVerified, setArchiveVerified] = useState<boolean | null>(null);
  const [savingLive, setSavingLive] = useState(false);

  const activeDoc = useMemo(
    () => workspace.documents.find((d) => d.id === activeDocId) || workspace.documents[0] || null,
    [workspace.documents, activeDocId],
  );

  const saveLiveMarkers = async () => {
    if (liveMarkers.length === 0) return;
    setSavingLive(true);
    try {
      for (const marker of liveMarkers) {
        await workspace.addMarker(marker.label, marker.timestamp);
      }
    } finally {
      setSavingLive(false);
    }
  };

  const saveLiveTranscript = async () => {
    if (liveTranscript.length === 0) return;
    setSavingLive(true);
    try {
      await workspace.addTranscriptChunks(liveTranscript);
    } finally {
      setSavingLive(false);
    }
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    await workspace.uploadDocument(file);
  };

  const preserve = async () => {
    if (!archiveRecordingId.trim() || !archiveSourcePath.trim()) return;
    setArchiveStatus(null);
    setArchiveVerified(null);
    const manifest = await workspace.preserveRecording(
      archiveRecordingId.trim(),
      archiveSourcePath.trim(),
      workspace.activeCase?.title,
    );
    setArchiveStatus(
      manifest
        ? `Preserved. SHA-256 ${manifest.hash.slice(0, 16)}… (${manifest.bytes} bytes). The original is now read-only.`
        : 'Preserve failed — see the error above.',
    );
  };

  const verify = async () => {
    if (!archiveRecordingId.trim()) return;
    const report = await workspace.verifyArchive(archiveRecordingId.trim());
    setArchiveVerified(report ? report.ok : null);
    setArchiveStatus(
      report
        ? report.ok
          ? `Verified: stored hash matches the manifest (${report.hash.slice(0, 16)}…).`
          : `MISMATCH: stored file differs from the manifest hash.`
        : 'Verification failed — see the error above.',
    );
  };

  const exportEvidence = async () => {
    const text = await workspace.exportEvidence();
    if (!text) return;
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `evidence-${workspace.activeCase?.id || 'case'}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Newspaper size={16} className="text-amber-400" />
        <h3 className="text-sm font-bold text-gray-200">Journalism Workspace</h3>
        {workspace.unsynced && (
          <span className="text-[10px] font-bold text-amber-400 bg-amber-500/20 px-1.5 py-0.5 rounded-full">
            UNSYNCED
          </span>
        )}
      </div>

      {/* Case picker */}
      <div className="flex gap-1.5">
        <select
          value={workspace.activeCase?.id || ''}
          onChange={(e) => void workspace.selectCase(e.target.value || null)}
          className="flex-1 bg-dark-950 border border-gray-700 rounded-lg px-2 py-2 text-xs text-white"
        >
          <option value="">Select a case…</option>
          {workspace.cases.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        <button
          onClick={() => setShowNewCase((v) => !v)}
          className="px-2.5 py-2 rounded-lg bg-amber-500 text-black text-xs font-bold hover:bg-amber-400"
          title="New case"
        >
          <Plus size={14} />
        </button>
      </div>
      {showNewCase && (
        <div className="flex gap-1.5">
          <input
            type="text"
            placeholder="Case title (e.g. City Hall protest, May 2026)"
            value={newCaseTitle}
            onChange={(e) => setNewCaseTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && newCaseTitle.trim()) {
                void workspace.createCase(newCaseTitle.trim());
                setNewCaseTitle('');
                setShowNewCase(false);
              }
            }}
            className="flex-1 bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white placeholder-gray-500"
          />
          <button
            onClick={() => {
              if (newCaseTitle.trim()) {
                void workspace.createCase(newCaseTitle.trim());
                setNewCaseTitle('');
                setShowNewCase(false);
              }
            }}
            className="px-3 py-2 rounded-lg bg-amber-500 text-black text-xs font-bold"
          >
            Create
          </button>
        </div>
      )}

      {workspace.error && (
        <p className="text-[11px] text-red-400 rounded-lg bg-red-500/10 border border-red-500/30 px-2.5 py-2">
          {workspace.error}
        </p>
      )}

      {!workspace.activeCase ? (
        <p className="text-[11px] text-gray-500 text-center py-4">
          Create or select a case to open its documents, markers, transcript, timeline and notes.
        </p>
      ) : (
        <>
          {/* Tabs */}
          <div className="flex flex-wrap gap-1">
            {TABS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition-colors ${
                  tab === id
                    ? 'bg-amber-500 text-black'
                    : 'bg-gray-800 text-gray-400 hover:text-white'
                }`}
              >
                <Icon size={12} />
                {label}
                {id === 'markers' && workspace.markers.length > 0 && (
                  <span className="ml-0.5 bg-black/20 rounded-full px-1">{workspace.markers.length}</span>
                )}
                {id === 'notes' && workspace.notes.length > 0 && (
                  <span className="ml-0.5 bg-black/20 rounded-full px-1">{workspace.notes.length}</span>
                )}
              </button>
            ))}
          </div>

          {tab === 'documents' && (
            <div className="space-y-3">
              <label className="flex items-center justify-center gap-2 w-full py-2.5 rounded-lg bg-gray-800 border border-dashed border-gray-600 text-xs font-semibold text-gray-300 hover:bg-gray-700 cursor-pointer">
                <Upload size={14} />
                Upload source document (.txt, .md, .pdf)
                <input
                  type="file"
                  accept=".txt,.md,.csv,.json,.pdf,text/plain,text/markdown"
                  className="hidden"
                  onChange={(e) => void handleFileUpload(e.target.files?.[0])}
                />
              </label>
              {workspace.documents.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {workspace.documents.map((doc) => (
                    <button
                      key={doc.id}
                      onClick={() => setActiveDocId(doc.id)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-medium border ${
                        activeDoc?.id === doc.id
                          ? 'bg-amber-500/20 border-amber-500 text-amber-200'
                          : 'bg-dark-900 border-gray-800 text-gray-400 hover:border-gray-600'
                      }`}
                    >
                      {doc.title}
                      {!doc.textAvailable && ' (PDF)'}
                    </button>
                  ))}
                </div>
              )}
              {activeDoc ? (
                <SourceDocumentViewer
                  document={activeDoc}
                  onAddHighlight={(h) => void workspace.addHighlight(activeDoc.id, h)}
                  onRemoveHighlight={(id) => void workspace.removeHighlight(activeDoc.id, id)}
                  onSeekToTimestamp={onSeekToTimestamp}
                />
              ) : (
                <p className="text-[11px] text-gray-500 text-center py-3">
                  No source documents yet. Upload one to present and highlight it.
                </p>
              )}
            </div>
          )}

          {tab === 'markers' && (
            <div className="space-y-3">
              {liveMarkers.length > 0 && (
                <button
                  onClick={() => void saveLiveMarkers()}
                  disabled={savingLive}
                  className="w-full py-2 rounded-lg bg-red-600/20 border border-red-500/30 text-red-300 text-xs font-semibold hover:bg-red-600/30 disabled:opacity-40"
                >
                  {savingLive
                    ? 'Saving…'
                    : `Save ${liveMarkers.length} live session marker${liveMarkers.length === 1 ? '' : 's'} to this case`}
                </button>
              )}
              {workspace.markers.length > 0 ? (
                <div className="space-y-1 max-h-64 overflow-y-auto">
                  {workspace.markers.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-dark-900 border border-gray-800"
                    >
                      <Bookmark size={11} className="text-red-400 shrink-0" />
                      <button
                        onClick={() => onSeekToTimestamp?.(m.timestamp)}
                        className="text-[11px] font-mono text-brand-400 shrink-0 hover:underline"
                      >
                        {formatTimestamp(m.timestamp)}
                      </button>
                      <span className="text-[11px] text-gray-300 truncate flex-1">{m.label}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-gray-500 text-center py-3">
                  No markers saved to this case yet. Drop markers during a stream, then save them here.
                </p>
              )}
              <p className="text-[10px] text-gray-600">
                Live session markers are dropped from the Evidence Markers panel
                {isStreaming ? ` (stream running, ${formatTimestamp(streamDuration)})` : ' when streaming'}.
              </p>
            </div>
          )}

          {tab === 'transcript' && (
            <div className="space-y-3">
              {liveTranscript.length > 0 && (
                <button
                  onClick={() => void saveLiveTranscript()}
                  disabled={savingLive}
                  className="w-full py-2 rounded-lg bg-brand-500/20 border border-brand-500/30 text-brand-300 text-xs font-semibold hover:bg-brand-500/30 disabled:opacity-40"
                >
                  {savingLive
                    ? 'Saving…'
                    : `Save ${liveTranscript.length} live caption chunks to this case`}
                </button>
              )}
              {workspace.transcript.length > 0 ? (
                <div className="space-y-1 max-h-64 overflow-y-auto">
                  {workspace.transcript.map((c) => (
                    <div key={c.id} className="px-2.5 py-1.5 rounded-lg bg-dark-900 border border-gray-800">
                      <span className="text-[11px] font-mono text-brand-400">
                        [{formatTimestamp(c.timestamp)}]
                      </span>{' '}
                      <span className="text-[11px] text-gray-300">{c.text}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-gray-500 text-center py-3">
                  No transcript saved to this case yet. Captions captured while streaming can be saved here.
                </p>
              )}
            </div>
          )}

          {tab === 'timeline' && (
            <div className="space-y-3">
              <div className="flex gap-1.5">
                <input
                  type="text"
                  placeholder="Event title"
                  value={timelineTitle}
                  onChange={(e) => setTimelineTitle(e.target.value)}
                  className="flex-1 bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white placeholder-gray-500"
                />
                <input
                  type="number"
                  min={0}
                  placeholder="Seconds"
                  value={timelineSeconds}
                  onChange={(e) => setTimelineSeconds(e.target.value)}
                  className="w-24 bg-dark-950 border border-gray-700 rounded-lg px-2 py-2 text-xs text-white placeholder-gray-500"
                />
                <button
                  onClick={() => {
                    if (timelineTitle.trim() && timelineSeconds !== '') {
                      void workspace.addTimelineEvent(
                        timelineTitle.trim(),
                        Number(timelineSeconds),
                      );
                      setTimelineTitle('');
                      setTimelineSeconds('');
                    }
                  }}
                  className="px-3 py-2 rounded-lg bg-amber-500 text-black text-xs font-bold"
                >
                  Add
                </button>
              </div>
              <InvestigativeTimeline
                events={workspace.timeline}
                onRemoveEvent={(id) => void workspace.removeTimelineEvent(id)}
                onSeekToTimestamp={onSeekToTimestamp}
                onOpenDocument={(docId) => {
                  setActiveDocId(docId);
                  setTab('documents');
                }}
              />
            </div>
          )}

          {tab === 'notes' && (
            <div className="space-y-3">
              <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 border border-amber-500/30 p-2.5">
                <Lock size={13} className="text-amber-400 mt-0.5 shrink-0" />
                <p className="text-[11px] text-amber-200">
                  Protected research notes. Visible only to you, in this workspace. They are
                  excluded from evidence exports and from anything sent to a broadcast destination.
                </p>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  placeholder="Add a protected research note…"
                  value={noteBody}
                  onChange={(e) => setNoteBody(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && noteBody.trim()) {
                      void workspace.addNote(noteBody.trim());
                      setNoteBody('');
                    }
                  }}
                  className="flex-1 bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white placeholder-gray-500"
                />
                <button
                  onClick={() => {
                    if (noteBody.trim()) {
                      void workspace.addNote(noteBody.trim());
                      setNoteBody('');
                    }
                  }}
                  className="px-3 py-2 rounded-lg bg-amber-500 text-black text-xs font-bold"
                >
                  Add
                </button>
              </div>
              {workspace.notes.length > 0 ? (
                <div className="space-y-1 max-h-64 overflow-y-auto">
                  {workspace.notes.map((n) => (
                    <div
                      key={n.id}
                      className="flex items-start gap-2 px-2.5 py-2 rounded-lg bg-dark-900 border border-gray-800"
                    >
                      <Lock size={11} className="text-amber-400 mt-0.5 shrink-0" />
                      <span className="text-[11px] text-gray-300 flex-1">{n.body}</span>
                      <button
                        onClick={() => void workspace.removeNote(n.id)}
                        className="text-gray-500 hover:text-red-400 text-[11px] shrink-0"
                      >
                        Delete
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-gray-500 text-center py-3">No protected notes yet.</p>
              )}
            </div>
          )}

          {tab === 'archive' && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <input
                  type="text"
                  placeholder="Recording ID (e.g. rec_1733350000000)"
                  value={archiveRecordingId}
                  onChange={(e) => setArchiveRecordingId(e.target.value)}
                  className="w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white placeholder-gray-500"
                />
                <input
                  type="text"
                  placeholder="Source file path or uploads filename"
                  value={archiveSourcePath}
                  onChange={(e) => setArchiveSourcePath(e.target.value)}
                  className="w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white placeholder-gray-500"
                />
                <div className="flex gap-1.5">
                  <button
                    onClick={() => void preserve()}
                    disabled={!archiveRecordingId.trim() || !archiveSourcePath.trim()}
                    className="flex-1 py-2 rounded-lg bg-amber-500 text-black text-xs font-bold hover:bg-amber-400 disabled:opacity-40"
                  >
                    Preserve unedited original
                  </button>
                  <button
                    onClick={() => void verify()}
                    disabled={!archiveRecordingId.trim()}
                    className="flex-1 py-2 rounded-lg bg-gray-800 border border-gray-700 text-xs font-semibold text-gray-200 hover:bg-gray-700 disabled:opacity-40"
                  >
                    Verify SHA-256
                  </button>
                </div>
                {archiveStatus && (
                  <p
                    className={`text-[11px] rounded-lg px-2.5 py-2 border ${
                      archiveVerified === false
                        ? 'text-red-300 bg-red-500/10 border-red-500/30'
                        : 'text-green-300 bg-green-500/10 border-green-500/30'
                    }`}
                  >
                    {archiveVerified === true && <ShieldCheck size={12} className="inline mr-1" />}
                    {archiveVerified === false && <ShieldAlert size={12} className="inline mr-1" />}
                    {archiveStatus}
                  </p>
                )}
                <p className="text-[10px] text-gray-600">
                  A preserved original is immutable: read-only on disk with a SHA-256 manifest.
                  Trimming or overwriting it in place is refused; use a clip or redacted export instead.
                </p>
              </div>

              <div className="border-t border-gray-800 pt-3">
                <RedactionTool
                  recordingId={archiveRecordingId.trim()}
                  archived={archiveVerified === true || archiveStatus?.startsWith('Preserved') === true}
                  onRedact={(recordingId, regions, stripMetadata) =>
                    workspace.redactRecording(recordingId, regions, stripMetadata)
                  }
                />
              </div>

              <div className="border-t border-gray-800 pt-3">
                <button
                  onClick={() => void exportEvidence()}
                  className="w-full py-2.5 rounded-lg bg-gray-800 border border-gray-700 text-xs font-semibold text-gray-200 hover:bg-gray-700 inline-flex items-center justify-center gap-2"
                >
                  <Download size={14} />
                  Export evidence package (notes excluded)
                </button>
              </div>
            </div>
          )}
        </>
      )}

    </div>
  );
};

export default JournalismWorkspace;
