/**
 * Unified Live Chat store (Assembly Bible Item 19)
 *
 * Wraps the singleton `chatAggregator` (YouTube / Twitch / Facebook inbound
 * connectors + outbound reply) and adds the moderation/search layer the
 * broadcast workflow needs on top of the raw feed:
 *
 * - searchable chat history (text, platform, author)
 * - pinned comments (kept at the top of the feed)
 * - spam filtering (link spam, repeat floods, caps floods, banned phrases,
 *   per-author rate bursts) with a visible filtered count
 * - blocked-user management (persisted to localStorage)
 * - per-message hide (moderator remove from the feed)
 * - replies back to a platform, gated on that platform actually being
 *   connected — a reply is never claimed to work without a live connector.
 *
 * The store is transport-agnostic: it never fetches credentials itself. The
 * aggregator is started by App.tsx from `GET /api/streaming/chat-config`,
 * which resolves tokens server-side from the connected destinations.
 */

import { chatAggregator, type AggregatedMessage, type ChatPlatform } from './chatAggregator';

export type { AggregatedMessage, ChatPlatform };

export interface BlockedUser {
  platform: ChatPlatform;
  displayName: string;
  blockedAt: number;
}

export interface SpamFilterResult {
  spam: boolean;
  reason?: string;
}

export interface SearchFilters {
  query?: string;
  platform?: ChatPlatform;
  author?: string;
}

export interface PlatformStatus {
  connected: boolean;
  /** Human-readable reason when not connected (shown in the chat panel). */
  reason?: string;
}

export interface UnifiedChatSnapshot {
  /** Visible feed: history minus blocked / hidden / spam-filtered messages. */
  messages: AggregatedMessage[];
  pinned: AggregatedMessage[];
  blockedUsers: BlockedUser[];
  hiddenIds: string[];
  spamFilteredCount: number;
  activePlatforms: ChatPlatform[];
  platformStatus: Partial<Record<ChatPlatform, PlatformStatus>>;
}

export interface ReplyResult {
  sent: boolean;
  reason?: string;
}

const BLOCKED_USERS_STORAGE_KEY = 'chatscream.chat.blockedUsers.v1';
const MAX_HISTORY = 500;

/** Default banned phrases — scam / giveaway spam seen in live chats. */
export const DEFAULT_BANNED_PHRASES = [
  'free money',
  'crypto giveaway',
  'double your',
  'click here to win',
  'send me money',
  'guaranteed profit',
  'invest now and earn',
] as const;

const URL_PATTERN = /https?:\/\/\S+|www\.\S+\.\S+/gi;
const REPEAT_CHAR_PATTERN = /(.)\1{9,}/;

export interface SpamFilterOptions {
  bannedPhrases?: readonly string[];
  /** Same author + same content at least this many times in the window. */
  repeatThreshold?: number;
  repeatWindowMs?: number;
  /** Messages from one author inside the window before it counts as a burst. */
  burstThreshold?: number;
  burstWindowMs?: number;
}

export function isSpamMessage(
  message: AggregatedMessage,
  history: AggregatedMessage[],
  options: SpamFilterOptions = {},
): SpamFilterResult {
  const bannedPhrases = options.bannedPhrases ?? DEFAULT_BANNED_PHRASES;
  const repeatThreshold = options.repeatThreshold ?? 3;
  const repeatWindowMs = options.repeatWindowMs ?? 60_000;
  const burstThreshold = options.burstThreshold ?? 6;
  const burstWindowMs = options.burstWindowMs ?? 10_000;

  const content = (message.content || '').trim();
  if (!content) return { spam: true, reason: 'empty message' };

  const lower = content.toLowerCase();
  for (const phrase of bannedPhrases) {
    if (lower.includes(phrase.toLowerCase())) {
      return { spam: true, reason: `banned phrase: "${phrase}"` };
    }
  }

  const urls = content.match(URL_PATTERN) ?? [];
  const nonUrlText = content.replace(URL_PATTERN, '').trim();
  if (urls.length >= 2 || (urls.length === 1 && nonUrlText.length < 15)) {
    return { spam: true, reason: 'link spam' };
  }

  if (REPEAT_CHAR_PATTERN.test(content)) {
    return { spam: true, reason: 'repeated characters' };
  }

  const letters = content.replace(/[^a-zA-Z]/g, '');
  if (letters.length >= 20) {
    const caps = letters.replace(/[^A-Z]/g, '').length;
    if (caps / letters.length > 0.8) {
      return { spam: true, reason: 'all-caps flood' };
    }
  }

  const now = message.createdAt.getTime();
  const authorHistory = history.filter(
    (m) => m.platform === message.platform && m.displayName === message.displayName,
  );
  const repeats = authorHistory.filter(
    (m) => m.content.trim() === content && now - m.createdAt.getTime() <= repeatWindowMs,
  ).length;
  if (repeats >= repeatThreshold) {
    return { spam: true, reason: 'repeated message flood' };
  }
  const burst = authorHistory.filter(
    (m) => now - m.createdAt.getTime() <= burstWindowMs,
  ).length;
  if (burst >= burstThreshold) {
    return { spam: true, reason: 'message burst' };
  }

  return { spam: false };
}

