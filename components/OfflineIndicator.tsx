import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

/**
 * Offline status indicator (Assembly Bible Phase 2, item 7).
 *
 * A slim banner pinned under the top of the viewport while the browser
 * reports no connectivity. It is informational only: the service worker
 * keeps the studio shell and saved projects available offline, and
 * going live requires a connection, so the banner tells the director
 * what changed instead of pretending everything still works.
 */
const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-0 left-0 right-0 z-[9998] bg-amber-600 text-white text-center text-xs font-semibold px-3 py-1.5 flex items-center justify-center gap-1.5"
    >
      <WifiOff size={13} aria-hidden="true" />
      You're offline — studio and saved projects still work, streaming needs a connection.
    </div>
  );
};

export default OfflineIndicator;
