// Item 21: shared plan catalog tests — tiers, prices, limits, checks.
import { describe, expect, it } from 'vitest';
import {
  PLAN_TIERS,
  getPlan,
  getPurchasablePlans,
  getPublicPlans,
  getLegacyPlans,
  getPlanLimits,
  normalizePlanId,
  checkLimit,
  checkFeature,
  quotaSummary,
  resolvePriceId,
  clientPriceId,
  isPlaceholderPriceId,
  nextTierAbove,
  cheapestTierAllowing,
} from '../../shared/planCatalog.js';

describe('plan catalog tiers', () => {
  it('lists Free and four self-serve paid tiers in ascending price order', () => {
    const purchasable = getPurchasablePlans();
    expect(purchasable.map((t) => t.id)).toEqual([
      'free',
      'starter',
      'creator',
      'broadcaster',
      'professional',
    ]);
    expect(purchasable.map((t) => t.price)).toEqual([0, 8, 20, 45, 80]);
    expect(purchasable.map((t) => t.priceCents)).toEqual([0, 800, 2000, 4500, 8000]);
  });

  it('lists Enterprise last, as contact-only, without a self-serve price', () => {
    expect(getPublicPlans().at(-1)).toMatchObject({ id: 'enterprise-studio', contactOnly: true, purchasable: false });
    expect(resolvePriceId('enterprise-studio', { STRIPE_PRICE_ENTERPRISE_STUDIO: 'price_old' })).toBeNull();
    expect(resolvePriceId('professional', { STRIPE_PRICE_PROFESSIONAL: 'price_old' })).toBeNull();
  });

  it('never promises unlimited cloud resources on any tier', () => {
    for (const tier of PLAN_TIERS) {
      expect(tier.limits.cloudHours).toBeGreaterThanOrEqual(0);
      expect(tier.limits.cloudHours).not.toBe(-1);
      expect(tier.limits.storageGB).toBeGreaterThan(0);
      expect(tier.limits.storageGB).not.toBe(-1);
    }
  });

  it('keeps the legacy tiers grandfathered, not purchasable, with exact entitlements', () => {
    const legacy = getLegacyPlans();
    expect(legacy.map((t) => t.id).sort()).toEqual([
      'broadcast',
      'business',
      'enterprise',
      'expert',
      'pro',
    ]);
    expect(legacy.every((t) => t.purchasable === false)).toBe(true);
    expect(getPlanLimits('pro')).toMatchObject({ destinations: 3, cloudHours: 2, storageGB: 25 });
    expect(getPlanLimits('expert')).toMatchObject({ destinations: 5, cloudHours: 8, storageGB: 100 });
    expect(getPlanLimits('enterprise')).toMatchObject({ destinations: 8, cloudHours: 20, storageGB: 250 });
    expect(getPlanLimits('business')).toMatchObject({ destinations: 10, cloudHours: 40, storageGB: 500 });
  });

  it('preserves the existing Creator, Professional, and Broadcast entitlements', () => {
    expect(getPlan('free').limits).toMatchObject({
      destinations: 1,
      savedScenes: 3,
      remoteCameras: 0,
      teamSeats: 1,
      cloudHours: 0,
    });
    expect(getPlan('creator').flags).toMatchObject({
      multistreaming: true,
      customBranding: true,
      advancedAudio: true,
      cloudRecording: false,
      cloudBroadcast: false,
    });
    expect(getPlan('creator').limits.savedScenes).toBe(-1); // unlimited saved scenes
    expect(getPlan('professional').flags).toMatchObject({
      cloudRecording: true,
      rundowns: true,
      advancedGraphics: true,
    });
    expect(getPlan('professional').limits).toMatchObject({
      remoteCameras: 2,
      cloudHours: 8,
    });
    expect(getPlan('broadcast').flags).toMatchObject({
      cloudBroadcast: true,
      scheduledChannels: true,
      advancedAutomation: true,
      teamDirecting: true,
    });
    expect(getPlan('broadcast').limits).toMatchObject({
      remoteCameras: 4,
      teamSeats: 5,
      cloudHours: 20,
    });
  });

  it('falls back to Free for unknown plan ids', () => {
    expect(normalizePlanId('nope')).toBe('free');
    expect(normalizePlanId(undefined)).toBe('free');
    expect(getPlan('nope').id).toBe('free');
  });
});

