import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  UnifiedChatStore,
  isSpamMessage,
  searchMessages,
  type AggregatedMessage,
} from '../unifiedChat';
import { chatAggregator } from '../chatAggregator';

const msg = (overrides: Partial<AggregatedMessage> & { id: string }): AggregatedMessage => ({
  platform: 'youtube',
  displayName: 'Viewer',
  content: 'hello chat',
  createdAt: new Date('2026-12-04T20:00:00Z'),
  ...overrides,
});

describe('unifiedChat spam filter', () => {
  it('passes an ordinary message', () => {
    expect(isSpamMessage(msg({ id: 'm1' }), []).spam).toBe(false);
  });

  it('flags banned giveaway phrases', () => {
    const result = isSpamMessage(
      msg({ id: 'm1', content: 'CRYPTO GIVEAWAY! Double your coins now' }),
      [],
    );
    expect(result.spam).toBe(true);
    expect(result.reason).toContain('banned phrase');
  });

  it('flags a bare link and multiple links', () => {
    expect(isSpamMessage(msg({ id: 'm1', content: 'https://spam.example/x' }), []).spam).toBe(
      true,
    );
    expect(
      isSpamMessage(msg({ id: 'm1', content: 'see https://a.example and https://b.example' }), [])
        .spam,
    ).toBe(true);
    // A link inside a real sentence is fine.
    expect(
      isSpamMessage(
        msg({ id: 'm1', content: 'Here is the article I mentioned https://news.example/story' }),
        [],
      ).spam,
    ).toBe(false);
  });

  it('flags repeated-character and all-caps floods', () => {
    expect(isSpamMessage(msg({ id: 'm1', content: 'aaaaaaaaaaaaaa' }), []).spam).toBe(true);
    expect(
      isSpamMessage(msg({ id: 'm1', content: 'THIS IS ALL CAPS SHOUTING AT EVERYONE HERE' }), [])
        .spam,
    ).toBe(true);
    expect(isSpamMessage(msg({ id: 'm1', content: 'Short CAPS ok' }), []).spam).toBe(false);
  });

  it('flags the same author repeating one message', () => {
    const history = [0, 1, 2].map((i) =>
      msg({ id: `h${i}`, content: 'buy now', createdAt: new Date('2026-12-04T20:00:00Z') }),
    );
    expect(
      isSpamMessage(
        msg({ id: 'm4', content: 'buy now', createdAt: new Date('2026-12-04T20:00:30Z') }),
        history,
      ).spam,
    ).toBe(true);
    // A different author saying the same thing is not a flood.
    expect(
      isSpamMessage(
        msg({
          id: 'm5',
          displayName: 'SomeoneElse',
          content: 'buy now',
          createdAt: new Date('2026-12-04T20:00:30Z'),
        }),
        history,
      ).spam,
    ).toBe(false);
  });

  it('flags a per-author message burst', () => {
    const history = [0, 1, 2, 3, 4, 5].map((i) =>
      msg({ id: `h${i}`, content: `burst ${i}`, createdAt: new Date('2026-12-04T20:00:00Z') }),
    );
    expect(
      isSpamMessage(
        msg({ id: 'm7', content: 'one more', createdAt: new Date('2026-12-04T20:00:05Z') }),
        history,
      ).spam,
    ).toBe(true);
  });
});

describe('unifiedChat search', () => {
  const messages = [
    msg({ id: '1', displayName: 'Alice', content: 'Go Cats go!' }),
    msg({ id: '2', platform: 'twitch', displayName: 'Bob', content: 'great stream tonight' }),
    msg({ id: '3', displayName: 'Alice', content: 'when does the Q&A start?' }),
  ];

  it('matches text across author and content', () => {
    expect(searchMessages(messages, { query: 'alice' }).map((m) => m.id)).toEqual(['1', '3']);
    expect(searchMessages(messages, { query: 'q&a' }).map((m) => m.id)).toEqual(['3']);
  });

  it('filters by platform and author', () => {
    expect(searchMessages(messages, { platform: 'twitch' }).map((m) => m.id)).toEqual(['2']);
    expect(searchMessages(messages, { author: 'bob' }).map((m) => m.id)).toEqual(['2']);
    expect(searchMessages(messages, { query: 'stream', platform: 'youtube' })).toEqual([]);
  });

  it('returns everything with empty filters', () => {
    expect(searchMessages(messages, {}).length).toBe(3);
  });
});

