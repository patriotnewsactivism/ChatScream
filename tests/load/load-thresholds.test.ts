import { describe, expect, it } from 'vitest';
// @ts-expect-error - plain .mjs helper, exercised through vitest; types are JSDoc-only.
import { evaluateResults, percentile, summarizeLatencies } from '../../scripts/load/load-config.mjs';

describe('load-test threshold evaluation', () => {
  it('computes percentiles over sorted latencies', () => {
    expect(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 50)).toBe(50);
    expect(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 95)).toBe(100);
    expect(percentile([], 95)).toBe(0);
    expect(summarizeLatencies([])).toEqual({ count: 0, p50: 0, p95: 0, p99: 0, max: 0 });
  });

  it('passes a clean run inside every threshold', () => {
    const result = evaluateResults({
      attempted: 50,
      failed: 0,
      connectMs: Array(50).fill(120),
      roundTripMs: Array(200).fill(40),
      httpMs: Array(200).fill(25),
    });
    expect(result.pass).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.summary.failureRate).toBe(0);
  });

  it('fails when the failure rate exceeds 1%', () => {
    const result = evaluateResults({
      attempted: 100,
      failed: 2,
      connectMs: Array(98).fill(100),
      roundTripMs: Array(100).fill(40),
    });
    expect(result.pass).toBe(false);
    expect(result.failures.some((f: string) => f.includes('failure rate'))).toBe(true);
  });

  it('fails when connect p95 exceeds 2000ms', () => {
    // 10% of samples are slow, so the nearest-rank p95 lands on a slow one.
    const connectMs = [...Array(90).fill(100), ...Array(10).fill(5000)];
    const result = evaluateResults({ attempted: 100, failed: 0, connectMs, roundTripMs: [40] });
    expect(result.pass).toBe(false);
    expect(result.failures.some((f: string) => f.includes('connect p95'))).toBe(true);
  });

  it('fails when round-trip p95 exceeds 500ms', () => {
    const roundTripMs = [...Array(90).fill(40), ...Array(10).fill(900)];
    const result = evaluateResults({ attempted: 100, failed: 0, connectMs: [100], roundTripMs });
    expect(result.pass).toBe(false);
    expect(result.failures.some((f: string) => f.includes('round-trip p95'))).toBe(true);
  });

  it('fails when HTTP p95 exceeds 500ms', () => {
    const httpMs = [...Array(90).fill(25), ...Array(10).fill(1200)];
    const result = evaluateResults({
      attempted: 100,
      failed: 0,
      connectMs: [100],
      roundTripMs: [40],
      httpMs,
    });
    expect(result.pass).toBe(false);
    expect(result.failures.some((f: string) => f.includes('HTTP p95'))).toBe(true);
  });

  it('fails a run that made no attempts at all', () => {
    const result = evaluateResults({ attempted: 0, failed: 0, connectMs: [], roundTripMs: [] });
    expect(result.pass).toBe(false);
    expect(result.failures).toEqual(['no attempts were made']);
  });

  it('a single failure in a 50-connection run is over the 1% budget', () => {
    // 1/50 = 2% > 1%: the gate is strict at small scale by design.
    const result = evaluateResults({ attempted: 50, failed: 1, connectMs: [100], roundTripMs: [40] });
    expect(result.pass).toBe(false);
  });
});
