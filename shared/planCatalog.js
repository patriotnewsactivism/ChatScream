/**
 * planCatalog — single source of truth for ChatScream subscription tiers
 * (Assembly Bible Phase 5, item 21).
 *
 * Imported by BOTH the Node server (`server/services/planLimits.js`,
 * `server/commercial/cloudUsage.js`, `server/services/recordingPolicy.js`,
 * `server/billing.js`, `server/webhooks/stripe.js`) and the Vite client
 * (`services/stripe.ts`, `pages/PricingPage.tsx`), so this file must stay
 * plain ESM JavaScript with no Node or browser-only APIs — the same
 * pattern as `shared/destinationCatalog.js`. Pricing copy lives here and
 * nowhere else: the landing page, the pricing page and the checkout flow
 * all render from this catalog.
 *
 * Monthly launch ladder: Free, Starter, Creator, Broadcaster, Professional,
 * and Enterprise. Stored IDs and Stripe prices for prior subscribers remain
 * in the catalog. Published prices need matching Stripe price IDs at deploy.
 */

/**
 * @typedef {Object} PlanLimits
 * @property {number} destinations — simultaneous destinations (-1 = unlimited; never used: destinations are metered)
 * @property {number} savedScenes — saved scenes (-1 = unlimited; local metadata, no cloud cost)
 * @property {number} remoteCameras — guest / remote-camera slots
 * @property {number} teamSeats — directed-team seats, including the owner
 * @property {number} cloudHours — included cloud broadcast + recording hours / month
 * @property {number} storageGB — DVR / cloud-recording storage in GB
 * @property {number} chatScreams — included Chat Screamer alerts / month
 * @property {number} concurrentSessions — simultaneous live relay sessions
 * @property {number} retentionDays — days a cloud recording is kept
 */

/**
 * @typedef {Object} PlanFlags
 * @property {boolean} localRecording
 * @property {boolean} multistreaming
 * @property {boolean} cloudRecording — may spend cloud hours on cloud recording
 * @property {boolean} cloudBroadcast — may spend cloud hours on cloud broadcast
 * @property {boolean} customBranding
 * @property {boolean} advancedAudio
 * @property {boolean} advancedGraphics
 * @property {boolean} rundowns — production rundowns
 * @property {boolean} scheduledChannels
 * @property {boolean} advancedAutomation
 * @property {boolean} teamDirecting
 * @property {boolean} hasWatermark
 */

/**
 * @typedef {Object} PlanTier
 * @property {string} id — stable internal id, stored on the user profile
 * @property {string} name — display name
 * @property {string} description
 * @property {number} price — dollars / month
 * @property {number} priceCents — cents / month
 * @property {'month'} interval
 * @property {boolean} purchasable — false for grandfathered legacy tiers
 * @property {boolean} [contactOnly] — listed publicly but not self-serve
 * @property {string[]} [previousPriceEnv] — Stripe webhook compatibility only
 * @property {boolean} legacy — true for grandfathered tiers
 * @property {boolean} [popular] — highlighted on the pricing page
 * @property {string|null} stripePriceIdEnv — client env var holding the Stripe price id (null for Free)
 * @property {string|null} serverPriceIdEnv — server env var holding the Stripe price id (null for Free)
 * @property {string[]} features — marketing bullets, rendered verbatim by the pricing page
 * @property {PlanLimits} limits
 * @property {PlanFlags} flags
 */

const FREE_LIMITS = Object.freeze({
  destinations: 1,
  savedScenes: 3,
  remoteCameras: 0,
  teamSeats: 1,
  cloudHours: 0,
  storageGB: 1,
  chatScreams: 0,
  concurrentSessions: 1,
  retentionDays: 30,
});