describe('UnifiedChatStore', () => {
  let store: UnifiedChatStore;

  beforeEach(() => {
    window.localStorage.clear();
    chatAggregator.stop();
    chatAggregator.clearHistory();
    store = new UnifiedChatStore();
  });

  afterEach(() => {
    store.stop();
    chatAggregator.stop();
    chatAggregator.clearHistory();
    vi.restoreAllMocks();
  });

  it('filters spam from the visible feed but keeps the count', () => {
    store.injectForTest([
      msg({ id: 'good', content: 'love this segment' }),
      msg({ id: 'spam', content: 'CRYPTO GIVEAWAY double your money' }),
    ]);
    const snap = store.getSnapshot();
    expect(snap.messages.map((m) => m.id)).toEqual(['good']);
    expect(snap.spamFilteredCount).toBe(1);
    expect(store.searchAll({ query: 'giveaway' }).map((m) => m.id)).toEqual(['spam']);
  });

  it('pins a message and keeps it in the pinned list', () => {
    store.injectForTest([
      msg({ id: 'a', content: 'first' }),
      msg({ id: 'b', content: 'pin me' }),
    ]);
    expect(store.pinMessage('b')).toBe(true);
    expect(store.pinMessage('missing')).toBe(false);
    expect(store.getSnapshot().pinned.map((m) => m.id)).toEqual(['b']);
    store.unpinMessage('b');
    expect(store.getSnapshot().pinned).toEqual([]);
  });

  it('hides a message and unpins it at the same time', () => {
    store.injectForTest([msg({ id: 'a', content: 'hide me' })]);
    store.pinMessage('a');
    store.hideMessage('a');
    const snap = store.getSnapshot();
    expect(snap.messages).toEqual([]);
    expect(snap.pinned).toEqual([]);
    expect(snap.hiddenIds).toEqual(['a']);
  });

  it('blocks and unblocks a user, hiding their messages and persisting the block', () => {
    store.injectForTest([
      msg({ id: 'a', displayName: 'Troll', content: 'first' }),
      msg({ id: 'b', displayName: 'Friend', content: 'hi' }),
    ]);
    store.blockUser('youtube', 'Troll');
    let snap = store.getSnapshot();
    expect(snap.messages.map((m) => m.id)).toEqual(['b']);
    expect(snap.blockedUsers).toHaveLength(1);
    // Blocking is case-insensitive and survives a fresh store (localStorage).
    const fresh = new UnifiedChatStore();
    expect(fresh.isBlocked('youtube', 'troll')).toBe(true);
    fresh.injectForTest([msg({ id: 'c', displayName: 'TROLL', content: 'again' })]);
    expect(fresh.getSnapshot().messages).toEqual([]);
    fresh.unblockUser('youtube', 'Troll');
    expect(fresh.getSnapshot().messages.map((m) => m.id)).toEqual(['c']);
    expect(fresh.getSnapshot().blockedUsers).toEqual([]);
    fresh.stop();
  });

  it('refuses a reply when the platform has no live connector', async () => {
    const result = await store.replyToMessage(msg({ id: 'a', platform: 'twitch' }), 'hi');
    expect(result.sent).toBe(false);
    expect(result.reason).toContain('twitch');
  });

  it('reports reply eligibility per platform', () => {
    store.setPlatformStatus({ youtube: { connected: false, reason: 'No live broadcast.' } });
    const eligibility = store.replyEligibility();
    expect(eligibility.youtube?.canReply).toBe(false);
    expect(eligibility.youtube?.reason).toBe('No live broadcast.');
    expect(eligibility.twitch?.canReply).toBe(false);
  });

  it('sends a reply through the aggregator when the platform is active', async () => {
    const sendSpy = vi.spyOn(chatAggregator, 'sendMessage').mockResolvedValue(true);
    vi.spyOn(chatAggregator, 'getActivePlatforms').mockReturnValue(['youtube']);
    const result = await store.replyToMessage(msg({ id: 'a', platform: 'youtube' }), 'thanks!');
    expect(result.sent).toBe(true);
    expect(sendSpy).toHaveBeenCalledWith('youtube', 'thanks!');
  });

  it('notifies subscribers with a fresh snapshot on each change', () => {
    const seen: string[][] = [];
    store.subscribe((snap) => seen.push(snap.messages.map((m) => m.id)));
    store.injectForTest([msg({ id: 'a', content: 'hello' })]);
    store.hideMessage('a');
    expect(seen).toEqual([[], ['a'], []]);
  });
});