describe('checkLimit', () => {
  it('allows under the limit and denies at it, naming the upgrade tier', () => {
    expect(checkLimit('free', 'destinations', 0).allowed).toBe(true);
    const denied = checkLimit('free', 'destinations', 1);
    expect(denied.allowed).toBe(false);
    expect(denied.limit).toBe(1);
    expect(denied.upgradePlan).toBe('starter');
    expect(denied.message).toMatch(/Free plan allows 1/);
    expect(denied.message).toMatch(/Upgrade to Starter/);
  });

  it('treats -1 (unlimited saved scenes on paid tiers) as always allowed', () => {
    expect(checkLimit('creator', 'savedScenes', 500).allowed).toBe(true);
    expect(checkLimit('creator', 'savedScenes', 500).unlimited).toBe(true);
    expect(checkLimit('free', 'savedScenes', 3).allowed).toBe(false);
  });

  it('gates remote cameras and team seats with the right upgrade', () => {
    expect(checkLimit('professional', 'remoteCameras', 2).allowed).toBe(false);
    expect(checkLimit('professional', 'remoteCameras', 2).upgradePlan).toBe('enterprise-studio');
    expect(checkLimit('broadcast', 'teamSeats', 5).allowed).toBe(false);
    expect(checkLimit('broadcast', 'teamSeats', 5).upgradePlan).toBeNull();
  });

  it('points free cloud-hours denials at Professional, the cheapest cloud tier', () => {
    const denied = checkLimit('free', 'cloudHours', 0);
    expect(denied.allowed).toBe(false);
    expect(denied.upgradePlan).toBe('professional');
  });
});

describe('checkFeature', () => {
  it('denies flags the plan lacks and names the unlocking tier', () => {
    expect(checkFeature('free', 'customBranding').allowed).toBe(false);
    expect(checkFeature('free', 'customBranding').upgradePlan).toBe('creator');
    expect(checkFeature('creator', 'rundowns').upgradePlan).toBe('professional');
    expect(checkFeature('broadcast', 'scheduledChannels').allowed).toBe(true);
  });
});

describe('quotaSummary', () => {
  it('reports per-feature quotas with percents and remaining', () => {
    const summary = quotaSummary('professional', {
      destinations: 5,
      cloudHours: 6,
      savedScenes: 12,
    });
    expect(summary.plan).toBe('professional');
    expect(summary.quotas.destinations).toMatchObject({
      used: 5,
      limit: 5,
      remaining: 0,
      percentUsed: 100,
      allowed: false,
    });
    expect(summary.quotas.cloudHours).toMatchObject({ used: 6, limit: 8, remaining: 2 });
    expect(summary.quotas.savedScenes).toMatchObject({ unlimited: true, allowed: true });
  });

  it('reports untracked usage as null instead of guessing zero', () => {
    const summary = quotaSummary('free', {});
    expect(summary.quotas.destinations.used).toBeNull();
    expect(summary.quotas.destinations.allowed).toBe(true);
  });
});

describe('price id resolution', () => {
  it('returns null when the price is not configured, placeholder on the client', () => {
    expect(resolvePriceId('professional', {})).toBeNull();
    expect(resolvePriceId('professional', { STRIPE_PRICE_PROFESSIONAL_8000: 'price_live_123' })).toBe(
      'price_live_123',
    );
    const placeholder = clientPriceId('professional', {});
    expect(isPlaceholderPriceId(placeholder)).toBe(true);
    expect(isPlaceholderPriceId('price_live_123')).toBe(false);
  });

  it('finds the next tier and the cheapest tier allowing a feature', () => {
    expect(nextTierAbove('creator')?.id).toBe('broadcaster');
    expect(nextTierAbove('broadcast')?.id).toBe('professional');
    expect(cheapestTierAllowing('cloudHours', 0)?.id).toBe('professional');
    expect(cheapestTierAllowing('destinations', 8)).toBeNull();
  });
});