/** @type {PlanTier[]} */
const existingTiers = [
  Object.freeze({
    id: 'free',
    name: 'Free',
    description: 'Try ChatScream with essential live streaming',
    price: 0,
    priceCents: 0,
    interval: 'month',
    purchasable: true,
    legacy: false,
    stripePriceIdEnv: null,
    serverPriceIdEnv: null,
    features: [
      'Basic studio',
      'Local recording',
      '1 streaming destination',
      'Unlimited local device streaming',
      '3 saved scenes',
      '720p streaming quality',
      'Basic overlays',
      'ChatScream watermark on stream',
      '1 GB DVR storage',
    ],
    limits: FREE_LIMITS,
    flags: Object.freeze({
      localRecording: true,
      multistreaming: false,
      cloudRecording: false,
      cloudBroadcast: false,
      customBranding: false,
      advancedAudio: false,
      advancedGraphics: false,
      rundowns: false,
      scheduledChannels: false,
      advancedAutomation: false,
      teamDirecting: false,
      hasWatermark: true,
    }),
  }),
  Object.freeze({
    id: 'creator',
    name: 'Creator',
    description: 'Multistreaming, custom branding and advanced audio for working creators',
    price: 20,
    priceCents: 2000,
    interval: 'month',
    purchasable: true,
    legacy: false,
    stripePriceIdEnv: 'VITE_STRIPE_CREATOR_2000_PRICE_ID',
    serverPriceIdEnv: 'STRIPE_PRICE_CREATOR_2000',
    previousPriceEnv: ['STRIPE_PRICE_CREATOR_999', 'VITE_STRIPE_CREATOR_999_PRICE_ID'],
    features: [
      'Multistreaming to 3 destinations',
      'Unlimited local device streaming',
      'Unlimited saved scenes',
      'Custom branding',
      'Advanced audio',
      '1080p streaming quality',
      'No watermark',
      'Basic Chat Screamer alerts',
      '25 GB DVR storage',
    ],
    limits: Object.freeze({
      destinations: 3,
      savedScenes: -1,
      remoteCameras: 0,
      teamSeats: 1,
      cloudHours: 0,
      storageGB: 25,
      chatScreams: 50,
      concurrentSessions: 1,
      retentionDays: 90,
    }),
    flags: Object.freeze({
      localRecording: true,
      multistreaming: true,
      cloudRecording: false,
      cloudBroadcast: false,
      customBranding: true,
      advancedAudio: true,
      advancedGraphics: false,
      rundowns: false,
      scheduledChannels: false,
      advancedAutomation: false,
      teamDirecting: false,
      hasWatermark: false,
    }),
  }),
  Object.freeze({
    id: 'professional',
    name: 'Professional',
    description: 'Remote cameras, cloud recording and production rundowns',
    price: 80,
    priceCents: 8000,
    interval: 'month',
    purchasable: true,
    legacy: false,
    stripePriceIdEnv: 'VITE_STRIPE_PROFESSIONAL_8000_PRICE_ID',
    serverPriceIdEnv: 'STRIPE_PRICE_PROFESSIONAL_8000',
    previousPriceEnv: ['STRIPE_PRICE_PROFESSIONAL', 'VITE_STRIPE_PROFESSIONAL_PRICE_ID'],
    features: [
      'Multistreaming to 5 destinations',
      'Unlimited local device streaming',
      '8 cloud recording hours / month once cloud recording launches',
      'Unlimited saved scenes',
      '2 remote cameras',
      'Custom branding',
      'Advanced audio',
      'Advanced graphics',
      'Production rundowns',
      '1080p/60fps streaming',
      'No watermark',
      'Full Chat Screamer tiers',
      '100 GB DVR storage',
      'Priority support',
    ],
    limits: Object.freeze({
      destinations: 5,
      savedScenes: -1,
      remoteCameras: 2,
      teamSeats: 1,
      cloudHours: 8,
      storageGB: 100,
      chatScreams: 200,
      concurrentSessions: 1,
      retentionDays: 180,
    }),
    flags: Object.freeze({
      localRecording: true,
      multistreaming: true,
      cloudRecording: true,
      cloudBroadcast: false,
      customBranding: true,
      advancedAudio: true,
      advancedGraphics: true,
      rundowns: true,
      scheduledChannels: false,
      advancedAutomation: false,
      teamDirecting: false,
      hasWatermark: false,
    }),
  }),
  Object.freeze({
    id: 'broadcast',
    name: 'Broadcast (legacy)',
    description: 'Cloud broadcast, team directing and scheduled channels',
    price: 59.99,
    priceCents: 5999,
    interval: 'month',
    purchasable: false,
    legacy: true,
    stripePriceIdEnv: 'VITE_STRIPE_BROADCAST_PRICE_ID',
    serverPriceIdEnv: 'STRIPE_PRICE_BROADCAST',
    features: [
      'Multistreaming to 8 destinations',
      'Unlimited local device streaming',
      '20 included cloud broadcast hours / month',
      'Unlimited saved scenes',
      '4 remote cameras',
      'Team directing (5 seats)',
      'Scheduled channels',
      'Advanced automation',
      'Custom branding',
      'Advanced audio',
      'Advanced graphics',
      'Production rundowns',
      '1080p/60fps streaming',
      'No watermark',
      'Maximum Scream customization',
      '250 GB DVR storage',
      'Priority support',
    ],
    limits: Object.freeze({
      destinations: 8,
      savedScenes: -1,
      remoteCameras: 4,
      teamSeats: 5,
      cloudHours: 20,
      storageGB: 250,
      chatScreams: 999,
      concurrentSessions: 1,
      retentionDays: 365,
    }),
    flags: Object.freeze({
      localRecording: true,
      multistreaming: true,
      cloudRecording: true,
      cloudBroadcast: true,
      customBranding: true,
      advancedAudio: true,
      advancedGraphics: true,
      rundowns: true,
      scheduledChannels: true,
      advancedAutomation: true,
      teamDirecting: true,
      hasWatermark: false,
    }),
  }),
  // ── Grandfathered legacy tiers (PRICING_MIGRATION_NOTES.md) ──────────
  // Not sold any more. Exact entitlements preserved so no existing
  // subscriber is silently downgraded by the item 21 repricing.
  Object.freeze({
    id: 'pro',
    name: 'Starter (legacy)',
    description: 'Grandfathered Starter plan — no longer sold',
    price: 19,
    priceCents: 1900,
    interval: 'month',
    purchasable: false,
    legacy: true,
    stripePriceIdEnv: 'VITE_STRIPE_STARTER_PRICE_ID',
    serverPriceIdEnv: 'STRIPE_PRICE_STARTER',
    features: [
      '3 simultaneous destinations',
      'Unlimited local device streaming',
      '2 cloud broadcast hours',
      '1080p streaming quality',
      'No watermark',
      '25 GB DVR storage',
    ],
    limits: Object.freeze({
      destinations: 3,
      savedScenes: -1,
      remoteCameras: 0,
      teamSeats: 1,
      cloudHours: 2,
      storageGB: 25,
      chatScreams: 50,
      concurrentSessions: 1,
      retentionDays: 90,
    }),
    flags: Object.freeze({
      localRecording: true,
      multistreaming: true,
      cloudRecording: true,
      cloudBroadcast: true,
      customBranding: false,
      advancedAudio: false,
      advancedGraphics: false,
      rundowns: false,
      scheduledChannels: false,
      advancedAutomation: false,
      teamDirecting: false,
      hasWatermark: false,
    }),
  }),
  Object.freeze({
    id: 'expert',
    name: 'Creator (legacy)',
    description: 'Grandfathered Creator plan — no longer sold',
    price: 39,
    priceCents: 3900,
    interval: 'month',
    purchasable: false,
    legacy: true,
    stripePriceIdEnv: 'VITE_STRIPE_CREATOR_PRICE_ID',
    serverPriceIdEnv: 'STRIPE_PRICE_CREATOR',
    features: [
      '5 simultaneous destinations',
      'Unlimited local device streaming',
      '8 cloud broadcast hours',
      '1080p/60fps streaming',
      'No watermark',
      '100 GB DVR storage',
    ],
    limits: Object.freeze({
      destinations: 5,
      savedScenes: -1,
      remoteCameras: 2,
      teamSeats: 1,
      cloudHours: 8,
      storageGB: 100,
      chatScreams: 200,
      concurrentSessions: 1,
      retentionDays: 180,
    }),
    flags: Object.freeze({
      localRecording: true,
      multistreaming: true,
      cloudRecording: true,
      cloudBroadcast: true,
      customBranding: true,
      advancedAudio: false,
      advancedGraphics: false,
      rundowns: false,
      scheduledChannels: false,
      advancedAutomation: false,
      teamDirecting: false,
      hasWatermark: false,
    }),
  }),
  Object.freeze({
    id: 'enterprise',
    name: 'Pro (legacy)',
    description: 'Grandfathered Pro plan — no longer sold',
    price: 79,
    priceCents: 7900,
    interval: 'month',
    purchasable: false,
    legacy: true,
    stripePriceIdEnv: 'VITE_STRIPE_PRO_PRICE_ID',
    serverPriceIdEnv: 'STRIPE_PRICE_PRO',
    features: [
      '8 simultaneous destinations',
      'Unlimited local device streaming',
      '20 cloud broadcast hours',
      '1080p/60fps streaming',
      'No watermark',
      '250 GB DVR storage',
    ],
    limits: Object.freeze({
      destinations: 8,
      savedScenes: -1,
      remoteCameras: 2,
      teamSeats: 1,
      cloudHours: 20,
      storageGB: 250,
      chatScreams: 999,
      concurrentSessions: 1,
      retentionDays: 365,
    }),
    flags: Object.freeze({
      localRecording: true,
      multistreaming: true,
      cloudRecording: true,
      cloudBroadcast: true,
      customBranding: true,
      advancedAudio: false,
      advancedGraphics: false,
      rundowns: false,
      scheduledChannels: false,
      advancedAutomation: false,
      teamDirecting: false,
      hasWatermark: false,
    }),
  }),
  Object.freeze({
    id: 'business',
    name: 'Business (legacy)',
    description: 'Grandfathered Business plan — no longer sold',
    price: 149,
    priceCents: 14900,
    interval: 'month',
    purchasable: false,
    legacy: true,
    stripePriceIdEnv: 'VITE_STRIPE_BUSINESS_PRICE_ID',
    serverPriceIdEnv: 'STRIPE_PRICE_BUSINESS',
    features: [
      '10 simultaneous destinations',
      'Unlimited local device streaming',
      '40 cloud broadcast hours',
      'Browser-independent cloud playback',
      'No watermark',
      '500 GB DVR storage',
    ],
    limits: Object.freeze({
      destinations: 10,
      savedScenes: -1,
      remoteCameras: 4,
      teamSeats: 5,
      cloudHours: 40,
      storageGB: 500,
      chatScreams: 999,
      concurrentSessions: 2,
      retentionDays: 365,
    }),
    flags: Object.freeze({
      localRecording: true,
      multistreaming: true,
      cloudRecording: true,
      cloudBroadcast: true,
      customBranding: true,
      advancedAudio: false,
      advancedGraphics: false,
      rundowns: false,
      scheduledChannels: true,
      advancedAutomation: false,
      teamDirecting: true,
      hasWatermark: false,
    }),
  }),
];
const [freeTier, creatorTier, , broadcastTier] = existingTiers;

