// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  maxDestinationsForPlan,
  maxConcurrentSessionsForPlan,
  splitDestinationsByPlan,
} from '../services/planLimits.js';
import { createRateLimiter } from '../services/rateLimiter.js';
import { createAuditLog, redactForAudit } from '../services/auditLog.js';

describe('planLimits (server-side enforcement)', () => {
  it('mirrors the client pricing table', () => {
    expect(maxDestinationsForPlan('free')).toBe(1);
    expect(maxDestinationsForPlan('creator')).toBe(3);
    expect(maxDestinationsForPlan('professional')).toBe(5);
    expect(maxDestinationsForPlan('broadcast')).toBe(8);
    expect(maxDestinationsForPlan('pro')).toBe(3);
    expect(maxDestinationsForPlan('expert')).toBe(5);
    expect(maxDestinationsForPlan('enterprise')).toBe(8);
    expect(maxDestinationsForPlan('business')).toBe(10);
  });

  it('falls back to the free tier for unknown plans', () => {
    expect(maxDestinationsForPlan('starter')).toBe(1);
    expect(maxDestinationsForPlan(undefined)).toBe(1);
    expect(maxDestinationsForPlan('')).toBe(1);
  });

  it('splits a destination list at the plan cap, preserving order', () => {
    const dests = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    const { allowed, rejected, max } = splitDestinationsByPlan(dests, 'pro');
    expect(max).toBe(3);
    expect(allowed.map((d) => d.id)).toEqual(['a', 'b', 'c']);
    expect(rejected.map((r) => r.dest.id)).toEqual(['d']);
    expect(rejected[0].reason).toMatch(/plan allows 3/);
  });

  it('allows one concurrent session per user (two for business)', () => {
    expect(maxConcurrentSessionsForPlan('free', {})).toBe(1);
    expect(maxConcurrentSessionsForPlan('pro', {})).toBe(1);
    expect(maxConcurrentSessionsForPlan('business', {})).toBe(2);
    expect(maxConcurrentSessionsForPlan('free', { RELAY_MAX_SESSIONS_PER_USER: '3' })).toBe(3);
  });
});

describe('rateLimiter', () => {
  it('allows up to max attempts per window, then blocks', () => {
    let now = 1000;
    const limiter = createRateLimiter({ windowMs: 60_000, max: 3, now: () => now });
    expect(limiter.hit('1.2.3.4').allowed).toBe(true);
    expect(limiter.hit('1.2.3.4').allowed).toBe(true);
    expect(limiter.hit('1.2.3.4').allowed).toBe(true);
    const blocked = limiter.hit('1.2.3.4');
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.resetInMs).toBeGreaterThan(0);
    // A different key is unaffected.
    expect(limiter.hit('5.6.7.8').allowed).toBe(true);
  });

  it('resets when the window expires', () => {
    let now = 1000;
    const limiter = createRateLimiter({ windowMs: 1000, max: 1, now: () => now });
    expect(limiter.hit('k').allowed).toBe(true);
    expect(limiter.hit('k').allowed).toBe(false);
    now += 1001;
    expect(limiter.hit('k').allowed).toBe(true);
  });

  it('check() inspects without consuming', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1 });
    expect(limiter.check('k').allowed).toBe(true);
    expect(limiter.check('k').allowed).toBe(true);
    limiter.hit('k');
    expect(limiter.check('k').allowed).toBe(false);
  });
});

describe('auditLog', () => {
  it('redacts credential-shaped fields before writing', () => {
    expect(
      redactForAudit({
        uid: 'user-1',
        streamKey: 'live-secret',
        nested: { accessToken: 'tok', ok: 1 },
        token: 'abc',
      }),
    ).toEqual({
      uid: 'user-1',
      streamKey: '[redacted]',
      nested: { accessToken: '[redacted]', ok: 1 },
      token: '[redacted]',
    });
  });

  it('appends JSONL entries and keeps an in-memory ring', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatscream-audit-'));
    const filePath = path.join(dir, 'audit.log');
    const log = createAuditLog({ filePath, now: () => '2026-12-04T00:00:00.000Z' });
    log.audit('relay.session_created', { uid: 'user-1', sessionId: 'relay_x' });
    log.audit('relay.auth_failed', { ip: '1.2.3.4', streamKey: 'must-not-appear' });
    const lines = fs.readFileSync(filePath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({ ts: '2026-12-04T00:00:00.000Z', event: 'relay.session_created', uid: 'user-1', sessionId: 'relay_x' });
    expect(lines[1].streamKey).toBe('[redacted]');
    expect(log.entries()).toHaveLength(2);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
