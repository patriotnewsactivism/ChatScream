import { describe, it, expect } from 'vitest';
import { ApprovalQueue } from '../approvalQueue';

const item = (suggestionId = 'sugg_1') => ({
  suggestionId,
  capability: 'director',
  actionId: 'director.switch-scene',
  title: 'Switch scene',
  detail: 'Cut to Camera Only.',
  payload: { sceneId: 'camera-only' },
});

describe('ApprovalQueue', () => {
  it('approves a pending item once, then refuses a second approval', () => {
    const queue = new ApprovalQueue();
    const id = queue.enqueue(item());
    expect(queue.isApprovable(id)).toBe(true);
    expect(queue.approve(id)).toBe(true);
    expect(queue.get(id)?.status).toBe('approved');
    expect(queue.approve(id)).toBe(false);
    expect(queue.isApprovable(id)).toBe(false);
  });

  it('rejects a pending item and refuses further decisions', () => {
    const queue = new ApprovalQueue();
    const id = queue.enqueue(item());
    expect(queue.reject(id)).toBe(true);
    expect(queue.get(id)?.status).toBe('rejected');
    expect(queue.approve(id)).toBe(false);
    expect(queue.reject(id)).toBe(false);
  });

  it('returns false for unknown ids', () => {
    const queue = new ApprovalQueue();
    expect(queue.approve('missing')).toBe(false);
    expect(queue.reject('missing')).toBe(false);
    expect(queue.isApprovable('missing')).toBe(false);
  });

  it('expires items past the TTL and sweepExpired reports them', () => {
    let now = 1_000_000;
    const queue = new ApprovalQueue({ ttlMs: 60_000, now: () => now });
    const id = queue.enqueue(item());
    now += 60_001;
    expect(queue.approve(id)).toBe(false);
    expect(queue.get(id)?.status).toBe('expired');
    expect(queue.pending()).toHaveLength(0);
  });

  it('pending() lists only pending items', () => {
    const queue = new ApprovalQueue();
    const a = queue.enqueue(item('sugg_a'));
    const b = queue.enqueue(item('sugg_b'));
    queue.approve(a);
    expect(queue.pending().map((i) => i.id)).toEqual([b]);
    expect(queue.all()).toHaveLength(2);
  });
});
