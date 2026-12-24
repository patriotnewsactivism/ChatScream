import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import ScreamDonation from '../components/ScreamDonation';
import { buildApiUrl } from '../services/apiClient';

type LookupState =
  | { status: 'loading' }
  | { status: 'found'; displayName: string }
  | { status: 'missing' }
  | { status: 'error' };

/**
 * ScreamPage — public, unauthenticated page where a viewer can send a paid
 * ChatScream to a streamer. Shareable at /scream/:streamerUid.
 *
 * The streamer is looked up before the form shows, so a mistyped or made-up
 * link says so up front instead of failing at payment, and the name shown
 * comes from the streamer's account rather than from the link.
 */
const ScreamPage: React.FC = () => {
  const { streamerUid } = useParams<{ streamerUid: string }>();
  const [lookup, setLookup] = useState<LookupState>({ status: 'loading' });

  useEffect(() => {
    if (!streamerUid) return;
    let cancelled = false;
    setLookup({ status: 'loading' });
    fetch(buildApiUrl(`/api/scream/streamer/${encodeURIComponent(streamerUid)}`))
      .then(async (res) => {
        if (cancelled) return;
        if (res.status === 404) {
          setLookup({ status: 'missing' });
          return;
        }
        if (!res.ok) {
          setLookup({ status: 'error' });
          return;
        }
        const data = (await res.json()) as { displayName?: string };
        if (!cancelled) {
          setLookup({ status: 'found', displayName: data.displayName || 'this streamer' });
        }
      })
      .catch(() => {
        if (!cancelled) setLookup({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [streamerUid]);

  const shell = (body: React.ReactNode) => (
    <div className="min-h-screen bg-dark-950 flex flex-col items-center justify-center p-4">
      <Link to="/" className="mb-8 text-2xl font-bold text-white">
        Chat<span className="text-brand-400">Scream</span>
      </Link>
      {body}
    </div>
  );

  if (!streamerUid || lookup.status === 'missing') {
    return shell(
      <p className="max-w-sm text-center text-gray-400">
        This ChatScream link doesn&apos;t match a streamer. Ask the streamer for their current link.
      </p>,
    );
  }

  if (lookup.status === 'loading') {
    return shell(<p className="text-gray-400">Finding the streamer…</p>);
  }

  if (lookup.status === 'error') {
    return shell(
      <p className="max-w-sm text-center text-gray-400">
        ChatScream couldn&apos;t load this streamer right now. Try again in a minute.
      </p>,
    );
  }

  return shell(<ScreamDonation streamerUid={streamerUid} streamerName={lookup.displayName} />);
};

export default ScreamPage;