/** @type {PlanTier[]} */
export const PLAN_TIERS = Object.freeze([
  ...existingTiers,
  Object.freeze({
    ...freeTier,
    id: 'starter',
    name: 'Starter',
    description: 'Stream to two destinations with a clean studio',
    price: 8,
    priceCents: 800,
    stripePriceIdEnv: 'VITE_STRIPE_STARTER_800_PRICE_ID',
    serverPriceIdEnv: 'STRIPE_PRICE_STARTER_800',
    previousPriceEnv: ['STRIPE_PRICE_STARTER_599', 'VITE_STRIPE_STARTER_599_PRICE_ID'],
    features: ['2 streaming destinations', 'Local recording', '5 saved scenes', 'No watermark', '10 GB DVR storage'],
    limits: Object.freeze({ ...freeTier.limits, destinations: 2, savedScenes: 5, storageGB: 10, chatScreams: 25 }),
    flags: Object.freeze({ ...freeTier.flags, multistreaming: true, hasWatermark: false }),
  }),
  Object.freeze({
    ...creatorTier,
    id: 'broadcaster',
    name: 'Broadcaster',
    description: 'Bring on a remote guest and stream to four destinations',
    price: 45,
    priceCents: 4500,
    stripePriceIdEnv: 'VITE_STRIPE_BROADCASTER_4500_PRICE_ID',
    serverPriceIdEnv: 'STRIPE_PRICE_BROADCASTER_4500',
    previousPriceEnv: ['STRIPE_PRICE_BROADCASTER', 'VITE_STRIPE_BROADCASTER_PRICE_ID'],
    features: [
      '4 streaming destinations', 'Unlimited saved scenes', '1 remote camera',
      'Custom branding', 'Advanced audio', 'No watermark', '50 GB DVR storage',
    ],
    limits: Object.freeze({ ...creatorTier.limits, destinations: 4, remoteCameras: 1, storageGB: 50, chatScreams: 100 }),
  }),
  Object.freeze({
    ...broadcastTier,
    id: 'enterprise-studio',
    name: 'Enterprise',
    description: 'Talk to us about a multi-operator studio for your organization',
    purchasable: false,
    contactOnly: true,
    legacy: false,
    stripePriceIdEnv: null,
    serverPriceIdEnv: null,
    previousPriceEnv: ['STRIPE_PRICE_ENTERPRISE_STUDIO', 'VITE_STRIPE_ENTERPRISE_STUDIO_PRICE_ID'],
    features: ['Team directing', 'Custom branding', 'Production rundowns'],
  }),
]);

