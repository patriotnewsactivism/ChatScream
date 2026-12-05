import { describe, expect, it } from 'vitest';
import {
  groupDestinationsForSharedEncode,
  encodeProcessCount,
  estimateSessionCost,
  estimateSessionCostForProfile,
  evaluateCostBudget,
  DEFAULT_COST_RATES,
} from '../costOptimization';
import { Platform } from '../../types';
import type { Destination } from '../../types';

const dest = (overrides: Partial<Destination> = {}): Destination => ({
  id: 'd1',
  platform: Platform.YOUTUBE,
  name: 'YouTube',
  streamKey: 'key-1',
  serverUrl: 'rtmp://a.rtmp.youtube.com/live2',
  authType: 'manual',
  isEnabled: true,
  status: 'offline',
  ...overrides,
});

describe('groupDestinationsForSharedEncode', () => {
  it('groups YouTube, Twitch and Facebook into one encode', () => {
    const groups = groupDestinationsForSharedEncode([
      dest({ id: 'yt', platform: Platform.YOUTUBE, name: 'YouTube' }),
      dest({ id: 'tw', platform: Platform.TWITCH, name: 'Twitch', serverUrl: 'rtmp://live.twitch.tv/app' }),
      dest({ id: 'fb', platform: Platform.FACEBOOK, name: 'Facebook', serverUrl: 'rtmp://live-api-s.facebook.com/rtmp' }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].destinations.map((d) => d.id)).toEqual(['yt', 'tw', 'fb']);
    expect(groups[0].videoBitrateKbps).toBe(8000);
    expect(encodeProcessCount([
      dest({ id: 'yt' }),
      dest({ id: 'tw', platform: Platform.TWITCH }),
      dest({ id: 'fb', platform: Platform.FACEBOOK }),
    ])).toBe(1);
  });

  it('splits a destination with a different codec into its own group', () => {
    const groups = groupDestinationsForSharedEncode([
      dest({ id: 'yt' }),
      dest({ id: 'av1', format: { videoCodec: 'av1' } }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.key).sort()).toEqual(['av1/aac/flv', 'h264/aac/flv']);
  });

  it('encodes a group at the lowest bitrate cap in the group', () => {
    const groups = groupDestinationsForSharedEncode([
      dest({ id: 'yt' }),
      dest({ id: 'slow', platform: Platform.CUSTOM_RTMP, format: { maxVideoBitrateKbps: 800 } }),
    ]);
    // Custom RTMP is a different platform default (20 000 cap) but the
    // same codec/container, so it shares the group — at the 800 cap.
    expect(groups).toHaveLength(1);
    expect(groups[0].videoBitrateKbps).toBe(800);
  });

  it('returns no groups for an empty list', () => {
    expect(groupDestinationsForSharedEncode([])).toEqual([]);
    expect(encodeProcessCount([])).toBe(0);
  });
});

describe('estimateSessionCost', () => {
  const threeDests = [
    dest({ id: 'yt' }),
    dest({ id: 'tw', platform: Platform.TWITCH }),
    dest({ id: 'fb', platform: Platform.FACEBOOK }),
  ];

  it('charges egress per destination but encode once when shared', () => {
    // 2.5 Mbps for 1 hour, 3 destinations.
    const estimate = estimateSessionCost({
      videoBitrateBps: 2_500_000,
      durationSeconds: 3600,
      destinations: threeDests,
    });
    expect(estimate.encodeCount).toBe(1);
    // Egress: 2.5 Mbps * 3600 s * 3 dests / 8 bits = 3,375,000,000 B
    // = 3.143 GiB (GiB, matching the storage quota code).
    expect(estimate.egressGb).toBeCloseTo(3375000000 / 1024 ** 3, 3);
    expect(estimate.lineItems.egressUsd).toBeCloseTo((3375000000 / 1024 ** 3) * 0.09, 4);
    expect(estimate.lineItems.encodeUsd).toBeCloseTo(60 * 0.003, 4);
    expect(estimate.unsharedTotalUsd).toBeGreaterThan(estimate.totalUsd);
    expect(estimate.sharedSavingsUsd).toBeCloseTo(2 * 60 * 0.003, 4);
    expect(estimate.estimated).toBe(true);
  });

  it('charges one encode per destination when sharing is off', () => {
    const estimate = estimateSessionCost({
      videoBitrateBps: 2_500_000,
      durationSeconds: 3600,
      destinations: threeDests,
      sharedEncode: false,
    });
    expect(estimate.encodeCount).toBe(3);
    expect(estimate.sharedSavingsUsd).toBe(0);
  });

  it('prices zero usage at zero', () => {
    const estimate = estimateSessionCost({
      videoBitrateBps: 2_500_000,
      durationSeconds: 0,
      destinations: threeDests,
    });
    expect(estimate.totalUsd).toBe(0);
    expect(estimate.egressGb).toBe(0);
  });

  it('estimates at a quality profile bitrate', () => {
    const estimate = estimateSessionCostForProfile('mobile', 3600, threeDests);
    expect(estimate.encodeCount).toBe(1);
    expect(estimate.totalUsd).toBeGreaterThan(0);
    const high = estimateSessionCostForProfile('high', 3600, threeDests);
    expect(high.totalUsd).toBeGreaterThan(estimate.totalUsd);
  });

  it('uses caller-supplied rates', () => {
    const estimate = estimateSessionCost(
      { videoBitrateBps: 2_500_000, durationSeconds: 3600, destinations: threeDests },
      { ...DEFAULT_COST_RATES, egressPerGbUsd: 0 },
    );
    expect(estimate.lineItems.egressUsd).toBe(0);
  });
});

describe('evaluateCostBudget', () => {
  it('passes when no budget is set', () => {
    expect(evaluateCostBudget(100, 0).verdict).toBe('ok');
  });

  it('is ok well under budget, warns at 80%, blocks above it', () => {
    expect(evaluateCostBudget(0.5, 1).verdict).toBe('ok');
    expect(evaluateCostBudget(0.85, 1).verdict).toBe('warn');
    expect(evaluateCostBudget(1.5, 1).verdict).toBe('block');
    expect(evaluateCostBudget(1.5, 1).fractionOfBudget).toBeCloseTo(1.5, 5);
  });
});
