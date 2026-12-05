/**
 * planLimits — server-side subscription limits (Assembly Bible Phase 5,
 * item 18; extended by item 21).
 *
 * Destination counts and cloud hours were previously enforced only in
 * the browser (services/streamEnforcement.ts, services/stripe.ts). A
 * modified client could ignore those limits entirely and open as many
 * destinations as it liked — the relay spawned FFmpeg for every
 * destination it was handed. This module is the server-side copy of the
 * same numbers, used by the relay at session creation and on every
 * destination update. The client-side copy stays as the UX layer; this
 * one is the enforcement layer. If the two ever disagree, this file
 * wins.
 *
 * The numbers live in exactly one place: shared/planCatalog.js (item 21).
 * Every helper below reads the catalog, so a pricing change in the
 * catalog propagates to the relay, the cloud-hours ledger and the DVR
 * quotas with no second copy to drift. Legacy tiers (pro / expert /
 * enterprise / business) keep their grandfathered entitlements; new
 * tiers are free / creator / professional / broadcast.
 */

import {
  PLAN_TIERS,
  getPlan,
  getPlanLimits as catalogLimits,
  normalizePlanId,
  checkLimit as catalogCheckLimit,
  checkFeature as catalogCheckFeature,
  cheapestTierAllowing,
} from '../../shared/planCatalog.js';

export { normalizePlanId, getPlan } from '../../shared/planCatalog.js';

/** Full metered limits for a plan. Unknown plans get the free tier. */
export const getPlanLimits = (plan) => catalogLimits(plan);

// Derived from the catalog (single source of truth) so a pricing change
// never leaves a second destination map behind.
export const MAX_DESTINATIONS_BY_PLAN = Object.freeze(
  Object.fromEntries(PLAN_TIERS.map((tier) => [tier.id, tier.limits.destinations])),
);

/** Max simultaneous destinations for a plan. Unknown plans get the free tier. */
export const maxDestinationsForPlan = (plan) => {
  const key = normalizePlanId(plan);
  return MAX_DESTINATIONS_BY_PLAN[key] ?? MAX_DESTINATIONS_BY_PLAN.free;
};

/**
 * Max concurrent live relay sessions per user. One broadcast at a time
 * is the product model; the limit exists so a stolen token cannot fan
 * out into N parallel broadcasts burning FFmpeg + egress. Override with
 * RELAY_MAX_SESSIONS_PER_USER.
 */
export const maxConcurrentSessionsForPlan = (plan, env = process.env) => {
  const override = Number(env.RELAY_MAX_SESSIONS_PER_USER || '');
  if (Number.isInteger(override) && override >= 1) return override;
  return getPlanLimits(plan).concurrentSessions;
};

/**
 * Split a requested destination list into allowed / rejected under the
 * plan limit, preserving order. Rejected entries carry the reason the
 * relay reports back to the director.
 */
export const splitDestinationsByPlan = (destinations, plan) => {
  const max = maxDestinationsForPlan(plan);
  const list = Array.isArray(destinations) ? destinations : [];
  const allowed = list.slice(0, max);
  const rejected = list.slice(max).map((dest) => ({
    dest,
    reason: `Your plan allows ${max} simultaneous destination${max === 1 ? '' : 's'}. Upgrade to add more.`,
  }));
  return { allowed, rejected, max };
};

// ── Item 21: generic gated-feature checks ─────────────────────────────
// Every check returns { allowed, limit, used, remaining, unlimited,
// message, upgradePlan }. `checkLimit` is the single entry point; the
// named wrappers below are the call sites' readable aliases. Nothing
// here promises unlimited cloud resources: cloudHours and storageGB are
// finite on every tier.

/** Generic metered-allowance check for a plan. */
export const checkLimit = (plan, feature, currentUsage) =>
  catalogCheckLimit(plan, feature, currentUsage);

/** Boolean feature-flag check (branding, rundowns, cloud broadcast...). */
export const checkFeature = (plan, flag) => catalogCheckFeature(plan, flag);

/** Saved scenes: Free allows 3, paid tiers unlimited. */
export const checkSavedScenes = (plan, currentCount) =>
  checkLimit(plan, 'savedScenes', currentCount);

/** Remote (guest) camera slots. */
export const checkRemoteCameras = (plan, currentCount) =>
  checkLimit(plan, 'remoteCameras', currentCount);

/** Directed-team seats, including the owner. */
export const checkTeamSeats = (plan, currentCount) =>
  checkLimit(plan, 'teamSeats', currentCount);

/** Included cloud broadcast + recording hours for the current period. */
export const checkCloudHours = (plan, hoursUsed) =>
  checkLimit(plan, 'cloudHours', hoursUsed);

/** DVR / cloud-recording storage, in whole GB. */
export const checkStorageGB = (plan, usedGB) =>
  checkLimit(plan, 'storageGB', usedGB);

/** Cheapest purchasable tier that allows one more unit of `feature`. */
export const upgradeTierFor = (feature, currentUsage) =>
  cheapestTierAllowing(feature, currentUsage);

/**
 * Build the upgrade-required error a route returns when a gated feature
 * is denied. Carries a machine-readable `code` plus the plan the caller
 * needs, so the client can link straight to the pricing page.
 */
export const planLimitError = (plan, feature, currentUsage) => {
  const check = checkLimit(plan, feature, currentUsage);
  const error = new Error(check.message);
  error.code = 'UPGRADE_REQUIRED';
  error.status = 402;
  error.feature = feature;
  error.plan = normalizePlanId(plan);
  error.upgradePlan = check.upgradePlan;
  error.limit = check.limit;
  error.used = check.used;
  return error;
};

/** Throw the upgrade-required error when a metered allowance is exhausted. */
export const requireLimit = (plan, feature, currentUsage) => {
  const check = checkLimit(plan, feature, currentUsage);
  if (!check.allowed) throw planLimitError(plan, feature, currentUsage);
  return check;
};

/** Throw when a boolean feature flag is not on the plan. */
export const requireFeature = (plan, flag) => {
  const check = checkFeature(plan, flag);
  if (!check.allowed) {
    const error = new Error(check.message);
    error.code = 'UPGRADE_REQUIRED';
    error.status = 402;
    error.feature = flag;
    error.plan = normalizePlanId(plan);
    error.upgradePlan = check.upgradePlan;
    throw error;
  }
  return check;
};
