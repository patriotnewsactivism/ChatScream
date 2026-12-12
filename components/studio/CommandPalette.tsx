/**
 * CommandPalette — the fast lane for people who already know the studio.
 *
 * Simple mode keeps the surface short, which helps newcomers and gets in the
 * way of anyone who knows exactly what they want. Rather than putting every
 * control back on screen, the palette makes all of them one keystroke away:
 * Cmd/Ctrl+K, type two letters, Enter.
 *
 * Sections open in place (via requestOpenSection). Actions are supplied by
 * the workspace so the palette never reaches into studio state itself.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FC } from 'react';
import { Search } from 'lucide-react';
import { requestOpenSection } from './CollapsibleSection';

export const OPEN_PALETTE_EVENT = 'chatscream:open-palette';

export interface PaletteAction {
  id: string;
  label: string;
  /** Grouping label, e.g. "Air", "AI staff", "Audio". */
  group: string;
  /** Extra words that should match a search but are not shown. */
  keywords?: string;
  /** Optional shortcut shown on the right, e.g. "M". */
  shortcut?: string;
  run: () => void;
}

interface PaletteEntry {
  id: string;
  label: string;
  group: string;
  keywords: string;
  shortcut?: string;
  run: () => void;
}

const SECTION_ENTRIES: PaletteEntry[] = [
  {
    id: 'section-stage',
    label: 'Go to Stage',
    group: 'Panels',
    keywords: 'scene graphics overlay layout camera screen',
    run: () => requestOpenSection('section-stage'),
  },
  {
    id: 'section-newsroom',
    label: 'Go to Newsroom',
    group: 'Panels',
    keywords: 'evidence markers legal journalism rundown script',
    run: () => requestOpenSection('section-newsroom'),
  },
  {
    id: 'section-audience',
    label: 'Go to Audience & air',
    group: 'Panels',
    keywords: 'chat screamers schedule destinations streaming',
    run: () => requestOpenSection('section-audience'),
  },
];

function score(entry: PaletteEntry, query: string): number {
  if (!query) return 1;
  const needle = query.toLowerCase();
  const label = entry.label.toLowerCase();
  if (label.startsWith(needle)) return 100;
  if (label.includes(needle)) return 80;
  if (entry.group.toLowerCase().includes(needle)) return 50;
  if (entry.keywords.toLowerCase().includes(needle)) return 30;
  return 0;
}

export interface CommandPaletteProps {
  actions: PaletteAction[];
}

export const CommandPalette: FC<CommandPaletteProps> = ({ actions }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const entries = useMemo<PaletteEntry[]>(() => {
    const fromActions = actions.map<PaletteEntry>((action) => ({
      id: action.id,
      label: action.label,
      group: action.group,
      keywords: action.keywords ?? '',
      shortcut: action.shortcut,
      run: action.run,
    }));
    return [...fromActions, ...SECTION_ENTRIES];
  }, [actions]);

  const results = useMemo(() => {
    return entries
      .map((entry) => ({ entry, s: score(entry, query) }))
      .filter((row) => row.s > 0)
      .sort((a, b) => b.s - a.s)
      .map((row) => row.entry);
  }, [entries, query]);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setCursor(0);
  }, []);

  const runEntry = useCallback(
    (entry: PaletteEntry) => {
      close();
      // Defer so the overlay is gone before the action can open a dialog.
      window.setTimeout(() => entry.run(), 0);
    },
    [close],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const isPaletteKey = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
      if (isPaletteKey) {
        event.preventDefault();
        setOpen((current) => !current);
        setQuery('');
        setCursor(0);
        return;
      }
      if (!open) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        setCursor((c) => (results.length ? (c + 1) % results.length : 0));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setCursor((c) => (results.length ? (c - 1 + results.length) % results.length : 0));
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const entry = results[cursor];
        if (entry) runEntry(entry);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, results, cursor, close, runEntry]);

  useEffect(() => {
    const onOpen = () => {
      setOpen(true);
      setQuery('');
      setCursor(0);
    };
    window.addEventListener(OPEN_PALETTE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PALETTE_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center bg-black/60 px-4 pt-[12vh]"
      onClick={close}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-lg overflow-hidden rounded-xl border border-gray-700 bg-dark-900 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-gray-800 px-3 py-2.5">
          <Search size={15} className="text-gray-500" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Type a command or panel name"
            aria-label="Search commands"
            className="w-full bg-transparent text-sm text-white placeholder:text-gray-500 focus:outline-none"
          />
          <kbd className="rounded border border-gray-700 px-1.5 py-0.5 text-[10px] text-gray-500">
            esc
          </kbd>
        </div>
        <ul role="listbox" aria-label="Commands" className="max-h-72 overflow-y-auto py-1">
          {results.length === 0 && (
            <li className="px-3 py-6 text-center text-xs text-gray-500">Nothing matches that.</li>
          )}
          {results.map((entry, index) => (
            <li key={entry.id}>
              <button
                type="button"
                role="option"
                aria-selected={index === cursor}
                onMouseEnter={() => setCursor(index)}
                onClick={() => runEntry(entry)}
                className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm ${
                  index === cursor ? 'bg-brand-500/15 text-white' : 'text-gray-300'
                }`}
              >
                <span className="w-16 shrink-0 text-[10px] font-bold uppercase tracking-wide text-gray-500">
                  {entry.group}
                </span>
                <span className="flex-1 truncate">{entry.label}</span>
                {entry.shortcut && (
                  <kbd className="rounded border border-gray-700 px-1.5 py-0.5 text-[10px] text-gray-500">
                    {entry.shortcut}
                  </kbd>
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

export default CommandPalette;
