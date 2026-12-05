/**
 * Shared scream fraud rules (item 20) — the same module the server runs,
 * tested here through the client import path.
 */
import { describe, expect, it } from 'vitest';
import { assessDonationRisk, screenMessage } from '../../shared/screamFraud.js';

const NOW = 1_000_000;

const recent = (count: number, overrides: Record<string, unknown> = {}) =>
  Array.from({ length: count }, (_, i) => ({
    donorName: 'Fan',
    amountCents: 500,
    message: `message ${i}`,
    createdAtMs: NOW - i * 5_000,
    ...overrides,
  }));

describe('screenMessage', () => {
  it('masks screened words and reports them', () => {
    const result = screenMessage('This is shit and damn good');
    expect(result.text).toBe('This is **** and **** good');
    expect(result.flagged).toBe(true);
    expect(result.matchedWords).toEqual(['shit', 'damn']);
  });

  it('leaves clean messages untouched', () => {
    expect(screenMessage('Great show!')).toEqual({
      text: 'Great show!',
      flagged: false,
      matchedWords: [],
    });
  });
});

describe('assessDonationRisk', () => {
  it('allows a clean first donation', () => {
    const result = assessDonationRisk({
      donorName: 'Fan',
      amountCents: 1000,
      message: 'Great show!',
      recentDonations: [],
      now: NOW,
    });
    expect(result).toEqual({ riskScore: 0, flags: [], action: 'allow' });
  });

  it('reviews a burst of 3 donations in a minute', () => {
    const result = assessDonationRisk({
      donorName: 'Fan',
      amountCents: 500,
      message: 'Again!',
      recentDonations: recent(3),
      now: NOW,
    });
    expect(result.action).toBe('review');
    expect(result.flags).toContain('velocity_review');
  });

  it('blocks a burst of 5 donations in a minute', () => {
    const result = assessDonationRisk({
      donorName: 'Fan',
      amountCents: 500,
      message: 'Again!',
      recentDonations: recent(5),
      now: NOW,
    });
    expect(result.action).toBe('block');
    expect(result.flags).toContain('velocity_block');
  });

  it('blocks a card-testing pattern of small rapid donations', () => {
    const result = assessDonationRisk({
      donorName: 'Tester',
      amountCents: 500,
      message: 'test',
      recentDonations: recent(5, { donorName: 'Tester' }),
      now: NOW,
    });
    expect(result.action).toBe('block');
    expect(result.flags).toContain('card_testing');
  });

  it('ignores old donations outside the windows', () => {
    const result = assessDonationRisk({
      donorName: 'Fan',
      amountCents: 500,
      message: 'Back again',
      recentDonations: recent(5).map((d) => ({ ...d, createdAtMs: NOW - 10 * 60_000 })),
      now: NOW,
    });
    expect(result.action).toBe('allow');
  });

  it('flags repeated messages, links, and impersonating names', () => {
    const repeated = assessDonationRisk({
      donorName: 'Fan',
      amountCents: 500,
      message: 'Check this out',
      recentDonations: [
        { donorName: 'Fan', amountCents: 500, message: 'Check this out', createdAtMs: NOW - 1000 },
      ],
      now: NOW,
    });
    expect(repeated.flags).toContain('repeated_message');

    const link = assessDonationRisk({
      donorName: 'Fan',
      amountCents: 500,
      message: 'See https://example.com',
      recentDonations: [],
      now: NOW,
    });
    expect(link.flags).toContain('link_in_message');
    expect(link.action).toBe('allow');

    const impersonator = assessDonationRisk({
      donorName: 'Admin',
      amountCents: 500,
      message: 'Official message',
      recentDonations: [],
      now: NOW,
    });
    expect(impersonator.flags).toContain('impersonating_name');
    expect(impersonator.action).toBe('review');
  });

  it('flags large amounts for review without blocking', () => {
    const result = assessDonationRisk({
      donorName: 'Whale',
      amountCents: 50000,
      message: 'Enjoy!',
      recentDonations: [],
      now: NOW,
    });
    expect(result.flags).toContain('large_amount');
    expect(result.action).toBe('allow');
  });

  it('caps the risk score at 100', () => {
    const result = assessDonationRisk({
      donorName: 'Admin',
      amountCents: 50000,
      message: 'shit https://example.com',
      recentDonations: recent(5, { donorName: 'Admin' }),
      now: NOW,
    });
    expect(result.riskScore).toBeLessThanOrEqual(100);
    expect(result.action).toBe('block');
  });
});