const PLAN_BY_ID = Object.freeze(
  Object.fromEntries(PLAN_TIERS.map((tier) => [tier.id, tier])),
);

/** Prefix marking a Stripe price id that was never configured. */
export const PLACEHOLDER_PRICE_ID_PREFIX = 'price_placeholder_';

/** A placeholder price id for a plan whose Stripe price is not configured. */
export const placeholderPriceId = (planId) =>
  `${PLACEHOLDER_PRICE_ID_PREFIX}${String(planId || 'free')}`;

/** True when the id is a clearly-marked placeholder, not a real Stripe price. */
export const isPlaceholderPriceId = (priceId) =>
  String(priceId || '').startsWith(PLACEHOLDER_PRICE_ID_PREFIX);

/** Normalize any stored plan value to a known tier id; unknown plans get Free. */
export const normalizePlanId = (plan) => {
  const key = String(plan || 'free').trim().toLowerCase();
  if (Object.hasOwn(PLAN_BY_ID, key)) return key;
  return 'free';
};

/** The tier object for a plan id (Free for unknown ids). */
export const getPlan = (plan) => PLAN_BY_ID[normalizePlanId(plan)];

/** Purchasable tiers in ascending price order — what the pricing page renders. */
export const getPurchasablePlans = () =>
  PLAN_TIERS.filter((tier) => tier.purchasable).sort((a, b) => a.priceCents - b.priceCents);

