/**
 * InvestigativeTimeline — chronological view of a case.
 *
 * Timeline events are ordered by their position in the recording
 * (atSeconds) and can link to an evidence marker or a source document,
 * so the story of an investigation reads in the order it happened.
 */

import { Clock, FileText, Bookmark, Trash2, Milestone } from 'lucide-react';
import type { TimelineEvent } from '../services/journalism';
import { formatTimestamp } from '../services/journalism';

interface InvestigativeTimelineProps {
  events: TimelineEvent[];
  onRemoveEvent?: (eventId: string) => void;
  onSeekToTimestamp?: (seconds: number) => void;
  onOpenDocument?: (documentId: string) => void;
}

const InvestigativeTimeline = ({
  events,
  onRemoveEvent,
  onSeekToTimestamp,
  onOpenDocument,
}: InvestigativeTimelineProps) => {
  const sorted = [...events].sort((a, b) => a.atSeconds - b.atSeconds);

  if (sorted.length === 0) {
    return (
      <div className="text-center py-6">
        <Milestone size={20} className="mx-auto text-gray-600 mb-2" />
        <p className="text-[11px] text-gray-500">
          No timeline events yet. Add one to pin a moment in the investigation.
        </p>
      </div>
    );
  }

  return (
    <ol className="relative border-l border-gray-800 ml-2 space-y-4">
      {sorted.map((event) => (
        <li key={event.id} className="pl-4 relative group">
          <span className="absolute -left-[7px] top-1 w-3 h-3 rounded-full bg-brand-500 border-2 border-dark-950" />
          <div className="flex items-start gap-2">
            <button
              onClick={() => onSeekToTimestamp?.(event.atSeconds)}
              className="text-[11px] font-mono text-brand-400 shrink-0 hover:underline inline-flex items-center gap-1"
              title="Seek to this moment"
            >
              <Clock size={11} />
              {formatTimestamp(event.atSeconds)}
            </button>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-semibold text-gray-200">{event.title}</p>
              {event.description && (
                <p className="text-[11px] text-gray-400 mt-0.5">{event.description}</p>
              )}
              <div className="flex gap-2 mt-1">
                {event.markerId && (
                  <span className="inline-flex items-center gap-1 text-[10px] text-red-300">
                    <Bookmark size={10} /> linked marker
                  </span>
                )}
                {event.documentId && (
                  <button
                    onClick={() => onOpenDocument?.(event.documentId as string)}
                    className="inline-flex items-center gap-1 text-[10px] text-amber-300 hover:underline"
                  >
                    <FileText size={10} /> source document
                  </button>
                )}
              </div>
            </div>
            {onRemoveEvent && (
              <button
                onClick={() => onRemoveEvent(event.id)}
                className="opacity-0 group-hover:opacity-100 p-1 text-gray-500 hover:text-red-400 transition-all shrink-0"
                title="Remove timeline event"
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
};

export default InvestigativeTimeline;
