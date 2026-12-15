import { useState } from 'react';
import { ExternalLink, FileVideo, Phone, Presentation, ShieldCheck } from 'lucide-react';
import Teleprompter from '../Teleprompter';

// Fixed trusted origin; do not accept a query-string URL or inject user-supplied HTML.
export const LIVE_REVIEW_DESK_URL = 'https://livedesk.wtpnews.org/';
export const LIVE_REVIEW_PHONE = '346-646-0065';
export const LIVE_REVIEW_ADMIN_EMAIL = 'don@donmatthews.live';

export function canOpenPrivateReviewDesk(
  email: string | null | undefined,
  role: string | null | undefined,
): boolean {
  return email?.trim().toLowerCase() === LIVE_REVIEW_ADMIN_EMAIL && role === 'admin';
}

/** Private studio workspace. The embedded desk retains its OWN passcode and server-side auth. */
export default function LiveReviewDeskPanel() {
  const [prompterOpen, setPrompterOpen] = useState(false);
  return (
    <section className="flex flex-1 min-h-0 flex-col bg-dark-950 text-gray-100" aria-label="American Injustice Live Review Desk">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-gray-800 bg-dark-900 px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-white">American Injustice · We The People News Live Review Desk</h2>
          <p className="mt-1 text-xs text-gray-400">Private master-admin workspace · Marcus Cole · evidence review and production</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href="tel:+13466460065" aria-label="Call the WTP News studio at 346-646-0065"
            className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 px-3 py-2 text-xs font-bold text-emerald-300">
            <Phone size={14} aria-hidden="true" /> {LIVE_REVIEW_PHONE}
          </a>
          <button type="button" onClick={() => setPrompterOpen((value) => !value)} aria-expanded={prompterOpen}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-700 px-3 py-2 text-xs hover:bg-gray-800">
            <Presentation size={14} aria-hidden="true" /> {prompterOpen ? 'Hide prompter' : 'Teleprompter'}
          </button>
          <a href={LIVE_REVIEW_DESK_URL} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-3 py-2 text-xs font-semibold text-white">
            <ExternalLink size={14} aria-hidden="true" /> Open full desk
          </a>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="min-h-[400px] flex-1 bg-black">
          <iframe
            title="American Injustice Live Review Desk"
            src={LIVE_REVIEW_DESK_URL}
            className="h-full min-h-[400px] w-full border-0"
            allow="camera; microphone; autoplay; fullscreen; display-capture; clipboard-read; clipboard-write"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
        {prompterOpen && (
          <aside aria-label="Private teleprompter" className="max-h-[45vh] min-h-[260px] w-full overflow-y-auto border-t border-gray-800 p-3 lg:max-h-none lg:w-[360px] lg:border-l lg:border-t-0">
            <Teleprompter />
          </aside>
        )}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-gray-800 px-4 py-2 text-[11px] text-gray-400">
        <span className="inline-flex items-center gap-1"><ShieldCheck size={12} aria-hidden="true" /> LiveDesk sign-in remains required</span>
        <span className="inline-flex items-center gap-1"><FileVideo size={12} aria-hidden="true" /> Use Evidence inside the desk to load files or pop up links</span>
        <span>Camera, mic, and screen capture may require opening the full desk in its own tab.</span>
      </footer>
    </section>
  );
}
