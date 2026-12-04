/**
 * Exponential backoff with full jitter for broadcast reconnects and
 * per-destination retries.
 *
 * Pure and deterministic when a `random` source is injected, so the
 * schedule is unit-testable. Attempt 0 is the first retry after a failure.
 *
 * delay(attempt) = min(baseMs * 2^attempt, maxMs) with full jitter applied
 * (a uniform draw in [0, capped] — the client never retries on a fixed
 * grid, so a fleet of reconnecting browsers does not hammer the relay in
 * lockstep).
 */
export interface BackoffOptions {
  /** Delay before the first retry. Default 1000ms. */
  baseMs?: number;
  /** Hard ceiling for any single delay. Default 30000ms. */
  maxMs?: number;
  /** Random source in [0, 1). Defaults to Math.random. Inject a constant
   *  for deterministic tests. */
  random?: () => number;
}

export function computeBackoffDelay(attempt: number, options: BackoffOptions = {}): number {
  const baseMs = options.baseMs ?? 1000;
  const maxMs = options.maxMs ?? 30000;
  const random = options.random ?? Math.random;
  const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  const capped = Math.min(baseMs * 2 ** safeAttempt, maxMs);
  return Math.floor(random() * capped);
}

/** Backoff schedule for broadcast-level reconnects (router socket). */
export const BROADCAST_RECONNECT_BACKOFF: Required<Omit<BackoffOptions, 'random'>> = {
  baseMs: 1000,
  maxMs: 30000,
};

/** Backoff schedule for a single destination retry (relay-side respawn). */
export const DESTINATION_RETRY_BACKOFF: Required<Omit<BackoffOptions, 'random'>> = {
  baseMs: 2000,
  maxMs: 30000,
};
