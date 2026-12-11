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
 */
import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export interface CollapsibleSectionProps {
  title: string;
  icon?: ReactNode;
  /** Open on first render. Defaults to closed. */
  defaultOpen?: boolean;
  /** Small right-aligned badge, e.g. a count. */
  badge?: string | number;
  children: ReactNode;
}

export default function CollapsibleSection({
  title,
  icon,
  defaultOpen = false,
  badge,
  children,
}: CollapsibleSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();

  return (
    <section className="rounded-lg border border-gray-800 bg-dark-900/40">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={bodyId}
        className="flex w-full items-center gap-2 px-2.5 py-2 text-left"
      >
        <span className="text-gray-500">{icon}</span>
        <span className="flex-1 text-[11px] font-bold uppercase tracking-wide text-gray-300">
          {title}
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
