import React, { useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { applyServiceWorkerUpdate } from '../services/pwa';

export interface PWAUpdateBannerProps {
  /** A waiting service worker is ready to install. */
  updateAvailable: boolean;
  /** True while a broadcast is live — the banner never shows then. */
  broadcastLive: boolean;
  /** Called after the director dismisses the banner. */
  onDismiss?: () => void;
}

/**
 * Service-worker update banner (Assembly Bible Phase 2, item 7).
 *
 * An update is NEVER applied automatically and NEVER while a broadcast
 * is live: the banner only renders when an update is waiting AND the
 * studio is not live, and "Update now" is the director's explicit
 * confirmation. "Later" applies the update on the next clean start
 * (the waiting worker activates when the tab is next opened fresh).
 */
const PWAUpdateBanner: React.FC<PWAUpdateBannerProps> = ({
  updateAvailable,
  broadcastLive,
  onDismiss,
}) => {
  const [applying, setApplying] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!updateAvailable || broadcastLive || applying) return null;

  const handleUpdate = async () => {
    setFailed(false);
    const applied = await applyServiceWorkerUpdate();
    if (applied) {
      // The worker activates and the page reloads on controllerchange
      // (see services/pwa.ts). Show a transient state until then.
      setApplying(true);
    } else {
      setFailed(true);
    }
  };

  return (
    <div className="fixed bottom-4 left-4 right-4 z-[9999]">
      <div className="max-w-md mx-auto bg-gray-900 rounded-2xl shadow-2xl border border-gray-700 p-4">
        <div className="flex items-start gap-3">
          <div className="bg-brand-500/20 p-2 rounded-xl flex-shrink-0">
            <RefreshCw size={20} className="text-brand-400" aria-hidden="true" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="font-bold text-white text-sm">ChatScream update ready</h3>
            <p className="text-gray-400 text-xs mt-0.5 leading-relaxed">
              A new version is downloaded. Update now to get it — the studio
              will reload once. Your scenes and projects are saved.
            </p>
            {failed && (
              <p className="text-red-400 text-xs mt-1">
                Couldn't apply the update — it will install on your next visit.
              </p>
            )}
            <div className="flex gap-2 mt-3">
              <button
                onClick={handleUpdate}
                className="px-4 py-1.5 bg-brand-500 hover:bg-brand-600 text-white font-bold text-xs rounded-lg transition-colors"
              >
                Update now
              </button>
              <button
                onClick={onDismiss}
                className="px-3 py-1.5 text-gray-400 hover:text-white text-xs rounded-lg transition-colors"
              >
                Later
              </button>
            </div>
          </div>
          <button
            onClick={onDismiss}
            aria-label="Dismiss update"
            className="text-gray-500 hover:text-white flex-shrink-0"
          >
            <X size={16} />
          </button>
        </div>
      </div>
    </div>
  );
};

export default PWAUpdateBanner;
