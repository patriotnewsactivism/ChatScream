/**
 * SubscriptionPage — plan, quotas, upgrade, cancellation, invoices (item 25).
 *
 * Built against the existing billing interfaces only (services/stripe.ts
 * PRICING_PLANS + checkout/portal, server/billing.js). The plan catalog is
 * item 21's; this page is the subscription MANAGEMENT surface and reads
 * usage from GET /api/billing/usage (item-16 metering + planLimits).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ExternalLink, Loader2, Receipt } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  createCheckoutSession,
  createPortalSession,
  getPlanById,
  PRICING_PLANS,
} from '../services/stripe';
import {
  cancelSubscription,
  getBillingUsage,
  listInvoices,
  type BillingUsage,
  type Invoice,
} from '../services/accountApi';
import { t } from '../services/i18n';

const formatMoney = (cents: number, currency = 'usd') =>
  (cents / 100).toLocaleString(undefined, {
    style: 'currency',
    currency: currency.toUpperCase(),
  });

const SubscriptionPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, userProfile, sessionToken } = useAuth();
  const planId = userProfile?.subscription?.plan || 'free';
  const currentPlan = getPlanById(planId);

  const [billing, setBilling] = useState<BillingUsage | null>(null);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [stripeConfigured, setStripeConfigured] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyPlanId, setBusyPlanId] = useState<string | null>(null);
  const [busyPortal, setBusyPortal] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelResult, setCancelResult] = useState('');

  const load = useCallback(async () => {
    if (!sessionToken) return;
    setLoading(true);
    setError('');
    try {
      const [usageResult, invoiceResult] = await Promise.allSettled([
        getBillingUsage(sessionToken),
        listInvoices(sessionToken),
      ]);
      if (usageResult.status === 'fulfilled') setBilling(usageResult.value);
      else throw usageResult.reason;
      if (invoiceResult.status === 'fulfilled') {
        setInvoices(invoiceResult.value.invoices);
        setStripeConfigured(invoiceResult.value.stripeConfigured);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleUpgrade = async (priceId: string, id: string) => {
    if (!sessionToken || !user) return;
    setBusyPlanId(id);
    setError('');
    try {
      const url = await createCheckoutSession(
        priceId,
        user.uid,
        user.email || '',
        `${window.location.origin}/dashboard?checkout=success`,
        `${window.location.origin}/subscription`,
        undefined,
        sessionToken,
      );
      window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
      setBusyPlanId(null);
    }
  };

  const handlePortal = async () => {
    if (!sessionToken) return;
    const customerId = billing?.stripeCustomerId;
    if (!customerId) {
      setError('No billing account yet. Upgrade to a paid plan first.');
      return;
    }
    setBusyPortal(true);
    try {
      const url = await createPortalSession(
        customerId,
        `${window.location.origin}/subscription`,
        sessionToken,
      );
      window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
      setBusyPortal(false);
    }
  };

  const handleCancel = async () => {
    if (!sessionToken) return;
    setBusyPortal(true);
    setError('');
    try {
      const result = await cancelSubscription(sessionToken);
      setCancelResult(
        result.currentPeriodEnd
          ? `Your subscription will not renew. Access continues until ${new Date(result.currentPeriodEnd).toLocaleDateString()}.`
          : 'Your subscription will not renew.',
      );
      setConfirmCancel(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusyPortal(false);
    }
  };

  const usage = billing?.usage;
  const quotas = billing?.quotas;
  const cloudUsed = usage?.cloudHoursUsed ?? 0;
  const cloudIncluded = quotas?.cloudHoursIncluded ?? 0;
  const cloudPct =
    cloudIncluded > 0 ? Math.min(100, Math.round((cloudUsed / cloudIncluded) * 100)) : 0;

  return (
    <div className="min-h-screen bg-dark-950 text-white p-4 md:p-8">
      <div className="max-w-4xl mx-auto space-y-6">
        <button
          onClick={() => navigate('/dashboard')}
          className="inline-flex items-center gap-1.5 text-sm text-gray-400 hover:text-white"
        >
          <ArrowLeft size={14} /> Back to dashboard
        </button>
        <h1 className="text-3xl font-bold">{t('subscription.title')}</h1>
        {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
        {cancelResult && <p className="text-sm text-emerald-400" role="status">{cancelResult}</p>}

        {/* Current plan + quota usage */}
        <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70" aria-labelledby="plan-heading">
          <h2 id="plan-heading" className="font-semibold">
            {t('subscription.currentPlan')}: {currentPlan?.name || planId}
            <span className="text-gray-400 font-normal text-sm">
              {' '}· {billing?.status || userProfile?.subscription?.status || 'active'}
              {billing?.currentPeriodEnd
                ? ` · renews ${new Date(billing.currentPeriodEnd).toLocaleDateString()}`
                : ''}
            </span>
          </h2>
          {loading ? (
            <p className="text-sm text-gray-500 mt-3 flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" /> {t('common.loading')}
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
              <div>
                <p className="text-xs text-gray-400">{t('subscription.quota')} — cloud hours</p>
                <p className="text-lg font-bold">
                  {cloudUsed.toFixed(2)} / {cloudIncluded} h
                </p>
                <div className="h-2 bg-gray-800 rounded-full mt-1" aria-hidden="true">
                  <div
                    className={`h-2 rounded-full ${cloudPct >= 100 ? 'bg-red-500' : 'bg-brand-500'}`}
                    style={{ width: `${cloudPct}%` }}
                  />
                </div>
                {usage && usage.overageHours > 0 && (
                  <p className="text-xs text-yellow-400 mt-1">
                    {usage.overageHours.toFixed(2)} h overage ·{' '}
                    {formatMoney(usage.overageAmountCents)}
                  </p>
                )}
              </div>
              <div>
                <p className="text-xs text-gray-400">Destinations</p>
                <p className="text-lg font-bold">up to {quotas?.maxDestinations ?? '—'}</p>
                <p className="text-xs text-gray-500">simultaneous destinations on this plan</p>
              </div>
              <div>
                <p className="text-xs text-gray-400">Relay this period</p>
                <p className="text-lg font-bold">
                  {usage?.relaySessionsCount ?? 0} broadcasts
                </p>
                <p className="text-xs text-gray-500">
                  {((usage?.relayEgressBytes ?? 0) / 1024 ** 3).toFixed(2)} GB egress · est. $
                  {(usage?.relayEstimatedCostUsd ?? 0).toFixed(2)}
                </p>
              </div>
            </div>
          )}

          <div className="flex gap-2 flex-wrap mt-5">
            <button
              onClick={() => void handlePortal()}
              disabled={busyPortal || !billing?.stripeCustomerId}
              className="px-4 py-2 rounded-lg bg-dark-900 border border-gray-700 hover:border-brand-500 font-semibold text-sm disabled:opacity-50"
            >
              {t('subscription.manage')}
            </button>
            {billing?.stripeSubscriptionId && !confirmCancel && (
              <button
                onClick={() => setConfirmCancel(true)}
                className="px-4 py-2 rounded-lg bg-red-600/20 border border-red-500/40 text-red-300 hover:bg-red-600/30 font-semibold text-sm"
              >
                {t('subscription.cancel')}
              </button>
            )}
          </div>
          {confirmCancel && (
            <div className="mt-4 p-4 rounded-lg border border-red-500/40 bg-red-950/30">
              <p className="text-sm text-red-200">
                Cancel renewal? You keep access until the end of the current period. Nothing
                is deleted.
              </p>
              <div className="flex gap-2 mt-3">
                <button
                  onClick={() => void handleCancel()}
                  disabled={busyPortal}
                  className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 font-semibold text-sm disabled:opacity-50"
                >
                  Yes, cancel renewal
                </button>
                <button
                  onClick={() => setConfirmCancel(false)}
                  className="px-4 py-2 rounded-lg bg-dark-900 border border-gray-700 text-sm"
                >
                  Keep my plan
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Plans */}
        <section aria-labelledby="plans-heading">
          <h2 id="plans-heading" className="font-semibold mb-3">{t('subscription.upgrade')}</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {PRICING_PLANS.map((plan) => {
              const isCurrent = plan.id === planId;
              return (
                <div
                  key={plan.id}
                  className={`p-5 rounded-xl border bg-dark-800/70 ${
                    isCurrent ? 'border-brand-500' : 'border-gray-800'
                  }`}
                >
                  <h3 className="font-bold">
                    {plan.name}
                    {isCurrent && (
                      <span className="ml-2 text-[10px] font-bold uppercase bg-brand-500/20 text-brand-300 px-1.5 py-0.5 rounded">
                        Current
                      </span>
                    )}
                  </h3>
                  <p className="text-sm text-gray-400 mt-1">{plan.description}</p>
                  <p className="text-2xl font-bold mt-2">
                    ${plan.price}
                    <span className="text-sm text-gray-500 font-normal"> / month</span>
                  </p>
                  <ul className="text-xs text-gray-400 mt-3 space-y-1">
                    {plan.features.slice(0, 5).map((feature) => (
                      <li key={feature}>• {feature}</li>
                    ))}
                  </ul>
                  {!isCurrent && plan.price > 0 && (
                    <button
                      onClick={() => void handleUpgrade(plan.stripePriceId, plan.id)}
                      disabled={busyPlanId === plan.id}
                      className="mt-4 w-full px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-500 font-semibold text-sm disabled:opacity-50"
                    >
                      {busyPlanId === plan.id ? 'Opening checkout…' : `Upgrade to ${plan.name}`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Invoices */}
        <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70" aria-labelledby="invoices-heading">
          <h2 id="invoices-heading" className="font-semibold flex items-center gap-2">
            <Receipt size={18} className="text-brand-400" /> {t('subscription.invoices')}
          </h2>
          {loading ? (
            <p className="text-sm text-gray-500 mt-3">{t('common.loading')}</p>
          ) : stripeConfigured === false ? (
            <p className="text-sm text-gray-500 mt-3">
              Billing is not configured on this deployment, so there are no invoices.
            </p>
          ) : invoices.length === 0 ? (
            <p className="text-sm text-gray-500 mt-3">No invoices yet.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {invoices.map((invoice) => (
                <li
                  key={invoice.id}
                  className="flex items-center gap-3 bg-dark-900 border border-gray-800 rounded-lg px-3 py-2 text-sm"
                >
                  <span className="font-mono text-gray-300">{invoice.number || invoice.id}</span>
                  <span className="text-gray-500 text-xs">
                    {invoice.created ? new Date(invoice.created).toLocaleDateString() : ''}
                  </span>
                  <span className="ml-auto font-bold">
                    {formatMoney(invoice.amountPaid || invoice.amountDue, invoice.currency)}
                  </span>
                  <span className="text-xs uppercase text-gray-500">{invoice.status}</span>
                  {invoice.hostedInvoiceUrl && (
                    <a
                      href={invoice.hostedInvoiceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-brand-400 hover:text-brand-300"
                      aria-label={`View invoice ${invoice.number || invoice.id}`}
                    >
                      <ExternalLink size={14} />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
};

export default SubscriptionPage;
