import { useCallback, useEffect, useState } from 'react';
import {
  unifiedChatStore,
  type AggregatedMessage,
  type ChatPlatform,
  type SearchFilters,
  type UnifiedChatSnapshot,
} from '../services/unifiedChat';

/**
 * React binding for the unified live chat store (Assembly Bible Item 19).
 * The store wraps the platform aggregator and adds search, pinning, spam
 * filtering, blocked users, hide, and gated replies.
 */
export function useUnifiedChat() {
  const [snapshot, setSnapshot] = useState<UnifiedChatSnapshot>(() =>
    unifiedChatStore.getSnapshot(),
  );

  useEffect(() => unifiedChatStore.subscribe(setSnapshot), []);

  const search = useCallback((filters: SearchFilters) => unifiedChatStore.search(filters), []);
  const pinMessage = useCallback((id: string) => unifiedChatStore.pinMessage(id), []);
  const unpinMessage = useCallback((id: string) => unifiedChatStore.unpinMessage(id), []);
  const hideMessage = useCallback((id: string) => unifiedChatStore.hideMessage(id), []);
  const blockUser = useCallback(
    (platform: ChatPlatform, displayName: string) =>
      unifiedChatStore.blockUser(platform, displayName),
    [],
  );
  const unblockUser = useCallback(
    (platform: ChatPlatform, displayName: string) =>
      unifiedChatStore.unblockUser(platform, displayName),
    [],
  );
  const replyToMessage = useCallback(
    (message: AggregatedMessage, content: string) =>
      unifiedChatStore.replyToMessage(message, content),
    [],
  );
  const replyEligibility = useCallback(
    () => unifiedChatStore.replyEligibility(),
    [],
  );

  return {
    ...snapshot,
    search,
    pinMessage,
    unpinMessage,
    hideMessage,
    blockUser,
    unblockUser,
    replyToMessage,
    replyEligibility,
  };
}
