import { describe, it, expect } from 'vitest';
import {
  formatTimestamp,
  stripProtectedFields,
  sanitizeForBroadcast,
} from '../journalism';

describe('journalism client service', () => {
  it('formatTimestamp renders h:mm:ss and m:ss', () => {
    expect(formatTimestamp(0)).toBe('0:00');
    expect(formatTimestamp(65)).toBe('1:05');
    expect(formatTimestamp(3661)).toBe('1:01:01');
    expect(formatTimestamp(-5)).toBe('0:00');
  });

  it('stripProtectedFields removes notes at any depth', () => {
    const payload = {
      title: 'Rally',
      notes: [{ body: 'source: Jane Doe' }],
      nested: { researchNotes: 'secret', keep: 'public' },
      markers: [{ label: 'arrest', sourceIdentity: 'Jane' }],
    };
    const clean = stripProtectedFields(payload);
    expect(JSON.stringify(clean)).not.toContain('Jane Doe');
    expect(JSON.stringify(clean)).not.toContain('secret');
    expect(JSON.stringify(clean)).not.toContain('Jane');
    expect((clean as { nested: { keep: string } }).nested.keep).toBe('public');
    expect((clean as { title: string }).title).toBe('Rally');
  });

  it('sanitizeForBroadcast never passes a note to a destination', () => {
    const broadcastPayload = {
      streamTitle: 'Live from City Hall',
      lowerThird: 'Permit denied',
      protectedNotes: 'source phone number',
      internalNotes: 'do not mention the badge number',
    };
    const clean = sanitizeForBroadcast(broadcastPayload);
    expect(JSON.stringify(clean)).not.toContain('phone number');
    expect(JSON.stringify(clean)).not.toContain('badge number');
    expect((clean as { streamTitle: string }).streamTitle).toBe('Live from City Hall');
  });

  it('stripProtectedFields leaves primitives and arrays intact', () => {
    expect(stripProtectedFields('plain')).toBe('plain');
    expect(stripProtectedFields([1, { notes: 'x', ok: true }])).toEqual([1, { ok: true }]);
  });
});
