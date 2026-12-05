/**
 * JournalismPage — dedicated journalism workspace page (item 24).
 *
 * Full-page home for the journalism package: case documents with
 * highlighting, timestamped evidence markers, the broadcast transcript,
 * the investigative timeline, protected research notes, and the
 * archive / integrity / redaction tools. The same workspace panel also
 * lives in the studio sidebar (App.tsx) for use mid-stream.
 */

import { Link } from 'react-router-dom';
import { ArrowLeft, Newspaper, Scale } from 'lucide-react';
import JournalismWorkspace from '../components/JournalismWorkspace';
import LegalOverlays from '../components/LegalOverlays';
import { useJournalismWorkspace } from '../hooks/useJournalismWorkspace';

const JournalismPage = () => {
  const workspace = useJournalismWorkspace();

  return (
    <div className="min-h-screen bg-dark-900 text-white">
      <header className="border-b border-gray-800 px-4 py-3 flex items-center gap-3">
        <Link
          to="/studio"
          className="p-2 rounded-lg bg-gray-800 text-gray-400 hover:text-white hover:bg-gray-700"
          title="Back to studio"
        >
          <ArrowLeft size={16} />
        </Link>
        <Newspaper size={20} className="text-amber-400" />
        <div>
          <h1 className="text-lg font-bold leading-tight">Journalism Workspace</h1>
          <p className="text-xs text-gray-500">
            Source documents, evidence markers, transcripts, timelines — and the unedited archive.
          </p>
        </div>
        <Link
          to="/dashboard"
          className="ml-auto px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-xs font-semibold text-gray-300 hover:bg-gray-700"
        >
          Dashboard
        </Link>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-6 grid gap-6 lg:grid-cols-[1fr_320px]">
        <section className="rounded-xl bg-dark-950 border border-gray-800 p-4">
          <JournalismWorkspace
            workspace={workspace}
            liveMarkers={[]}
            liveTranscript={[]}
            streamDuration={0}
            isStreaming={false}
          />
        </section>

        <aside className="space-y-6">
          <section className="rounded-xl bg-dark-950 border border-gray-800 p-4">
            <div className="flex items-center gap-2 mb-3">
              <Scale size={16} className="text-brand-400" />
              <h2 className="text-sm font-bold text-gray-200">Know Your Rights</h2>
            </div>
            <p className="text-[11px] text-gray-500 mb-3">
              The citation library from the studio, for reference while you work a case.
            </p>
            <LegalOverlays onActivateCitation={() => {}} activeCitationId={null} />
          </section>

          <section className="rounded-xl bg-dark-950 border border-gray-800 p-4">
            <h2 className="text-sm font-bold text-gray-200 mb-2">How the archive works</h2>
            <ul className="text-[11px] text-gray-400 space-y-1.5 list-disc pl-4">
              <li>
                Preserving a recording copies the original into the archive, makes it read-only,
                and records a SHA-256 hash.
              </li>
              <li>
                A preserved original can never be trimmed or overwritten in place — the API
                refuses it with ARCHIVE_IMMUTABLE.
              </li>
              <li>
                Clips and redacted exports are new files cut from the preserved original; the
                hash is re-verified after every export.
              </li>
              <li>
                Research notes never leave this workspace: evidence exports and broadcast
                payloads have them stripped.
              </li>
            </ul>
          </section>
        </aside>
      </main>
    </div>
  );
};

export default JournalismPage;
