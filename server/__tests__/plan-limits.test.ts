// @vitest-environment node
// Item 21: server-side plan-limit enforcement tests.
import { describe, expect, it } from 'vitest';
import {
  maxDestinationsForPlan,
  maxConcurrentSessionsForPlan,
  splitDestinationsByPlan,
  getPlanLimits,
  checkLimit,
  checkSavedScenes,
  checkRemoteCameras,
  checkTeamSeats,
  checkCloudHours,
  checkStorageGB,
  checkFeature,
  planLimitError,
  requireLimit,
  requireFeature,
} from '../services/planLimits.js';

describe('maxDestinationsForPlan (catalog-driven)', () => {
  it('returns the spec counts for the new tiers', () => {
    expect(maxDestinationsForPlan('free')).toBe(1);
    expect(maxDestinationsForPlan('creator')).toBe(3);
    expect(maxDestinationsForPlan('professional')).toBe(5);
    expect(maxDestinationsForPlan('broadcast')).toBe(8);
  });

  it('preserves grandfathered legacy counts exactly', () => {
    expect(maxDestinationsForPlan('pro')).toBe(3);
    expect(maxDestinationsForPlan('expert')).toBe(5);
    expect(maxDestinationsForPlan('enterprise')).toBe(8);
    expect(maxDestinationsForPlan('business')).toBe(10);
  });

  it('falls back to Free for unknown plans', () => {
    expect(maxDestinationsForPlan('nope')).toBe(1);
    expect(maxDestinationsForPlan(undefined)).toBe(1);
  });
});

describe('splitDestinationsByPlan', () => {
  it('splits allowed / rejected with an upgrade reason', () => {
    const { allowed, rejected, max } = splitDestinationsByPlan(
      ['a', 'b', 'c'],
      'free',
    );
    expect(max).toBe(1);
    expect(allowed).toEqual(['a']);
    expect(rejected).toHaveLength(2);
    expect(rejected[0].reason).toMatch(/Your plan allows 1 simultaneous destination/);
  });
});

describe('maxConcurrentSessionsForPlan', () => {
  it('allows 2 sessions only for legacy Business, 1 otherwise', () => {
    expect(maxConcurrentSessionsForPlan('business')).toBe(2);
    expect(maxConcurrentSessionsForPlan('broadcast')).toBe(1);
    expect(maxConcurrentSessionsForPlan('free')).toBe(1);
  });

  it('honours the RELAY_MAX_SESSIONS_PER_USER override', () => {
    expect(maxConcurrentSessionsForPlan('free', { RELAY_MAX_SESSIONS_PER_USER: '3' })).toBe(3);
  });
});

describe('gated-feature checks', () => {
  it('saved scenes: Free allows 3, paid tiers unlimited', () => {
    expect(checkSavedScenes('free', 2).allowed).toBe(true);
    expect(checkSavedScenes('free', 3).allowed).toBe(false);
    expect(checkSavedScenes('free', 3).upgradePlan).toBe('creator');
    expect(checkSavedScenes('creator', 1000).allowed).toBe(true);
  });

  it('remote cameras: Creator has none, Professional 2, Broadcast 4', () => {
    expect(checkRemoteCameras('creator', 0).allowed).toBe(false);
    expect(checkRemoteCameras('creator', 0).upgradePlan).toBe('professional');
    expect(checkRemoteCameras('professional', 1).allowed).toBe(true);
    expect(checkRemoteCameras('professional', 2).allowed).toBe(false);
    expect(checkRemoteCameras('broadcast', 4).allowed).toBe(false);
  });

  it('team seats: only Broadcast (and legacy Business) seat a team', () => {
    expect(checkTeamSeats('professional', 1).allowed).toBe(false);
    expect(checkTeamSeats('broadcast', 4).allowed).toBe(true);
    expect(checkTeamSeats('broadcast', 5).allowed).toBe(false);
  });

  it('cloud hours: finite on every tier, none on Free/Creator', () => {
    expect(checkCloudHours('free', 0).allowed).toBe(false);
    expect(checkCloudHours('creator', 0).allowed).toBe(false);
    expect(checkCloudHours('professional', 7).allowed).toBe(true);
    expect(checkCloudHours('professional', 8).allowed).toBe(false);
    expect(checkCloudHours('broadcast', 19).allowed).toBe(true);
    expect(getPlanLimits('broadcast').cloudHours).toBe(20);
  });

  it('storage: Free 1 GB, Creator 25 GB, Professional 100 GB, Broadcast 250 GB', () => {
    expect(checkStorageGB('free', 1).allowed).toBe(false);
    expect(checkStorageGB('creator', 24).allowed).toBe(true);
    expect(checkStorageGB('professional', 100).allowed).toBe(false);
    expect(checkStorageGB('broadcast', 249).allowed).toBe(true);
  });

  it('feature flags follow the catalog', () => {
    expect(checkFeature('free', 'rundowns').allowed).toBe(false);
    expect(checkFeature('professional', 'rundowns').allowed).toBe(true);
    expect(checkFeature('creator', 'cloudBroadcast').allowed).toBe(false);
    expect(checkFeature('broadcast', 'cloudBroadcast').allowed).toBe(true);
  });
});

describe('planLimitError / require helpers', () => {
  it('builds a machine-readable 402 upgrade-required error', () => {
    const error = planLimitError('free', 'destinations', 1);
    expect(error.code).toBe('UPGRADE_REQUIRED');
    expect(error.status).toBe(402);
    expect(error.feature).toBe('destinations');
    expect(error.plan).toBe('free');
    expect(error.upgradePlan).toBe('creator');
    expect(error.message).toMatch(/Upgrade to Creator/);
  });

  it('requireLimit throws when exhausted and returns the check when allowed', () => {
    expect(() => requireLimit('free', 'destinations', 1)).toThrowError(/Upgrade to Creator/);
    expect(requireLimit('free', 'destinations', 0).allowed).toBe(true);
  });

  it('requireFeature throws for a flag the plan lacks', () => {
    expect(() => requireFeature('free', 'rundowns')).toThrowError(/not included on the Free plan/);
    expect(requireFeature('professional', 'rundowns').allowed).toBe(true);
  });

  it('generic checkLimit matches the catalog for legacy plans', () => {
    expect(checkLimit('business', 'destinations', 9).allowed).toBe(true);
    expect(checkLimit('business', 'destinations', 10).allowed).toBe(false);
  });
});
