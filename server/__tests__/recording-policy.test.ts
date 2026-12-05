// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  QUOTA_GB_BY_PLAN,
  RETENTION_DAYS_BY_PLAN,
  quotaBytesForPlan,
  retentionDaysForPlan,
  recordingExpiresAt,
  isRecordingExpired,
  pruneExpiredRecordings,
  storageSummary,
} from '../services/recordingPolicy.js';

describe('recordingPolicy', () => {
  it('exposes the documented default quotas', () => {
    expect(QUOTA_GB_BY_PLAN).toMatchObject({ free: 1, pro: 25, expert: 100, enterprise: 250, business: 500 });
    expect(quotaBytesForPlan('pro')).toBe(25 * 1024 * 1024 * 1024);
    expect(quotaBytesForPlan('free')).toBe(1 * 1024 * 1024 * 1024);
  });

  it('gives unknown plans no quota', () => {
    expect(quotaBytesForPlan('starter')).toBe(0);
    expect(quotaBytesForPlan(undefined)).toBe(1 * 1024 * 1024 * 1024);
  });

  it('exposes retention days per plan', () => {
    expect(RETENTION_DAYS_BY_PLAN).toMatchObject({ free: 30, pro: 90, expert: 180, enterprise: 365, business: 365 });
    expect(retentionDaysForPlan('pro')).toBe(90);
    expect(retentionDaysForPlan('starter')).toBe(30);
  });

  it('computes expiry from creation time and plan', () => {
    expect(recordingExpiresAt('2026-01-01T00:00:00.000Z', 'free')).toBe('2026-01-31T00:00:00.000Z');
    expect(recordingExpiresAt('2026-01-01T00:00:00.000Z', 'pro')).toBe('2026-04-01T00:00:00.000Z');
    expect(recordingExpiresAt('not-a-date', 'free')).toBeNull();
  });

  it('flags expired recordings', () => {
    const now = new Date('2026-02-15T00:00:00.000Z');
    expect(isRecordingExpired({ createdAt: '2026-01-01T00:00:00.000Z' }, 'free', now)).toBe(true);
    expect(isRecordingExpired({ createdAt: '2026-02-01T00:00:00.000Z' }, 'free', now)).toBe(false);
    expect(isRecordingExpired({ createdAt: '2026-01-01T00:00:00.000Z' }, 'pro', now)).toBe(false);
  });

  it('prunes only expired recordings, keeping the rest in order', () => {
    const now = new Date('2026-02-15T00:00:00.000Z');
    const recordings = [
      { id: 'old', createdAt: '2026-01-01T00:00:00.000Z', sizeBytes: 10 },
      { id: 'new', createdAt: '2026-02-10T00:00:00.000Z', sizeBytes: 20 },
      { id: 'dateless', sizeBytes: 5 },
    ];
    const { kept, removed } = pruneExpiredRecordings(recordings, 'free', now);
    expect(kept.map((r) => r.id)).toEqual(['new', 'dateless']);
    expect(removed.map((r) => r.id)).toEqual(['old']);
  });

  it('summarizes quota usage', () => {
    const summary = storageSummary(
      [{ sizeBytes: 100 }, { sizeBytes: 200 }, { sizeBytes: 'bad' }],
      'pro',
    );
    expect(summary.usedBytes).toBe(300);
    expect(summary.quotaBytes).toBe(25 * 1024 * 1024 * 1024);
    expect(summary.remainingBytes).toBe(summary.quotaBytes - 300);
    expect(summary.cloudRecordingAllowed).toBe(true);
    expect(summary.retentionDays).toBe(90);
  });

  it('reports cloud recording disallowed when the quota is exhausted', () => {
    const summary = storageSummary([{ sizeBytes: 2 * 1024 * 1024 * 1024 }], 'free');
    expect(summary.cloudRecordingAllowed).toBe(false);
    expect(summary.remainingBytes).toBe(0);
  });
});
