/**
 * Load-test configuration and pass/fail evaluation (item 26).
 * Pure functions — the Vitest suite imports evaluateResults; the CLI
 * scripts (ws-load.mjs, http-load.mjs) import the defaults.
 *
 * Thresholds are deliberately modest for a single Hermes host: the point
 * is a repeatable gate for staging, not a marketing number.
 */
export const LOAD_DEFAULTS = {
  connections: 50,
  durationSeconds: 30,
  messagesPerConnection: 5,
  /** p95 of WebSocket connect latency must stay under this. */
  maxConnectP95Ms: 2000,
  /** p95 of a relayed message round-trip must stay under this. */
  maxRoundTripP95Ms: 500,
  /** Fraction of connections/messages allowed to fail. */
  maxFailureRate: 0.01,
  /** p95 of /api/health latency must stay under this. */
  maxHttpP95Ms: 500,
};

export function percentile(sortedAsc, p) {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.ceil((p / 100) * sortedAsc.length) - 1);
  return sortedAsc[Math.max(0, idx)];
}

export function summarizeLatencies(valuesMs) {
  if (valuesMs.length === 0) return { count: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  const sorted = [...valuesMs].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1],
  };
}

/**
 * Evaluate a completed load run against the thresholds.
 * `stats`: { attempted, failed, connectMs: number[], roundTripMs: number[], httpMs?: number[] }
 * Returns { pass, failures: string[], summary }.
 */
export function evaluateResults(stats, thresholds = LOAD_DEFAULTS) {
  const failures = [];
  const attempted = stats.attempted ?? 0;
  const failed = stats.failed ?? 0;
  if (attempted === 0) {
    return { pass: false, failures: ['no attempts were made'], summary: null };
  }
  const failureRate = failed / attempted;
  if (failureRate > thresholds.maxFailureRate) {
    failures.push(
      `failure rate ${(failureRate * 100).toFixed(2)}% exceeds ${(thresholds.maxFailureRate * 100).toFixed(2)}% (${failed}/${attempted} failed)`,
    );
  }
  const connect = summarizeLatencies(stats.connectMs ?? []);
  if (connect.count > 0 && connect.p95 > thresholds.maxConnectP95Ms) {
    failures.push(`connect p95 ${connect.p95}ms exceeds ${thresholds.maxConnectP95Ms}ms`);
  }
  const roundTrip = summarizeLatencies(stats.roundTripMs ?? []);
  if (roundTrip.count > 0 && roundTrip.p95 > thresholds.maxRoundTripP95Ms) {
    failures.push(`round-trip p95 ${roundTrip.p95}ms exceeds ${thresholds.maxRoundTripP95Ms}ms`);
  }
  if (stats.httpMs) {
    const http = summarizeLatencies(stats.httpMs);
    if (http.count > 0 && http.p95 > thresholds.maxHttpP95Ms) {
      failures.push(`HTTP p95 ${http.p95}ms exceeds ${thresholds.maxHttpP95Ms}ms`);
    }
  }
  return {
    pass: failures.length === 0,
    failures,
    summary: {
      attempted,
      failed,
      failureRate,
      connect,
      roundTrip,
      ...(stats.httpMs ? { http: summarizeLatencies(stats.httpMs) } : {}),
    },
  };
}
