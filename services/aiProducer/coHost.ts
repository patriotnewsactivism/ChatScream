/**
 * AI broadcast producer — co-host feed interface (Assembly Bible item 22).
 *
 * Item 22 does NOT build avatar sources — that is item 23's work. This
 * module is the seam item 23 consumes: avatar (or guest) feeds register
 * themselves here as authorised co-host feeds, and the AI producer can
 * then propose bringing one in or taking one out. Only feeds marked
 * `authorized` are ever proposed; an unauthorised feed is invisible to
 * the producer.
 *
 * A feed owns its own bring-in / removal behaviour (typically: add or
 * remove its source from the active scene). The producer only asks.
 */

export type CoHostFeedStatus = 'standby' | 'live' | 'unavailable';

export interface CoHostFeed {
  /** Stable id, e.g. the avatar persona id or guest id. */
  id: string;
  name: string;
  kind: 'avatar' | 'guest';
  /** Only authorised feeds may be proposed on air. */
  authorized: boolean;
  status: CoHostFeedStatus;
  /** Scene source id this feed renders through, when bound. */
  sourceId?: string;
  /** Add the feed to the program scene. Returns false when it cannot. */
  bringIn: () => boolean;
  /** Remove the feed from the program scene. */
  remove: () => void;
}

class CoHostFeedRegistry {
  private feeds = new Map<string, CoHostFeed>();

  register(feed: CoHostFeed): void {
    this.feeds.set(feed.id, feed);
  }

  unregister(id: string): void {
    this.feeds.delete(id);
  }

  get(id: string): CoHostFeed | undefined {
    return this.feeds.get(id);
  }

  list(): CoHostFeed[] {
    return [...this.feeds.values()];
  }

  /** Feeds the AI producer is allowed to propose: authorised ones only. */
  listAuthorised(): CoHostFeed[] {
    return this.list().filter((f) => f.authorized);
  }

  clear(): void {
    this.feeds.clear();
  }
}

/** Singleton registry item 23 registers avatar feeds into. */
export const coHostFeedRegistry = new CoHostFeedRegistry();