/** The public offer includes sales-assisted Enterprise after the monthly tiers. */
export const getPublicPlans = () => [
  ...getPurchasablePlans(), ...PLAN_TIERS.filter((tier) => tier.contactOnly),
];

/** Grandfathered tiers, kept only so existing subscribers keep working. */
export const getLegacyPlans = () => PLAN_TIERS.filter((tier) => tier.legacy);

/** The metered limits for a plan id (Free for unknown ids). */
export const getPlanLimits = (plan) => getPlan(plan).limits;

/**
 * Resolve the Stripe price id for a plan from an env object.
 * Returns the configured id, or `null` when unconfigured (the server
 * treats that as "cannot sell this tier yet"). Pass `import.meta.env`
 * on the client or `process.env` on the server.
 */
export const resolvePriceId = (planId, env = {}) => {
  const tier = getPlan(planId);
  if (!tier.serverPriceIdEnv && !tier.stripePriceIdEnv) return null;
  const value =
    String(env?.[tier.serverPriceIdEnv || ''] || '').trim() ||
    String(env?.[tier.stripePriceIdEnv || ''] || '').trim();
  return value && value !== 'price_' && !isPlaceholderPriceId(value) ? value : null;
};

/**
 * Client-side price id: the configured id, or a clearly-marked
 * placeholder when the price is not configured. The pricing page
 * disables checkout for placeholder ids instead of calling Stripe.
 */
export const clientPriceId = (planId, env = {}) =>
  resolvePriceId(planId, env) || placeholderPriceId(normalizePlanId(planId));

/** Cheapest purchasable tier whose price is above the given tier's. */
export const nextTierAbove = (planId) => {
  const current = getPlan(planId);
  return (
    getPurchasablePlans().find((tier) => tier.priceCents > current.priceCents) || null
  );
};

/** Cheapest purchasable tier that allows `feature` at `currentUsage + 1`. */
export const cheapestTierAllowing = (feature, currentUsage) => {
  const used = Math.max(0, Math.floor(Number(currentUsage) || 0));
  // Deliberately NOT implemented via checkLimit: checkLimit calls this
  // for its upgrade hint, so routing through it would recurse forever.
  for (const tier of getPublicPlans()) {
    const limit = Number(tier.limits[feature]);
    if (limit === -1 || (Number.isFinite(limit) && used < limit)) return tier;
  }
  return null;
};

const FEATURE_LABELS = Object.freeze({
  destinations: 'simultaneous destinations',
  savedScenes: 'saved scenes',
  remoteCameras: 'remote cameras',
  teamSeats: 'team seats',
  cloudHours: 'cloud hours',
  storageGB: 'GB of DVR storage',
  chatScreams: 'Chat Screamer alerts',
  concurrentSessions: 'simultaneous live sessions',
});

