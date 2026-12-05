/**
 * rateLimiter — small in-memory fixed-window rate limiter for the relay
 * and other plain-Node servers (Assembly Bible Phase 5, item 18).
 *
 * Used where express-rate-limit is not available (the relay is a bare
 * http server): connection attempts, broadcast-session creation, and
 * auth failures, keyed by IP and/or user id. Single-process only — a
 * multi-instance deploy needs a shared store (Redis) to enforce limits
 * globally; per-instance limiting still bounds what one process will
 * accept, which is the DoS control that matters here.
 *
 * Pure logic, injectable clock, unit-testable.
 */

export const createRateLimiter = ({
  windowMs = 60_000,
  max = 10,
  now = () => Date.now(),
} = {}) => {
  const buckets = new Map();

  const prune = (nowMs) => {
    for (const [key, entry] of buckets) {
      if (nowMs - entry.start >= windowMs) buckets.delete(key);
    }
  };

  /**
   * Record one attempt for `key`. Returns `{ allowed, remaining,
   * resetInMs }`. `allowed` is false once more than `max` attempts land
   * inside the window.
   */
  const hit = (key, limit = max) => {
    const nowMs = now();
    const entry = buckets.get(key);
    if (!entry || nowMs - entry.start >= windowMs) {
      buckets.set(key, { start: nowMs, count: 1 });
      return { allowed: true, remaining: Math.max(0, limit - 1), resetInMs: windowMs };
    }
    entry.count += 1;
    if (entry.count > limit) {
      return { allowed: false, remaining: 0, resetInMs: windowMs - (nowMs - entry.start) };
    }
    return { allowed: true, remaining: limit - entry.count, resetInMs: windowMs - (nowMs - entry.start) };
  };

  /** Inspect-only check (does not consume an attempt). */
  const check = (key, limit = max) => {
    const nowMs = now();
    const entry = buckets.get(key);
    if (!entry || nowMs - entry.start >= windowMs) {
      return { allowed: true, remaining: limit, resetInMs: windowMs };
    }
    return {
      allowed: entry.count < limit,
      remaining: Math.max(0, limit - entry.count),
      resetInMs: windowMs - (nowMs - entry.start),
    };
  };

  const reset = (key) => {
    if (key) buckets.delete(key);
    else buckets.clear();
  };

  return { hit, check, reset, prune };
};
