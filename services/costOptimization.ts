/**
 * Cost optimization, client side (ChatScream Assembly Bible Phase 4,
 * item 16).
 *
 * The relay is authoritative for metering (server/services/relayUsage.js
 * measures real bytes and seconds; the account API folds them into the
 * per-customer ledger). This module is the pre-flight counterpart: it
 * tells the director, BEFORE going live, how many encodes their
 * destination list needs, what the session will cost at the current
 * quality profile, and whether that fits the budget they set.
 *
 * The grouping rules here deliberately mirror
 * server/services/sharedEncode.js (same codec/container key, same
 * platform defaults, group bitrate = lowest cap in the group). If the
 * two ever disagree, the server wins — this copy only drives display.
 * The unit rates mirror server/services/relayUsage.js
 * DEFAULT_COST_RATES, so the pre-flight estimate and the metered
 * record agree; the relay's /health endpoint reports the live rates
 * and the client should prefer those when it has them.
 */
import { QUALITY_PROFILES } from './streamQuality';
import type { QualityProfileId } from './streamQuality';
import type { Destination } from '../types';

/** Per-destination format override, as sent to the relay. */
export interface DestinationFormat {
  videoCodec?: string;
  audioCodec?: string;
  container?: string;
  /** Maximum video bitrate this ingest accepts, kbps. */
  maxVideoBitrateKbps?: number;
}

export interface CostRates {
  egressPerGbUsd: number;
  encodePerMinuteUsd: number;
  standbyPerMinuteUsd: number;
  storagePerGbMonthUsd: number;
}

/** Same defaults as the relay meter (server/services/relayUsage.js). */
export const DEFAULT_COST_RATES: CostRates = {
  egressPerGbUsd: 0.09,
  encodePerMinuteUsd: 0.003,
  standbyPerMinuteUsd: 0.0015,
  storagePerGbMonthUsd: 0.023,
};

const GB_BYTES = 1024 * 1024 * 1024;

const PLATFORM_FORMATS: Record<string, Required<DestinationFormat>> = {
  youtube: { videoCodec: 'h264', audioCodec: 'aac', container: 'flv', maxVideoBitrateKbps: 51000 },
  twitch: { videoCodec: 'h264', audioCodec: 'aac', container: 'flv', maxVideoBitrateKbps: 8000 },
  facebook: { videoCodec: 'h264', audioCodec: 'aac', container: 'flv', maxVideoBitrateKbps: 8000 },
  tiktok: { videoCodec: 'h264', audioCodec: 'aac', container: 'flv', maxVideoBitrateKbps: 8000 },
  custom: { videoCodec: 'h264', audioCodec: 'aac', container: 'flv', maxVideoBitrateKbps: 20000 },
};

function platformKey(destination: Destination): string {
  const name = `${destination.platform || ''} ${destination.name || ''}`.toLowerCase();
  if (name.includes('youtube') || name.includes('youtu')) return 'youtube';
  if (name.includes('twitch')) return 'twitch';
  if (name.includes('facebook')) return 'facebook';
  if (name.includes('tiktok')) return 'tiktok';
  return 'custom';
}

export function formatForDestination(destination: Destination): Required<DestinationFormat> {
  const base = PLATFORM_FORMATS[platformKey(destination)];
  const override = (destination as Destination & { format?: DestinationFormat }).format || {};
  return {
    videoCodec: override.videoCodec?.trim().toLowerCase() || base.videoCodec,
    audioCodec: override.audioCodec?.trim().toLowerCase() || base.audioCodec,
    container: override.container?.trim().toLowerCase() || base.container,
    maxVideoBitrateKbps:
      override.maxVideoBitrateKbps && override.maxVideoBitrateKbps > 0
        ? Math.floor(override.maxVideoBitrateKbps)
        : base.maxVideoBitrateKbps,
  };
}

export function formatKeyForDestination(destination: Destination): string {
  const format = formatForDestination(destination);
  return `${format.videoCodec}/${format.audioCodec}/${format.container}`;
}

export interface EncodeGroup {
  key: string;
  videoCodec: string;
  audioCodec: string;
  container: string;
  /** Bitrate the group encodes at: the lowest cap in the group. */
  videoBitrateKbps: number;
  destinations: Destination[];
}

/**
 * Group enabled destinations into shared-encode groups. One group =
 * one encode process on the relay. Destinations whose format differs
 * get their own group (and their own encode).
 */
export function groupDestinationsForSharedEncode(destinations: Destination[]): EncodeGroup[] {
  const groups = new Map<string, EncodeGroup>();
  for (const destination of destinations || []) {
    if (!destination) continue;
    const key = formatKeyForDestination(destination);
    let group = groups.get(key);
    if (!group) {
      const format = formatForDestination(destination);
      group = {
        key,
        videoCodec: format.videoCodec,
        audioCodec: format.audioCodec,
        container: format.container,
        videoBitrateKbps: format.maxVideoBitrateKbps,
        destinations: [],
      };
      groups.set(key, group);
    }
    group.destinations.push(destination);
    group.videoBitrateKbps = Math.min(
      group.videoBitrateKbps,
      formatForDestination(destination).maxVideoBitrateKbps,
    );
  }
  return [...groups.values()];
}

/** How many encode processes the relay needs for this destination list. */
export function encodeProcessCount(destinations: Destination[]): number {
  return groupDestinationsForSharedEncode(destinations).length;
}

