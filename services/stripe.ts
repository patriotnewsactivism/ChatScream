// ChatScream Billing Service
// This handles subscription management and checkout
//
// Item 21: plan data lives in exactly one place — shared/planCatalog.js.
// PRICING_PLANS below is derived from that catalog (purchasable tiers +
// grandfathered legacy tiers, so getPlanById still resolves existing
// subscribers). Never hardcode tier names, prices or limits here; edit
// the catalog. The pricing page renders only the purchasable tiers.
import { buildApiUrl } from './apiClient';
import {
  PLAN_TIERS,
  getPublicPlans as getCatalogPublicPlans,
  clientPriceId,
  getPlan as getCatalogPlan,
  getPurchasablePlans as getCatalogPurchasablePlans,
  type PlanTier as CatalogPlanTier,
} from '../shared/planCatalog.js';

export interface PricingPlan {
  id: string;
  name: string;
  description: string;
  price: number;
  interval: 'month' | 'year';
  features: string[];
  limits: {
    destinations: number;
    localStreamHours: number; // Unlimited for all plans (device streaming)
    cloudStreamHours: number; // Browser-independent cloud broadcast hours
    chatScreams: number;
    storage: number; // GB
    savedScenes: number; // -1 = unlimited
    remoteCameras: number;
    teamSeats: number;
    retentionDays: number;
    concurrentSessions: number;
  };
  stripePriceId: string;
  popular?: boolean;
  hasWatermark: boolean;
  purchasable: boolean;
  legacy: boolean;
  contactOnly?: boolean;
  flags: CatalogPlanTier['flags'];
}

// Internal IDs preserve backward compatibility with existing subscriptions.
// Legacy ids (pro / expert / enterprise / business) are grandfathered;
// Public Enterprise uses a separate ID from the grandfathered Pro plan.
export type PlanTier =
  | 'free'
  | 'starter'
  | 'creator'
  | 'broadcaster'
  | 'enterprise-studio'
  | 'professional'
  | 'broadcast'
  | 'pro'
  | 'expert'
  | 'enterprise'
  | 'business';

const toPricingPlan = (tier: CatalogPlanTier): PricingPlan => ({
  id: tier.id,
  name: tier.name,
  description: tier.description,
  price: tier.price,
  interval: tier.interval,
  features: [...tier.features],
  limits: {
    destinations: tier.limits.destinations,
    localStreamHours: -1,
    cloudStreamHours: tier.limits.cloudHours,
    chatScreams: tier.limits.chatScreams,
    storage: tier.limits.storageGB,
    savedScenes: tier.limits.savedScenes,
    remoteCameras: tier.limits.remoteCameras,
    teamSeats: tier.limits.teamSeats,
    retentionDays: tier.limits.retentionDays,
    concurrentSessions: tier.limits.concurrentSessions,
  },
  stripePriceId: tier.id === 'free' ? 'price_free' : clientPriceId(tier.id, import.meta.env),
  popular: tier.popular === true ? true : undefined,
  hasWatermark: tier.flags.hasWatermark,
  purchasable: tier.purchasable,
  legacy: tier.legacy,
  contactOnly: tier.contactOnly === true,
  flags: tier.flags,
});

export const PRICING_PLANS: PricingPlan[] = PLAN_TIERS.map(toPricingPlan);

/** Purchasable tiers in ascending price order — what the pricing page renders. */
export const getPurchasablePlans = (): PricingPlan[] =>
  getCatalogPurchasablePlans().map(toPricingPlan);

export const getPublicPlans = (): PricingPlan[] => getCatalogPublicPlans().map(toPricingPlan);

/** True when the plan's Stripe price is a placeholder (not configured yet). */
export const isPlanCheckoutReady = (plan: PricingPlan): boolean =>
  plan.id === 'free' || !plan.stripePriceId.startsWith('price_placeholder_');

/** Cheapest purchasable tier that includes cloud broadcast, for upgrade copy. */
export const getCloudBroadcastTier = (): PricingPlan | undefined =>
  getPurchasablePlans().find(
    (plan) => plan.flags.cloudBroadcast && plan.limits.cloudStreamHours > 0,
  );

export { getCatalogPlan as getCatalogTier };


