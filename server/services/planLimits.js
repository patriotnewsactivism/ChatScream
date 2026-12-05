/**
 * planLimits — server-side subscription limits (Assembly Bible Phase 5,
 * item 18).
 *
 * Destination counts and cloud hours were previously enforced only in
 * the browser (services/streamEnforcement.ts, services/stripe.ts). A
 * modified client could ignore those limits entirely and open as many
 * destinations as it liked — the relay spawned FFmpeg for every
 * destination it was handed. This module is the server-side copy of the
 * same numbers, used by the relay at session creation and on every
 * destination update. The client-side copy stays as the UX layer; this
 * one is the enforcement layer. If the two ever disagree, this file
 * wins — keep the numbers in sync with PRICING_PLANS in
 * services/stripe.ts when pricing changes.
 *
 * Plans (canonical names): free, pro (Starter), expert (Creator),
 * enterprise (Pro), business. Legacy env names expert/enterprise are
 * the same tiers; there is no separate `starter`/`creator` plan id.
 */

export const MAX_DESTINATIONS_BY_PLAN = Object.freeze({
  free: 2,
  pro: 3,
  expert: 5,
  enterprise: 8,
  business: 10,
});

/** Max simultaneous destinations for a plan. Unknown plans get the free tier. */
export const maxDestinationsForPlan = (plan) => {
  const key = String(plan || 'free').trim().toLowerCase();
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
  return String(plan || '').trim().toLowerCase() === 'business' ? 2 : 1;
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