const FLAG_LABELS = Object.freeze({
  multistreaming: 'Multistreaming',
  cloudRecording: 'Cloud recording',
  cloudBroadcast: 'Cloud broadcast',
  customBranding: 'Custom branding',
  advancedAudio: 'Advanced audio',
  advancedGraphics: 'Advanced graphics',
  rundowns: 'Production rundowns',
  scheduledChannels: 'Scheduled channels',
  advancedAutomation: 'Advanced automation',
  teamDirecting: 'Team directing',
});

/**
 * Check a metered allowance: is `currentUsage` (already-used count) still
 * under the plan's limit for `feature`? Adding one more unit is allowed
 * when `currentUsage < limit`. `-1` means unlimited.
 */
export const checkLimit = (planId, feature, currentUsage) => {
  const plan = getPlan(planId);
  const used = Math.max(0, Math.floor(Number(currentUsage) || 0));
  const limit = Number(plan.limits[feature]);
  if (!Number.isFinite(limit)) {
    return {
      allowed: false,
      limit: 0,
      used,
      remaining: 0,
      unlimited: false,
      message: `Unknown limit "${feature}".`,
      upgradePlan: null,
    };
  }
  if (limit === -1) {
    return {
      allowed: true,
      limit: -1,
      used,
      remaining: -1,
      unlimited: true,
      message: `Unlimited ${FEATURE_LABELS[feature] || feature} on the ${plan.name} plan.`,
      upgradePlan: null,
    };
  }
  const allowed = used < limit;
  const upgrade = allowed ? null : cheapestTierAllowing(feature, used);
  return {
    allowed,
    limit,
    used,
    remaining: Math.max(0, limit - used),
    unlimited: false,
    message: allowed
      ? `${used}/${limit} ${FEATURE_LABELS[feature] || feature} used on the ${plan.name} plan.`
      : `Your ${plan.name} plan allows ${limit} ${FEATURE_LABELS[feature] || feature}.` +
        (upgrade ? ` Upgrade to ${upgrade.name} to add more.` : ''),
    upgradePlan: upgrade ? upgrade.id : null,
  };
};

/**
 * Check a boolean feature flag (branding, rundowns, cloud broadcast...).
 * Legacy grandfathered tiers keep the flags they were sold with.
 */
export const checkFeature = (planId, flag) => {
  const plan = getPlan(planId);
  const allowed = plan.flags[flag] === true;
  if (allowed) {
    return {
      allowed: true,
      message: `${FLAG_LABELS[flag] || flag} is included on the ${plan.name} plan.`,
      upgradePlan: null,
    };
  }
  const upgrade = getPublicPlans().find((tier) => tier.flags[flag] === true) || null;
  return {
    allowed: false,
    message:
      `${FLAG_LABELS[flag] || flag} is not included on the ${plan.name} plan.` +
      (upgrade ? ` Upgrade to ${upgrade.name} to unlock it.` : ''),
    upgradePlan: upgrade ? upgrade.id : null,
  };
};

/**
 * Per-feature quota snapshot for a plan, for the dashboard quota display
 * (item 25 renders this; item 21 supplies the data). `usage` counts are
 * the current period's usage; `null`/`undefined` means "not tracked" and
 * is reported as `used: null` rather than guessed at zero.
 */
export const quotaSummary = (planId, usage = {}) => {
  const plan = getPlan(planId);
  const quotas = {};
  for (const feature of Object.keys(plan.limits)) {
    const raw = usage[feature];
    const tracked = Number.isFinite(Number(raw)) && raw !== null && raw !== undefined;
    const used = tracked ? Math.max(0, Number(raw)) : null;
    const limit = plan.limits[feature];
    const unlimited = limit === -1;
    quotas[feature] = {
      used,
      limit,
      remaining: unlimited || used === null ? (unlimited ? -1 : null) : Math.max(0, limit - used),
      percentUsed:
        unlimited || used === null || limit === 0 ? (limit === 0 && used !== null && used > 0 ? 100 : 0) : Math.min(100, (used / limit) * 100),
      unlimited,
      allowed: unlimited || used === null ? true : used < limit,
    };
  }
  return {
    plan: plan.id,
    planName: plan.name,
    price: plan.price,
    priceCents: plan.priceCents,
    legacy: plan.legacy,
    purchasable: plan.purchasable,
    quotas,
  };
};