export interface SessionCostInput {
  /** Encoder bitrate, bps — usually the current quality profile's. */
  videoBitrateBps: number;
  /** Planned (or elapsed) session length, seconds. */
  durationSeconds: number;
  /** Enabled destinations. */
  destinations: Destination[];
  /** Whether the relay shares encodes across compatible destinations. */
  sharedEncode?: boolean;
  /** Bytes of cloud recording expected (0 when recording is off). */
  recordingBytes?: number;
}

export interface SessionCostEstimate {
  estimated: true;
  currency: 'USD';
  /** Encode processes the relay will run. */
  encodeCount: number;
  /** Total RTMP egress, GB (every destination carries the full stream). */
  egressGb: number;
  lineItems: {
    egressUsd: number;
    encodeUsd: number;
    storageUsd: number;
  };
  totalUsd: number;
  /** What the same session would cost with one encode per destination. */
  unsharedTotalUsd: number;
  /** USD saved by sharing encodes (0 when nothing is shared). */
  sharedSavingsUsd: number;
}

/**
 * Estimate what a session costs at a bitrate for a duration. Egress
 * is per destination (every RTMP output carries the full stream, so
 * sharing encodes never reduces egress); encode cost is per encode
 * process, so sharing encodes is where the saving is. All numbers
 * are estimates from the configured rates, labelled as such.
 */
export function estimateSessionCost(
  input: SessionCostInput,
  rates: CostRates = DEFAULT_COST_RATES,
): SessionCostEstimate {
  const destinations = (input.destinations || []).filter((d) => d?.isEnabled !== false);
  const destinationCount = destinations.length;
  const encodeCount = input.sharedEncode === false
    ? destinationCount
    : encodeProcessCount(destinations);
  const durationMinutes = Math.max(0, input.durationSeconds) / 60;
  const egressGb = (Math.max(0, input.videoBitrateBps) / 8) * Math.max(0, input.durationSeconds) * destinationCount / GB_BYTES;
  const storageGb = Math.max(0, input.recordingBytes || 0) / GB_BYTES;
  const round = (value: number) => Math.round(value * 1000000) / 1000000;
  const egressUsd = round(egressGb * rates.egressPerGbUsd);
  const encodeUsd = round(encodeCount * durationMinutes * rates.encodePerMinuteUsd);
  const storageUsd = round(storageGb * rates.storagePerGbMonthUsd);
  const totalUsd = round(egressUsd + encodeUsd + storageUsd);
  const unsharedEncodeUsd = round(destinationCount * durationMinutes * rates.encodePerMinuteUsd);
  const unsharedTotalUsd = round(egressUsd + unsharedEncodeUsd + storageUsd);
  return {
    estimated: true,
    currency: 'USD',
    encodeCount,
    egressGb: round(egressGb),
    lineItems: { egressUsd, encodeUsd, storageUsd },
    totalUsd,
    unsharedTotalUsd,
    sharedSavingsUsd: round(Math.max(0, unsharedTotalUsd - totalUsd)),
  };
}

/** Convenience: estimate at a quality profile's bitrate. */
export function estimateSessionCostForProfile(
  profileId: QualityProfileId,
  durationSeconds: number,
  destinations: Destination[],
  rates: CostRates = DEFAULT_COST_RATES,
): SessionCostEstimate {
  return estimateSessionCost({
    videoBitrateBps: QUALITY_PROFILES[profileId].videoBitrateBps,
    durationSeconds,
    destinations,
  }, rates);
}

export type BudgetVerdict = 'ok' | 'warn' | 'block';

export interface BudgetEvaluation {
  verdict: BudgetVerdict;
  estimatedCostUsd: number;
  budgetUsd: number;
  /** Fraction of the budget the estimate consumes (Infinity when the budget is 0). */
  fractionOfBudget: number;
  message: string;
}

/**
 * Compare a cost estimate against a per-session budget the director
 * set. Warn at 80% of budget, block above it. A budget of 0 or less
 * means "no budget set" and always passes.
 */
export function evaluateCostBudget(estimatedCostUsd: number, budgetUsd: number): BudgetEvaluation {
  const budget = Math.max(0, Number(budgetUsd) || 0);
  const estimate = Math.max(0, Number(estimatedCostUsd) || 0);
  if (budget <= 0) {
    return {
      verdict: 'ok',
      estimatedCostUsd: estimate,
      budgetUsd: 0,
      fractionOfBudget: 0,
      message: 'No session budget set.',
    };
  }
  const fraction = estimate / budget;
  if (fraction > 1) {
    return {
      verdict: 'block',
      estimatedCostUsd: estimate,
      budgetUsd: budget,
      fractionOfBudget: fraction,
      message: `Estimated $${estimate.toFixed(2)} exceeds the $${budget.toFixed(2)} session budget.`,
    };
  }
  if (fraction >= 0.8) {
    return {
      verdict: 'warn',
      estimatedCostUsd: estimate,
      budgetUsd: budget,
      fractionOfBudget: fraction,
      message: `Estimated $${estimate.toFixed(2)} is ${(fraction * 100).toFixed(0)}% of the $${budget.toFixed(2)} session budget.`,
    };
  }
  return {
    verdict: 'ok',
    estimatedCostUsd: estimate,
    budgetUsd: budget,
    fractionOfBudget: fraction,
    message: `Estimated $${estimate.toFixed(2)} is within the $${budget.toFixed(2)} session budget.`,
  };
}
