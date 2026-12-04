import { describe, expect, it } from 'vitest';
import {
  computeBackoffDelay,
  BROADCAST_RECONNECT_BACKOFF,
  DESTINATION_RETRY_BACKOFF,
} from '../streaming/backoff';

describe('computeBackoffDelay', () => {
  it('starts at the base delay and doubles each attempt', () => {
    const random = () => 1; // no jitter: delay == capped exponential
    expect(computeBackoffDelay(0, { baseMs: 1000, maxMs: 30000, random })).toBe(1000);
    expect(computeBackoffDelay(1, { baseMs: 1000, maxMs: 30000, random })).toBe(2000);
    expect(computeBackoffDelay(2, { baseMs: 1000, maxMs: 30000, random })).toBe(4000);
    expect(computeBackoffDelay(3, { baseMs: 1000, maxMs: 30000, random })).toBe(8000);
  });

  it('caps at maxMs instead of growing unboundedly', () => {
    const random = () => 1;
    expect(computeBackoffDelay(10, { baseMs: 1000, maxMs: 30000, random })).toBe(30000);
    expect(computeBackoffDelay(20, { baseMs: 2000, maxMs: 30000, random })).toBe(30000);
  });

  it('applies full jitter within [0, capped]', () => {
    // random() == 0 -> immediate retry; 0.5 -> half the capped delay.
    expect(computeBackoffDelay(2, { baseMs: 1000, maxMs: 30000, random: () => 0 })).toBe(0);
    expect(computeBackoffDelay(2, { baseMs: 1000, maxMs: 30000, random: () => 0.5 })).toBe(2000);
  });

  it('never returns a negative or NaN delay for bad attempts', () => {
    expect(computeBackoffDelay(-1, { random: () => 1 })).toBe(1000);
    expect(computeBackoffDelay(NaN, { random: () => 1 })).toBe(1000);
  });

  it('broadcast reconnects cap at 30s and destination retries start at 2s', () => {
    expect(BROADCAST_RECONNECT_BACKOFF).toEqual({ baseMs: 1000, maxMs: 30000 });
    expect(DESTINATION_RETRY_BACKOFF).toEqual({ baseMs: 2000, maxMs: 30000 });
    const random = () => 1;
    expect(computeBackoffDelay(6, { ...BROADCAST_RECONNECT_BACKOFF, random })).toBe(30000);
    expect(computeBackoffDelay(0, { ...DESTINATION_RETRY_BACKOFF, random })).toBe(2000);
  });
});
