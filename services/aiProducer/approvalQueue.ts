/**
 * AI broadcast producer — manual approval queue (Assembly Bible item 22).
 *
 * The hard gate for sensitive (on-air) actions. A sensitive suggestion is
 * queued here and can only execute after a human approves that specific
 * queued item. Approving is one-shot: the approval covers that item only,
 * never the action in general, and never a future suggestion. Items expire
 * after a TTL so a stale approval can never fire on a changed show.
 *
 * The queue never executes anything itself — the engine owns execution
 * and asks the queue whether an item was approved.
 */

export interface ApprovalItem {
  id: string;
  /** Suggestion this approval gates. */
  suggestionId: string;
  capability: string;
  actionId: string;
  title: string;
  detail: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  createdAt: number;
  decidedAt?: number;
}

export const DEFAULT_APPROVAL_TTL_MS = 5 * 60_000;

export class ApprovalQueue {
  private items = new Map<string, ApprovalItem>();
  private counter = 0;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_APPROVAL_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  /** Queue a sensitive suggestion for manual approval. Returns the item id. */
  enqueue(input: Omit<ApprovalItem, 'id' | 'status' | 'createdAt'>): string {
    const id = `appr_${this.now()}_${++this.counter}`;
    this.items.set(id, { ...input, id, status: 'pending', createdAt: this.now() });
    return id;
  }

  get(id: string): ApprovalItem | undefined {
    return this.items.get(id);
  }

  /** Approve one queued item. Returns false when unknown, decided, or expired. */
  approve(id: string): boolean {
    const item = this.items.get(id);
    if (!item || item.status !== 'pending') return false;
    if (this.isExpired(item)) {
      item.status = 'expired';
      return false;
    }
    item.status = 'approved';
    item.decidedAt = this.now();
    return true;
  }

  /** Reject one queued item. Returns false when unknown or already decided. */
  reject(id: string): boolean {
    const item = this.items.get(id);
    if (!item || item.status !== 'pending') return false;
    item.status = 'rejected';
    item.decidedAt = this.now();
    return true;
  }

  /** True only for a pending item that has not expired. */
  isApprovable(id: string): boolean {
    const item = this.items.get(id);
    return !!item && item.status === 'pending' && !this.isExpired(item);
  }

  /** Mark every pending item past its TTL as expired. Returns the count. */
  sweepExpired(nowMs: number = this.now()): number {
    let expired = 0;
    for (const item of this.items.values()) {
      if (item.status === 'pending' && nowMs - item.createdAt > this.ttlMs) {
        item.status = 'expired';
        expired += 1;
      }
    }
    return expired;
  }

  pending(): ApprovalItem[] {
    this.sweepExpired();
    return [...this.items.values()].filter((i) => i.status === 'pending');
  }

  all(): ApprovalItem[] {
    return [...this.items.values()];
  }

  private isExpired(item: ApprovalItem): boolean {
    return this.now() - item.createdAt > this.ttlMs;
  }
}
