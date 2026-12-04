import { useEffect, useState } from 'react';

/**
 * Online/offline status for the PWA offline indicator.
 *
 * Assembly Bible Phase 2, item 7. `navigator.onLine` is only a snapshot
 * (true means "a network interface is up", not "the internet works"), so
 * this hook reports connectivity transitions via the `online` / `offline`
 * events and is presented in the UI as a status indicator, never as a
 * guarantee. The service worker's navigation fallback is what actually
 * keeps the studio usable offline.
 */
export const useOnlineStatus = (): boolean => {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );

  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  return isOnline;
};