export function searchMessages(
  messages: AggregatedMessage[],
  filters: SearchFilters,
): AggregatedMessage[] {
  const query = (filters.query || '').trim().toLowerCase();
  const author = (filters.author || '').trim().toLowerCase();
  return messages.filter((m) => {
    if (filters.platform && m.platform !== filters.platform) return false;
    if (author && !m.displayName.toLowerCase().includes(author)) return false;
    if (query) {
      const haystack = `${m.displayName} ${m.content}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

export const blockedUserKey = (platform: ChatPlatform, displayName: string): string =>
  `${platform}:${displayName.trim().toLowerCase()}`;

type SnapshotListener = (snapshot: UnifiedChatSnapshot) => void;

const readBlockedUsers = (): BlockedUser[] => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(BLOCKED_USERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is BlockedUser =>
        !!entry &&
        typeof entry === 'object' &&
        typeof (entry as BlockedUser).platform === 'string' &&
        typeof (entry as BlockedUser).displayName === 'string',
    );
  } catch {
    return [];
  }
};

const writeBlockedUsers = (users: BlockedUser[]): void => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(BLOCKED_USERS_STORAGE_KEY, JSON.stringify(users));
  } catch {
    // Persistence is best-effort; the in-memory list still applies.
  }
};

export class UnifiedChatStore {
  private listeners = new Set<SnapshotListener>();
  private history: AggregatedMessage[] = [];
  private spamFiltered = new Set<string>();
  private hiddenIds = new Set<string>();
  private pinnedIds: string[] = [];
  private blockedUsers: BlockedUser[] = readBlockedUsers();
  private platformStatus: Partial<Record<ChatPlatform, PlatformStatus>> = {};
  private unsubscribeAggregator: (() => void) | null = null;
  private spamOptions: SpamFilterOptions;

  constructor(spamOptions: SpamFilterOptions = {}) {
    this.spamOptions = spamOptions;
  }

  /** Start listening to the aggregator feed. Call once per broadcast session. */
  start(): void {
    this.stop();
    this.unsubscribeAggregator = chatAggregator.subscribe((messages) => {
      this.onAggregatorMessages(messages);
    });
  }

  stop(): void {
    this.unsubscribeAggregator?.();
    this.unsubscribeAggregator = null;
  }

  /** Platform connection state from GET /api/streaming/chat-config. */
  setPlatformStatus(status: Partial<Record<ChatPlatform, PlatformStatus>>): void {
    this.platformStatus = { ...status };
    this.emit();
  }

  getSnapshot(): UnifiedChatSnapshot {
    const blockedKeys = new Set(
      this.blockedUsers.map((u) => blockedUserKey(u.platform, u.displayName)),
    );
    const visible = this.history.filter(
      (m) =>
        !this.spamFiltered.has(m.id) &&
        !this.hiddenIds.has(m.id) &&
        !blockedKeys.has(blockedUserKey(m.platform, m.displayName)),
    );
    const pinned = this.pinnedIds
      .map((id) => visible.find((m) => m.id === id))
      .filter((m): m is AggregatedMessage => Boolean(m));
    return {
      messages: visible,
      pinned,
      blockedUsers: [...this.blockedUsers],
      hiddenIds: [...this.hiddenIds],
      spamFilteredCount: this.spamFiltered.size,
      activePlatforms: chatAggregator.getActivePlatforms(),
      platformStatus: { ...this.platformStatus },
    };
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  search(filters: SearchFilters): AggregatedMessage[] {
    return searchMessages(this.getSnapshot().messages, filters);
  }

  /** Full history search (includes spam-filtered / hidden, for moderation review). */
  searchAll(filters: SearchFilters): AggregatedMessage[] {
    return searchMessages(this.history, filters);
  }

  pinMessage(id: string): boolean {
    if (!this.history.some((m) => m.id === id)) return false;
    if (!this.pinnedIds.includes(id)) this.pinnedIds.push(id);
    this.emit();
    return true;
  }

  unpinMessage(id: string): void {
    this.pinnedIds = this.pinnedIds.filter((pinnedId) => pinnedId !== id);
    this.emit();
  }

  isPinned(id: string): boolean {
    return this.pinnedIds.includes(id);
  }

  /** Moderator remove: drops the message from the visible feed (not from history). */
  hideMessage(id: string): void {
    this.hiddenIds.add(id);
    this.pinnedIds = this.pinnedIds.filter((pinnedId) => pinnedId !== id);
    this.emit();
  }

  blockUser(platform: ChatPlatform, displayName: string): void {
    const key = blockedUserKey(platform, displayName);
    if (this.blockedUsers.some((u) => blockedUserKey(u.platform, u.displayName) === key)) return;
    this.blockedUsers.push({ platform, displayName: displayName.trim(), blockedAt: Date.now() });
    writeBlockedUsers(this.blockedUsers);
    this.emit();
  }

  unblockUser(platform: ChatPlatform, displayName: string): void {
    const key = blockedUserKey(platform, displayName);
    this.blockedUsers = this.blockedUsers.filter(
      (u) => blockedUserKey(u.platform, u.displayName) !== key,
    );
    writeBlockedUsers(this.blockedUsers);
    this.emit();
  }

  isBlocked(platform: ChatPlatform, displayName: string): boolean {
    const key = blockedUserKey(platform, displayName);
    return this.blockedUsers.some((u) => blockedUserKey(u.platform, u.displayName) === key);
  }

  /**
   * Reply to one message on its own platform. Returns sent:false with a
   * reason when that platform has no live connector — the UI must surface
   * the reason instead of pretending the reply went out.
   */
  async replyToMessage(message: AggregatedMessage, content: string): Promise<ReplyResult> {
    const text = content.trim();
    if (!text) return { sent: false, reason: 'Empty reply.' };
    if (!chatAggregator.getActivePlatforms().includes(message.platform)) {
      return {
        sent: false,
        reason: `${message.platform} chat is not connected for this stream.`,
      };
    }
    const sent = await chatAggregator.sendMessage(message.platform, text);
    if (!sent) {
      return { sent: false, reason: `Failed to send to ${message.platform}.` };
    }
    return { sent: true };
  }

  /** Reply eligibility per platform, for the composer UI. */
  replyEligibility(): Partial<Record<ChatPlatform, { canReply: boolean; reason?: string }>> {
    const active = new Set(chatAggregator.getActivePlatforms());
    const result: Partial<Record<ChatPlatform, { canReply: boolean; reason?: string }>> = {};
    for (const platform of ['youtube', 'twitch', 'facebook'] as ChatPlatform[]) {
      if (active.has(platform)) {
        result[platform] = { canReply: true };
      } else {
        result[platform] = {
          canReply: false,
          reason:
            this.platformStatus[platform]?.reason ||
            `${platform} chat is not connected for this stream.`,
        };
      }
    }
    return result;
  }

  /** Test / moderation-review hook: feed messages through the store directly. */
  injectForTest(messages: AggregatedMessage[]): void {
    this.onAggregatorMessages(messages);
  }

  clear(): void {
    this.history = [];
    this.spamFiltered.clear();
    this.hiddenIds.clear();
    this.pinnedIds = [];
    this.emit();
  }

  private onAggregatorMessages(messages: AggregatedMessage[]): void {
    // The aggregator hands over the full history each time; only classify
    // messages we have not seen yet so spam counters stay stable.
    const seen = new Set(this.history.map((m) => m.id));
    for (const message of messages) {
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      const result = isSpamMessage(message, this.history, this.spamOptions);
      if (result.spam) this.spamFiltered.add(message.id);
    }
    this.history = messages.slice(-MAX_HISTORY);
    this.emit();
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snapshot));
  }
}

export const unifiedChatStore = new UnifiedChatStore();
