/**
 * SourceDocumentViewer — present a source document and highlight passages.
 *
 * Text documents render as selectable text. Select a passage and the
 * highlight bar appears: save it, optionally linked to a recording
 * timestamp (and therefore to an evidence marker). Existing highlights
 * render as <mark> and jump to their linked timestamp on click.
 *
 * PDFs are viewable through the content endpoint but have no text
 * extraction in this codebase, so highlighting is text-only — the UI
 * says so instead of pretending otherwise.
 */

import { useMemo, useRef, useState } from 'react';
import { FileText, Highlighter, Link2, Clock, X } from 'lucide-react';
import type { SourceDocument } from '../services/journalism';
import { formatTimestamp } from '../services/journalism';

interface SourceDocumentViewerProps {
  document: SourceDocument;
  onAddHighlight: (highlight: {
    text: string;
    startOffset: number;
    endOffset: number;
    linkedTimestamp?: number | null;
  }) => void;
  onRemoveHighlight: (highlightId: string) => void;
  onSeekToTimestamp?: (seconds: number) => void;
}

interface PendingSelection {
  text: string;
  startOffset: number;
  endOffset: number;
}

const SourceDocumentViewer = ({
  document,
  onAddHighlight,
  onRemoveHighlight,
  onSeekToTimestamp,
}: SourceDocumentViewerProps) => {
  const textRef = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<PendingSelection | null>(null);
  const [linkTimestamp, setLinkTimestamp] = useState('');

  const handleMouseUp = () => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const text = selection.toString().trim();
    if (!text) return;
    const range = selection.getRangeAt(0);
    const container = textRef.current;
    if (!container || !container.contains(range.commonAncestorContainer)) return;
    // Offsets are measured against the plain document text, not the
    // highlighted DOM, so they stay stable as highlights are added.
    const full = document.textContent || '';
    const before = range.cloneRange();
    before.selectNodeContents(container);
    before.setEnd(range.startContainer, range.startOffset);
    const startOffset = before.toString().length;
    setPending({ text, startOffset, endOffset: startOffset + text.length });
  };

  const saveHighlight = () => {
    if (!pending) return;
    const linked = linkTimestamp.trim() === '' ? null : Number(linkTimestamp);
    onAddHighlight({
      text: pending.text,
      startOffset: pending.startOffset,
      endOffset: pending.endOffset,
      linkedTimestamp: linked !== null && Number.isFinite(linked) && linked >= 0 ? linked : null,
    });
    setPending(null);
    setLinkTimestamp('');
    window.getSelection()?.removeAllRanges();
  };

  const rendered = useMemo(() => {
    const full = document.textContent || '';
    const highlights = [...(document.highlights || [])].sort((a, b) => a.startOffset - b.startOffset);
    if (highlights.length === 0) return [{ key: 'plain', text: full, highlightId: null as string | null, linkedTimestamp: null as number | null }];
    const segments: { key: string; text: string; highlightId: string | null; linkedTimestamp: number | null }[] = [];
    let cursor = 0;
    for (const h of highlights) {
      if (h.startOffset > cursor) {
        segments.push({ key: `plain-${cursor}`, text: full.slice(cursor, h.startOffset), highlightId: null, linkedTimestamp: null });
      }
      segments.push({
        key: `hl-${h.id}`,
        text: full.slice(h.startOffset, h.endOffset),
        highlightId: h.id,
        linkedTimestamp: h.linkedTimestamp,
      });
      cursor = Math.max(cursor, h.endOffset);
    }
    if (cursor < full.length) {
      segments.push({ key: `plain-${cursor}`, text: full.slice(cursor), highlightId: null, linkedTimestamp: null });
    }
    return segments;
  }, [document]);

  if (!document.textAvailable) {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <FileText size={16} className="text-amber-400" />
          <h4 className="text-sm font-bold text-gray-200">{document.title}</h4>
        </div>
        <p className="text-xs text-gray-400">
          This is a PDF. It is stored and viewable, but ChatScream has no PDF text extractor,
          so passage highlighting is available for text documents only.
        </p>
        <a
          href={`/api/journalism/cases/${document.caseId}/documents/${document.id}/content`}
          target="_blank"
          rel="noreferrer"
          className="inline-block px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-xs font-semibold text-gray-200 hover:bg-gray-700"
        >
          Open PDF in a new tab
        </a>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <FileText size={16} className="text-amber-400" />
        <h4 className="text-sm font-bold text-gray-200 truncate">{document.title}</h4>
        <span className="text-[10px] text-gray-500">
          {(document.highlights || []).length} highlight{(document.highlights || []).length === 1 ? '' : 's'}
        </span>
      </div>

      <div
        ref={textRef}
        onMouseUp={handleMouseUp}
        className="max-h-96 overflow-y-auto rounded-lg bg-dark-950 border border-gray-800 p-4 text-sm leading-relaxed text-gray-200 whitespace-pre-wrap select-text"
      >
        {rendered.map((segment) =>
          segment.highlightId ? (
            <mark
              key={segment.key}
              className="bg-amber-500/40 text-amber-100 rounded px-0.5 cursor-pointer"
              title={
                segment.linkedTimestamp !== null && segment.linkedTimestamp !== undefined
                  ? `Linked to ${formatTimestamp(segment.linkedTimestamp)} — click to seek`
                  : 'Highlighted passage — click to remove'
              }
              onClick={() => {
                if (segment.linkedTimestamp !== null && segment.linkedTimestamp !== undefined && onSeekToTimestamp) {
                  onSeekToTimestamp(segment.linkedTimestamp);
                }
              }}
            >
              {segment.text}
            </mark>
          ) : (
            <span key={segment.key}>{segment.text}</span>
          ),
        )}
      </div>

      {pending && (
        <div className="rounded-lg bg-amber-500/10 border border-amber-500/40 p-3 space-y-2">
          <div className="flex items-start gap-2">
            <Highlighter size={14} className="text-amber-400 mt-0.5 shrink-0" />
            <p className="text-xs text-amber-200 line-clamp-2">“{pending.text}”</p>
            <button
              onClick={() => setPending(null)}
              className="ml-auto text-gray-500 hover:text-white shrink-0"
              title="Discard selection"
            >
              <X size={14} />
            </button>
          </div>
          <div className="flex gap-1.5">
            <div className="relative flex-1">
              <Clock size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
              <input
                type="number"
                min={0}
                placeholder="Link to timestamp (seconds, optional)"
                value={linkTimestamp}
                onChange={(e) => setLinkTimestamp(e.target.value)}
                className="w-full bg-dark-950 border border-gray-700 rounded-lg pl-7 pr-2 py-2 text-xs text-white placeholder-gray-500"
              />
            </div>
            <button
              onClick={saveHighlight}
              className="px-3 py-2 rounded-lg bg-amber-500 text-black text-xs font-bold hover:bg-amber-400"
            >
              <span className="inline-flex items-center gap-1">
                <Link2 size={12} /> Save highlight
              </span>
            </button>
          </div>
        </div>
      )}

      {(document.highlights || []).length > 0 && (
        <div className="space-y-1">
          {document.highlights.map((h) => (
            <div
              key={h.id}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-dark-900 border border-gray-800 text-[11px]"
            >
              <Highlighter size={11} className="text-amber-400 shrink-0" />
              <span className="text-gray-300 truncate flex-1">“{h.text}”</span>
              {h.linkedTimestamp !== null && h.linkedTimestamp !== undefined && (
                <button
                  onClick={() => onSeekToTimestamp?.(h.linkedTimestamp as number)}
                  className="text-brand-400 font-mono shrink-0 hover:underline"
                >
                  {formatTimestamp(h.linkedTimestamp)}
                </button>
              )}
              <button
                onClick={() => onRemoveHighlight(h.id)}
                className="text-gray-500 hover:text-red-400 shrink-0"
                title="Remove highlight"
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default SourceDocumentViewer;
