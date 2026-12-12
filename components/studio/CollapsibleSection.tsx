/**
 * CollapsibleSection — the sidebar's grouping primitive.
 *
 * The studio sidebar had grown to eleven panels stacked in one scroll
 * column, each with its own heading, so finding anything meant reading the
 * whole column. This groups related panels under one collapsible header:
 * the header is always visible (so you can see what exists), the body is
 * one click away.
 *
 * Closed sections stay mounted-but-hidden via `hidden` rather than being
 * unmounted, so panel-local state (a half-typed script, a scroll position)
 * survives a collapse. Only the visible section's controls are focusable.
 *
 * `advancedOnly` keeps expert panels out of Simple mode without unmounting
 * them, and `id` lets the command palette open and scroll to a section.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useStudioMode } from './studioMode';

export const OPEN_SECTION_EVENT = 'chatscream:open-section';

export interface OpenSectionDetail {
  id: string;
}

/** Ask a section to open and scroll itself into view. */
export function requestOpenSection(id: string) {
  window.dispatchEvent(new CustomEvent<OpenSectionDetail>(OPEN_SECTION_EVENT, { detail: { id } }));
}

export interface CollapsibleSectionProps {
  title: string;
  icon?: ReactNode;
  /** Open on first render. Defaults to closed. */
  defaultOpen?: boolean;
  /** Small right-aligned badge, e.g. a count. */
  badge?: string | number;
  /** One line of plain language under the title, for newcomers. */
  hint?: string;
  /** Hidden (not unmounted) unless the studio is in Advanced mode. */
  advancedOnly?: boolean;
  /** Stable id so the command palette can target this section. */
  id?: string;
  children: ReactNode;
}

export default function CollapsibleSection({
  title,
  icon,
  defaultOpen = false,
  badge,
  hint,
  advancedOnly = false,
  id,
  children,
}: CollapsibleSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const sectionRef = useRef<HTMLElement | null>(null);
  const { isAdvanced } = useStudioMode();

  useEffect(() => {
    if (!id) return undefined;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<OpenSectionDetail>).detail;
      if (!detail || detail.id !== id) return;
      setOpen(true);
      sectionRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    window.addEventListener(OPEN_SECTION_EVENT, handler);
    return () => window.removeEventListener(OPEN_SECTION_EVENT, handler);
  }, [id]);

  const hiddenByMode = advancedOnly && !isAdvanced;

  return (
    <section
      ref={sectionRef}
      data-studio-section={id}
      hidden={hiddenByMode}
      className="rounded-lg border border-gray-800 bg-dark-900/40"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={bodyId}
        className="flex w-full items-center gap-2 px-2.5 py-2 text-left hover:bg-dark-900/70"
      >
        <span className="text-gray-500">{icon}</span>
        <span className="flex-1">
          <span className="block text-[11px] font-bold uppercase tracking-wide text-gray-300">
            {title}
          </span>
          {hint && !open && (
            <span className="mt-0.5 block text-[11px] font-normal normal-case leading-snug text-gray-500">
              {hint}
            </span>
          )}
        </span>
        {badge !== undefined && (
          <span className="rounded-full bg-gray-800 px-1.5 py-0.5 text-[9px] font-semibold text-gray-400">
            {badge}
          </span>
        )}
        <ChevronDown
          size={13}
          className={`text-gray-500 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      <div id={bodyId} hidden={!open} className="space-y-3 border-t border-gray-800 px-2.5 py-2.5">
        {children}
      </div>
    </section>
  );
}