// Create Checkout Session
export const createCheckoutSession = async (
  priceId: string,
  userId: string,
  userEmail: string,
  successUrl: string,
  cancelUrl: string,
  referralCode?: string,
  token?: string | null,
): Promise<string> => {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const response = await fetch(buildApiUrl('/api/billing/create-checkout'), {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify({
      priceId,
      userId,
      userEmail,
      successUrl,
      cancelUrl,
      referralCode,
    }),
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error((data as { message?: string }).message || 'Failed to create checkout session');
  }

  const data = await response.json();
  return data.url;
};

// Create Customer Portal Session
export const createPortalSession = async (
  customerId: string,
  returnUrl: string,
  token?: string | null,
): Promise<string> => {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const response = await fetch(buildApiUrl('/api/billing/portal'), {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify({
      customerId,
      returnUrl,
    }),
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error((data as { message?: string }).message || 'Failed to create portal session');
  }

  const data = await response.json();
  return data.url;
};

// Get Plan by ID
export const getPlanById = (planId: string): PricingPlan | undefined => {
  return PRICING_PLANS.find((plan) => plan.id === planId);
};

// Calculate discounted price with affiliate code
export const calculateDiscountedPrice = (
  basePrice: number,
  affiliateDiscount: number = 0,
): number => {
  return basePrice * (1 - affiliateDiscount);
};

// Format price for display — cents shown when the price has them
// ($9.99 must not render as $10).
export const formatPrice = (price: number): string => {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(price);
};

// Check if user has access to feature based on plan
export const hasFeatureAccess = (
  userPlan: string,
  feature: 'chatScreams' | 'destinations' | 'cloudStreamHours' | 'storage',
  currentUsage: number,
): boolean => {
  const plan = getPlanById(userPlan);
  if (!plan) return false;

  const limit = plan.limits[feature];
  if (limit === -1) return true;
  return currentUsage < limit;
};

// Master admin emails — full access, no plan limits
export const ADMIN_EMAILS: string[] = [
  'don@donmatthews.live',
  'mreardon@wtpnews.org',
  'patriotnewsactivism@gmail.com',
];

export const isAdminEmail = (email?: string | null): boolean =>
  !!email && ADMIN_EMAILS.includes(email.trim().toLowerCase());

export const canAddDestination = (
  userPlan: string,
  currentDestinations: number,
  userEmail?: string | null,
): { allowed: boolean; maxDestinations: number; message: string } => {
  if (isAdminEmail(userEmail)) {
    return {
      allowed: true,
      maxDestinations: -1,
      message: 'Admin — unlimited destinations',
    };
  }

  const plan = getPlanById(userPlan);
  if (!plan) {
    return {
      allowed: false,
      maxDestinations: 1,
      message: 'Invalid plan',
    };
  }

  const maxDest = plan.limits.destinations;
  if (maxDest === -1) {
    return {
      allowed: true,
      maxDestinations: -1,
      message: 'Unlimited destinations',
    };
  }

  if (currentDestinations >= maxDest) {
    return {
      allowed: false,
      maxDestinations: maxDest,
      message: `Your ${plan.name} plan allows ${maxDest} destination${maxDest > 1 ? 's' : ''}. Upgrade to add more.`,
    };
  }

  return {
    allowed: true,
    maxDestinations: maxDest,
    message: `${currentDestinations}/${maxDest} destinations used`,
  };
};

export const planHasWatermark = (userPlan: string): boolean => {
  const plan = getPlanById(userPlan);
  return plan?.hasWatermark ?? true;
};

export const getRemainingCloudHours = (
  userPlan: string,
  usedHours: number,
): { remaining: number; total: number; percentUsed: number } => {
  const plan = getPlanById(userPlan);
  if (!plan) {
    return { remaining: 0, total: 0, percentUsed: 100 };
  }

  const total = plan.limits.cloudStreamHours;
  const remaining = Math.max(0, total - usedHours);
  const percentUsed = total > 0 ? Math.min(100, (usedHours / total) * 100) : 100;

  return { remaining, total, percentUsed };
};

export const canUseCloudStreaming = (
  userPlan: string,
  usedHours: number,
): { allowed: boolean; message: string } => {
  const plan = getPlanById(userPlan);
  if (!plan) {
    return { allowed: false, message: 'Invalid plan' };
  }

  const total = plan.limits.cloudStreamHours;
  if (total === 0) {
    const cloudTier = getCloudBroadcastTier();
    return {
      allowed: false,
      message: cloudTier
        ? `Cloud broadcasting is not available on the ${plan.name} plan. Upgrade to ${cloudTier.name} for ${cloudTier.limits.cloudStreamHours} included cloud hours.`
        : 'Cloud broadcasting is not available on your plan.',
    };
  }

  if (usedHours >= total) {
    return {
      allowed: false,
      message: `You've used all ${total} cloud broadcast hours this month. Upgrade your plan or add cloud hours.`,
    };
  }

  return {
    allowed: true,
    message: `${(total - usedHours).toFixed(1)} cloud hours remaining`,
  };
};

// Chat Screamer tier configuration
export interface ScreamTier {
  id: string;
  name: string;
  label: string;
  emoji: string;
  color: string;
  glowColor: string;
  minAmount: number;
  maxAmount: number | null;
  effects: {
    overlay: 'small' | 'medium' | 'large' | 'fullscreen';
    tts: boolean;
    volume: number; // 0-100
    animation: 'fade' | 'bounce' | 'shake' | 'explode';
    duration: number; // seconds
    customizable: boolean;
  };
}

export const SCREAM_TIERS: ScreamTier[] = [
  {
    id: 'standard',
    name: 'Standard Scream',
    label: 'Scream',
    emoji: '📢',
    color: '#3b82f6',
    glowColor: '#06b6d4',
    minAmount: 5,
    maxAmount: 9.99,
    effects: {
      overlay: 'small',
      tts: true,
      volume: 50,
      animation: 'fade',
      duration: 5,
      customizable: false,
    },
  },
  {
    id: 'loud',
    name: 'Loud Scream',
    label: 'Loud Scream',
    emoji: '🔊',
    color: '#f97316',
    glowColor: '#fbbf24',
    minAmount: 10,
    maxAmount: 49.99,
    effects: {
      overlay: 'medium',
      tts: true,
      volume: 75,
      animation: 'bounce',
      duration: 8,
      customizable: true,
    },
  },
  {
    id: 'maximum',
    name: 'MAXIMUM SCREAM',
    label: 'MAXIMUM SCREAM',
    emoji: '🔥',
    color: '#ef4444',
    glowColor: '#f97316',
    minAmount: 50,
    maxAmount: null,
    effects: {
      overlay: 'fullscreen',
      tts: true,
      volume: 100,
      animation: 'explode',
      duration: 15,
      customizable: true,
    },
  },
];

export const getScreamTier = (amount: number): ScreamTier | null => {
  if (amount < 5) return null;

  for (const tier of [...SCREAM_TIERS].reverse()) {
    if (amount >= tier.minAmount) {
      return tier;
    }
  }

  return SCREAM_TIERS[0];
};