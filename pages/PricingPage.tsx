// PricingPage — subscription pricing + upgrade / downgrade flow (item 21).
//
// All tier copy (names, prices, features, limits) comes from the shared
// plan catalog via services/stripe.ts — nothing is hardcoded here. The
// server's GET /api/billing/plans is consulted for checkout readiness:
// a tier whose Stripe price is not configured yet renders as "Coming
// soon" instead of starting a checkout that would fail.
//
// Upgrade = Stripe Checkout (new subscription / plan change up).
// Downgrade / cancel = Stripe customer portal (item 25 owns the
// subscription-management UI; the portal is the downgrade path from
// this page). Downgrading through the portal keeps proration and
// cancellation in Stripe instead of a second implementation here.
import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  createCheckoutSession,
  createPortalSession,
  formatPrice,
  getPublicPlans,
  type PricingPlan,
} from '../services/stripe';
import { buildApiUrl } from '../services/apiClient';

const PricingPage: React.FC = () => {
  const { user, userProfile, sessionToken } = useAuth();
  const navigate = useNavigate();
  const referralCode = new URLSearchParams(window.location.search).get('ref') || undefined;
  const [plans] = useState<PricingPlan[]>(() => getPublicPlans());
  const [checkoutPrices, setCheckoutPrices] = useState<Record<string, string | null>>({});
  const [busyPlanId, setBusyPlanId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const currentPlanId = userProfile?.subscription?.plan || 'free';
  const currentPlan = plans.find((p) => p.id === currentPlanId);
  // A legacy (grandfathered) plan is not in `plans`; it still counts as a
  // paid plan — any move from it goes through the portal, never a second
  // Checkout subscription.
  const hasPaidPlan = currentPlanId !== 'free';

  // Server is authoritative for whether a tier can actually be bought:
  // its environment holds the Stripe price IDs checkout checks.
  useEffect(() => {
    let cancelled = false;
    fetch(buildApiUrl('/api/billing/plans'))
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('plans fetch failed'))))
      .then((data: { plans?: Array<{ id: string; checkoutReady: boolean; stripePriceId?: string; priceCents: number }> }) => {
        if (cancelled || !Array.isArray(data.plans)) return;
        setCheckoutPrices(
          Object.fromEntries(data.plans.map((p) => [p.id, p.checkoutReady && p.priceCents === Math.round((plans.find((plan) => plan.id === p.id)?.price ?? -1) * 100) ? p.stripePriceId || null : null])),
        );
      })
      .catch(() => {
        // Do not offer checkout without a matching server price.
      });
    return () => {
      cancelled = true;
    };
  }, [plans]);

  const isReady = (plan: PricingPlan): boolean => Boolean(checkoutPrices[plan.id]);

  const handleChoose = async (plan: PricingPlan) => {
    if (plan.contactOnly) return;
    setError('');
    if (!user || !userProfile) {
      const query = new URLSearchParams({ plan: plan.id });
      if (referralCode) query.set('ref', referralCode);
      navigate(`/signup?${query}`);
      return;
    }
    setBusyPlanId(plan.id);
    try {
      if (!hasPaidPlan && plan.id !== 'free') {
        // Free -> paid: new subscription via Stripe Checkout.
        if (!isReady(plan)) {
          setError(`${plan.name} is not on sale yet — its Stripe price has not been configured.`);
          setBusyPlanId(null);
          return;
        }
        const url = await createCheckoutSession(
          checkoutPrices[plan.id] || plan.stripePriceId,
          userProfile.uid,
          userProfile.email,
          `${window.location.origin}/dashboard?checkout=success`,
          `${window.location.origin}/pricing`,
          referralCode,
          sessionToken,
        );
        window.location.href = url;
        return;
      }
      // Paid -> anything else (upgrade, downgrade, cancel to Free):
      // the customer portal updates the existing subscription in Stripe,
      // so proration is handled there and no second subscription is
      // ever created.
      const url = await createPortalSession(
        '',
        `${window.location.origin}/pricing`,
        sessionToken,
      );
      window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start checkout.');
      setBusyPlanId(null);
    }
  };

  const buttonLabel = (plan: PricingPlan): string => {
    if (!user) return plan.price === 0 ? 'Start free' : `Choose ${plan.name}`;
    if (plan.id === currentPlanId) return 'Current plan';
    if (plan.id === 'free') return 'Downgrade to Free';
    if (!hasPaidPlan) return `Upgrade to ${plan.name}`;
    return `Switch to ${plan.name}`;
  };

  return (
    <div className="min-h-screen bg-dark-900 text-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 md:py-20">
        <div className="text-center max-w-2xl mx-auto">
          <h1 className="text-3xl md:text-4xl font-black tracking-tight">Simple pricing</h1>
          <p className="mt-3 text-gray-400">
            Local streaming is unlimited on every plan, including the free one. Cloud
            broadcast and recording draw from your plan&apos;s included monthly
            allowance — no plan promises unlimited cloud resources.
          </p>
          {user && currentPlan && (
            <p className="mt-3 text-sm text-gray-400">
              You are on <span className="font-bold text-white">{currentPlan.name}</span>.
              <Link to="/dashboard" className="ml-2 underline text-brand-400 hover:text-brand-300">
                Manage subscription
              </Link>
            </p>
          )}
        </div>

        {error && (
          <div className="mt-8 max-w-2xl mx-auto px-4 py-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-300 text-sm" role="alert">
            {error}
          </div>
        )}

        <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {plans.map((plan) => {
            const featured = plan.popular === true;
            const isCurrent = plan.id === currentPlanId && !!user;
            // Free needs no Stripe price, so it is always actionable;
            // paid tiers depend on the server's checkout readiness.
            const ready = plan.id === 'free' || isReady(plan);
            const busy = busyPlanId === plan.id;
            return (
              <div
                key={plan.id}
                className={`flex flex-col rounded-2xl border p-6 ${
                  featured
                    ? 'border-brand-500 bg-brand-500/5 ring-1 ring-brand-500/30'
                    : 'border-gray-800 bg-dark-900/60'
                }`}
              >
                {featured && (
                  <span className="self-start mb-3 px-2.5 py-1 rounded-full bg-brand-500 text-[10px] font-black uppercase tracking-wider">
                    Most popular
                  </span>
                )}
                <h2 className="font-black text-lg">{plan.name}</h2>
                <p className="mt-1 text-xs text-gray-500 leading-relaxed min-h-[2.5rem]">
                  {plan.description}
                </p>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="text-3xl font-black">{plan.contactOnly ? 'Custom pricing' : formatPrice(plan.price)}</span>
                  {!plan.contactOnly && <span className="text-sm text-gray-500">/{plan.interval}</span>}
                </div>
                {!plan.contactOnly && <p className="mt-2 text-xs text-gray-500">
                  {plan.limits.cloudStreamHours > 0
                    ? `${plan.limits.cloudStreamHours} included cloud hours / month · ${plan.limits.storage} GB DVR storage`
                    : `${plan.limits.storage} GB DVR storage · local streaming unlimited`}
                </p>}
                <ul className="mt-6 space-y-2.5 flex-1">
                  {plan.features.map((f) => (
                    <li key={f} className="flex gap-2 text-sm text-gray-300">
                      <Check size={15} className="shrink-0 mt-0.5 text-brand-400" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
                {plan.contactOnly ? (
                  <Link to="/contact" className="mt-6 rounded-xl border border-gray-700 px-4 py-2.5 text-center text-sm font-bold hover:border-gray-500">
                    Contact us
                  </Link>
                ) : <button
                  type="button"
                  disabled={isCurrent || busy || (!ready && plan.id !== currentPlanId)}
                  onClick={() => handleChoose(plan)}
                  className={`mt-6 px-4 py-2.5 rounded-xl font-bold text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                    featured
                      ? 'bg-brand-500 hover:bg-brand-600'
                      : 'border border-gray-700 hover:border-gray-500'
                  }`}
                >
                  {busy ? 'Starting checkout…' : isCurrent ? 'Current plan' : buttonLabel(plan)}
                </button>}
                {!plan.contactOnly && !ready && plan.id !== currentPlanId && (
                  <p className="mt-2 text-center text-xs text-gray-500">
                    Checkout coming soon.
                  </p>
                )}
              </div>
            );
          })}
        </div>

        <p className="mt-8 text-center text-xs text-gray-500 max-w-2xl mx-auto">
          Cloud allowances reset monthly and cover cloud broadcast and cloud recording.
          Prices are launch prices. Downgrades and cancellations take effect through the
          Stripe customer portal, so proration is handled by Stripe.
        </p>
      </div>
    </div>
  );
};

export default PricingPage;
