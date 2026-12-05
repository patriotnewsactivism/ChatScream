import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  Calendar,
  Clock,
  Copy,
  ExternalLink,
  Gauge,
  Globe,
  LayoutTemplate,
  Play,
  ShieldCheck,
  Sparkles,
  Wallet2,
  Wand2,
  Loader2,
  Trophy,
  Users,
  FolderOpen,
  Film,
  CalendarClock,
  BarChart3,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { Platform } from '../types';
import { createCheckoutSession, getPlanById, PRICING_PLANS } from '../services/stripe';
import {
  formatCents,
  getConnectStatus,
  listConnectPayouts,
  listScreamTransactions,
  refreshConnectOnboarding,
  refundScreamDonation,
  startConnectOnboarding,
  type ConnectStatusResult,
  type ScreamPayout,
  type ScreamSummary,
  type ScreamTransaction,
} from '../services/screamPayouts';
import BackendStatusCard from '../components/BackendStatusCard';
import { useSceneProjects } from '../hooks/useSceneProjects';
import { resetOnboarding } from '../components/OnboardingWalkthrough';
import { loadLocalOnboarding } from '../services/onboarding';
import LocaleSwitcher from '../components/LocaleSwitcher';
import AuthStatusBanner from '../components/AuthStatusBanner';
import {
  getAnalyticsOverview,
  getLeaderboardStats,
  getSchedules,
  disconnectPlatform,
  AnalyticsOverview,
  LeaderboardStats,
  StreamSchedule,
} from '../services/backend';

const CreatorDashboard: React.FC = () => {
  const navigate = useNavigate();
  const { projects } = useSceneProjects();
  const { userProfile, logout, sessionToken, refreshProfile } = useAuth();
  const [upgrading, setUpgrading] = useState(false);
  const [upgradeError, setUpgradeError] = useState('');
  const [analytics, setAnalytics] = useState<AnalyticsOverview | null>(null);
  const [leaderboardStats, setLeaderboardStats] = useState<LeaderboardStats | null>(null);
  const [schedules, setSchedules] = useState<StreamSchedule[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [checkoutSuccess, setCheckoutSuccess] = useState(false);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [disconnectError, setDisconnectError] = useState('');
  // ── Chat Screamer monetization (item 20) ─────────────────────────────
  const [connectStatus, setConnectStatus] = useState<ConnectStatusResult | null>(null);
  const [connectLoading, setConnectLoading] = useState(false);
  const [connectError, setConnectError] = useState('');
  const [transactions, setTransactions] = useState<ScreamTransaction[]>([]);
  const [screamSummary, setScreamSummary] = useState<ScreamSummary | null>(null);
  const [payouts, setPayouts] = useState<ScreamPayout[]>([]);
  const [monetizationLoading, setMonetizationLoading] = useState(false);
  const [refundingId, setRefundingId] = useState<string | null>(null);
  const [refundError, setRefundError] = useState('');
  const plan = userProfile?.subscription?.plan || 'free';
  const planLabel = getPlanById(plan)?.name || 'Free';
  const referralCode = userProfile?.affiliate?.code || '';
  const screamLink =
    typeof window === 'undefined' || !userProfile?.uid
      ? ''
      : `${window.location.origin}/scream/${encodeURIComponent(userProfile.uid)}${
          userProfile.displayName
            ? `?name=${encodeURIComponent(userProfile.displayName)}`
            : ''
        }`;
  const referralLink =
    typeof window === 'undefined' || !referralCode
      ? ''
      : `${window.location.origin}/signup?ref=${encodeURIComponent(referralCode)}`;
  const canAccessAdmin = userProfile?.role === 'admin';
  const nextPlan = PRICING_PLANS.find((p) => p.price > 0 && p.id !== plan);

  const copyToClipboard = async (text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const fetchData = async () => {
      if (!userProfile?.uid) return;
      setLoadingData(true);

      // Handle checkout success redirect
      const params = new URLSearchParams(window.location.search);
      if (params.get('checkout') === 'success') {
        setCheckoutSuccess(true);
        // Clean URL without reload
        params.delete('checkout');
        const newUrl = `${window.location.pathname}${params.toString() ? '?' + params.toString() : ''}`;
        window.history.replaceState({}, '', newUrl);
        // Refresh profile to pick up new plan status
        await refreshProfile();
        // Auto-dismiss after 8 seconds
        setTimeout(() => setCheckoutSuccess(false), 8000);
      }

      try {
        const [analyticsResult, leaderboardResult, scheduleResult] = await Promise.allSettled([
          getAnalyticsOverview(),
          getLeaderboardStats(userProfile.uid),
          getSchedules(),
        ]);
        if (analyticsResult.status === 'fulfilled') setAnalytics(analyticsResult.value);
        if (leaderboardResult.status === 'fulfilled') setLeaderboardStats(leaderboardResult.value);
        if (scheduleResult.status === 'fulfilled') setSchedules(scheduleResult.value);
      } catch {
        // Silently handle — dashboard shows defaults
      } finally {
        setLoadingData(false);
      }
    };
    fetchData();
  }, [userProfile?.uid]);

  // ── Chat Screamer monetization data ────────────────────────────────────
  useEffect(() => {
    if (!userProfile?.uid || !sessionToken) return;
    const loadMonetization = async () => {
      setMonetizationLoading(true);
      try {
        const [statusResult, ledgerResult] = await Promise.allSettled([
          getConnectStatus(sessionToken),
          listScreamTransactions(sessionToken, 50),
        ]);
        if (statusResult.status === 'fulfilled') {
          setConnectStatus(statusResult.value);
          // Payouts only exist once a Connect account does.
          if (statusResult.value.connected) {
            const payoutsResult = await listConnectPayouts(sessionToken).catch(() => ({
              payouts: [],
            }));
            setPayouts(payoutsResult.payouts);
          }
        }
        if (ledgerResult.status === 'fulfilled') {
          setTransactions(ledgerResult.value.transactions);
          setScreamSummary(ledgerResult.value.summary);
        }
      } catch {
        // Dashboard shows defaults; errors surface on the actions themselves.
      } finally {
        setMonetizationLoading(false);
      }
    };
    loadMonetization();
  }, [userProfile?.uid, sessionToken]);

  const handleConnectOnboarding = async () => {
    if (!sessionToken) return;
    setConnectLoading(true);
    setConnectError('');
    try {
      const base = window.location.origin;
      const result = connectStatus?.connected
        ? await refreshConnectOnboarding(
            sessionToken,
            `${base}/dashboard?connect=done`,
            `${base}/dashboard?connect=refresh`,
          )
        : await startConnectOnboarding(
            sessionToken,
            `${base}/dashboard?connect=done`,
            `${base}/dashboard?connect=refresh`,
          );
      window.location.href = result.url;
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : 'Could not start onboarding.');
      setConnectLoading(false);
    }
  };

  const handleRefund = async (transaction: ScreamTransaction) => {
    if (!sessionToken || refundingId) return;
    const confirmed = window.confirm(
      `Refund ${formatCents(transaction.amountCents - transaction.refundedCents)} to ${transaction.donorName}? The alert will be pulled from the queue if it has not aired.`,
    );
    if (!confirmed) return;
    setRefundingId(transaction.id);
    setRefundError('');
    try {
      const result = await refundScreamDonation(sessionToken, transaction.id);
      setTransactions((prev) =>
        prev.map((t) => (t.id === transaction.id ? result.transaction : t)),
      );
      const ledgerResult = await listScreamTransactions(sessionToken, 50);
      setTransactions(ledgerResult.transactions);
      setScreamSummary(ledgerResult.summary);
    } catch (err) {
      setRefundError(err instanceof Error ? err.message : 'Refund failed.');
    } finally {
      setRefundingId(null);
    }
  };

  const handleUpgrade = async () => {
    if (!nextPlan || !userProfile) return;
    setUpgrading(true);
    setUpgradeError('');
    try {
      const url = await createCheckoutSession(
        nextPlan.stripePriceId,
        userProfile.uid,
        userProfile.email,
        `${window.location.origin}/dashboard?checkout=success`,
        `${window.location.origin}/dashboard`,
        referralCode || undefined,
        sessionToken,
      );
      window.location.href = url;
    } catch (err) {
      setUpgradeError(err instanceof Error ? err.message : 'Could not start checkout.');
      setUpgrading(false);
    }
  };

  const connected = userProfile?.connectedPlatforms || {};
  const destinations = [
    {
      name: 'YouTube',
      platform: Platform.YOUTUBE,
      status: connected.youtube?.channelName
        ? `Connected — ${connected.youtube.channelName}`
        : 'Not connected',
      isConnected: Boolean(connected.youtube),
    },
    {
      name: 'Facebook Live',
      platform: Platform.FACEBOOK,
      status: connected.facebook?.pageName
        ? `Connected — ${connected.facebook.pageName}`
        : 'Not connected',
      isConnected: Boolean(connected.facebook),
    },
    {
      name: 'Twitch',
      platform: Platform.TWITCH,
      status: connected.twitch?.channelName
        ? `Connected — ${connected.twitch.channelName}`
        : 'Not connected',
      isConnected: Boolean(connected.twitch),
    },
  ];

  return (
    <div className="min-h-screen bg-gradient-to-b from-dark-900 via-dark-900 to-black text-white">
      <div className="max-w-6xl mx-auto px-4 py-10 space-y-8">
        <AuthStatusBanner />
        {checkoutSuccess && (
          <div className="p-4 bg-emerald-500/15 border border-emerald-500/30 rounded-xl flex items-center gap-3 animate-fade-in">
            <ShieldCheck size={18} className="text-emerald-400 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-emerald-300">Payment successful!</p>
              <p className="text-xs text-emerald-400/80">
                Your plan has been updated. Enjoy your new features!
              </p>
            </div>
            <button
              onClick={() => setCheckoutSuccess(false)}
              className="ml-auto text-gray-500 hover:text-white shrink-0"
            >
              &times;
            </button>
          </div>
        )}
        <div className="flex items-center justify-end gap-2 flex-wrap">
          {canAccessAdmin && (
            <button
              onClick={() => navigate('/admin')}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-dark-800 border border-gray-700 hover:border-brand-500 font-semibold"
            >
              <ShieldCheck size={16} /> Admin Portal
            </button>
          )}
          <button
            onClick={() => navigate('/studio')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-dark-800 border border-gray-700 hover:border-brand-500 font-semibold"
          >
            <Play size={16} /> Studio
          </button>
          <button
            onClick={async () => {
              try {
                await logout();
              } finally {
                navigate('/');
              }
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 font-semibold"
          >
            Sign Out
          </button>
        </div>

        <div className="flex items-center justify-between flex-wrap gap-4">
          <div>
            <p className="text-sm text-gray-400">Welcome back</p>
            <h1 className="text-3xl font-bold">Creator control center</h1>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => navigate('/studio')}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-500 text-white font-semibold shadow-lg"
            >
              <Play size={16} /> Open Studio
            </button>
            <button
              onClick={() => navigate('/studio#schedule')}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-gray-700 hover:border-brand-500"
            >
              <Calendar size={16} /> Schedule broadcast
            </button>
          </div>
        </div>

        {/* Your work — projects, recordings, schedules, analytics (item 25) */}
        <section aria-labelledby="your-work-heading">
          <h2 id="your-work-heading" className="text-xl font-bold mb-3">Your work</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <button
              onClick={() => navigate('/studio')}
              className="p-5 rounded-2xl border border-gray-800 bg-dark-800/70 text-left hover:border-brand-500"
            >
              <FolderOpen size={20} className="text-brand-400" />
              <p className="font-semibold mt-2">Projects</p>
              <p className="text-sm text-gray-400">
                {projects.length} saved project{projects.length === 1 ? '' : 's'} on this device
              </p>
              {projects.slice(0, 3).map((project) => (
                <p key={project.id} className="text-xs text-gray-500 truncate">
                  {project.name}
                </p>
              ))}
            </button>
            <button
              onClick={() => navigate('/recordings')}
              className="p-5 rounded-2xl border border-gray-800 bg-dark-800/70 text-left hover:border-brand-500"
            >
              <Film size={20} className="text-brand-400" />
              <p className="font-semibold mt-2">Recordings</p>
              <p className="text-sm text-gray-400">Cloud recordings and retention</p>
            </button>
            <div className="p-5 rounded-2xl border border-gray-800 bg-dark-800/70">
              <CalendarClock size={20} className="text-brand-400" />
              <p className="font-semibold mt-2">Schedules</p>
              <p className="text-sm text-gray-400">
                {schedules.length} upcoming broadcast{schedules.length === 1 ? '' : 's'}
              </p>
            </div>
            <div className="p-5 rounded-2xl border border-gray-800 bg-dark-800/70">
              <BarChart3 size={20} className="text-brand-400" />
              <p className="font-semibold mt-2">Analytics</p>
              <p className="text-sm text-gray-400">
                {analytics ? `${analytics.totalStreams} broadcasts recorded` : 'No broadcasts yet'}
              </p>
            </div>
          </div>
        </section>

        {(userProfile?.onboarding?.status !== 'completed' &&
          loadLocalOnboarding()?.status !== 'completed') && (
          <section className="p-4 rounded-xl border border-brand-500/40 bg-brand-500/10 flex flex-wrap items-center gap-3">
            <Sparkles size={18} className="text-brand-400" />
            <p className="text-sm text-gray-200 flex-1 min-w-[220px]">
              Answer a few questions and ChatScream sets up your scenes, destinations,
              and defaults for the kind of show you run.
            </p>
            <button
              onClick={() => navigate('/onboarding')}
              className="px-4 py-2 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-sm font-bold"
            >
              Start guided setup
            </button>
          </section>
        )}

        {/* Account & help nav (item 25) */}
        <nav aria-label="Account and help" className="flex gap-2 flex-wrap items-center">
          {[
            ['/onboarding', 'Guided setup'],
            ['/account', 'Account'],
            ['/subscription', 'Subscription'],
            ['/team', 'Team'],
            ['/privacy', 'Privacy'],
            ['/support', 'Support'],
            ['/docs', 'Help & docs'],
          ].map(([path, label]) => (
            <button
              key={path}
              onClick={() => navigate(path)}
              className="px-3 py-1.5 rounded-lg bg-dark-800 border border-gray-700 hover:border-brand-500 text-sm"
            >
              {label}
            </button>
          ))}
          <button
            onClick={() => {
              resetOnboarding();
              navigate('/studio');
            }}
            className="px-3 py-1.5 rounded-lg bg-dark-800 border border-gray-700 hover:border-brand-500 text-sm"
          >
            Replay studio tour
          </button>
          <span className="ml-auto">
            <LocaleSwitcher />
          </span>
        </nav>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 rounded-xl border border-gray-800 bg-dark-800/70">
            <div className="flex items-center justify-between mb-3">
              <span className="text-sm text-gray-400 flex items-center gap-1.5">
                Cloud VM hours
                <span className="text-[10px] font-bold uppercase tracking-wide bg-cyan-500/20 text-cyan-300 px-1.5 py-0.5 rounded">
                  Coming Soon
                </span>
              </span>
              <Gauge size={16} className="text-brand-400" />
            </div>
            <p className="text-3xl font-bold text-gray-500">Not yet live</p>
            <p className="text-xs text-gray-400">
              Always-on cloud encoding is in active development — your {planLabel} plan will
              include it once it ships.
            </p>
            <p className="text-[11px] text-gray-500 mt-2">
              Planned allotments — Free: 0, $19: 3 hrs, $29: 10 hrs, $59: 50 hrs.
            </p>
          </div>
          <div className="p-4 rounded-xl border border-gray-800 bg-dark-800/70 space-y-2">
            <div className="flex items-center gap-2 text-brand-300">
              <Sparkles size={16} />
              <span className="text-sm font-semibold">Screams received</span>
            </div>
            <p className="text-2xl font-bold">{analytics ? analytics.totalScreams : '—'}</p>
            {analytics && analytics.totalDonations > 0 && (
              <p className="text-xs text-emerald-400">
                ${analytics.totalDonations.toFixed(2)} in donations
              </p>
            )}
            <p className="text-sm text-gray-300">
              Viewers send paid screams that appear on your stream.
            </p>
          </div>
          <div className="p-4 rounded-xl border border-gray-800 bg-dark-800/70 space-y-2">
            <div className="flex items-center gap-2 text-emerald-300">
              <ShieldCheck size={16} />
              <span className="text-sm font-semibold">Payouts & monetization</span>
            </div>
            <p className="text-sm text-gray-300">
              Share your ChatScream link below so viewers can pay to trigger alerts.
            </p>
            <a href="#chatscream-link" className="text-xs text-emerald-300 underline">
              Get your ChatScream link
            </a>
          </div>
        </div>

        <div
          id="chatscream-link"
          className="p-5 border border-gray-800 rounded-xl bg-dark-800/70 space-y-3"
        >
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h2 className="font-semibold">Your ChatScream Link</h2>
              <p className="text-sm text-gray-400">
                Share this with viewers so they can send paid screams straight to your stream.
              </p>
            </div>
            <button
              onClick={() => copyToClipboard(screamLink)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gray-800 border border-gray-700 hover:border-brand-500 text-sm font-semibold disabled:opacity-60"
              disabled={!screamLink}
            >
              <Copy size={16} /> Copy
            </button>
          </div>

          <div className="px-3 py-2 rounded-lg bg-dark-900 border border-gray-700 text-sm text-white break-all">
            {screamLink || 'Generating…'}
          </div>
        </div>

        <div className="p-5 border border-gray-800 rounded-xl bg-dark-800/70 space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h2 className="font-semibold">Affiliate / Referral Link</h2>
              <p className="text-sm text-gray-400">
                Share your link to credit signups back to you.
              </p>
            </div>
            <button
              onClick={() => copyToClipboard(referralLink || referralCode)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gray-800 border border-gray-700 hover:border-brand-500 text-sm font-semibold disabled:opacity-60"
              disabled={!referralCode}
            >
              <Copy size={16} /> Copy
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-1">
              <div className="text-[11px] uppercase font-bold text-gray-400">Code</div>
              <div className="mt-2 px-3 py-2 rounded-lg bg-dark-900 border border-gray-700 text-sm text-white break-all">
                {referralCode || 'Generating…'}
              </div>
            </div>
            <div className="md:col-span-2">
              <div className="text-[11px] uppercase font-bold text-gray-400">Link</div>
              <div className="mt-2 px-3 py-2 rounded-lg bg-dark-900 border border-gray-700 text-sm text-white break-all">
                {referralLink || 'Generating…'}
              </div>
            </div>
          </div>
        </div>

        <BackendStatusCard />

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 space-y-3">
            <div className="p-5 border border-gray-800 rounded-xl bg-dark-800/70">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <Calendar size={16} className="text-brand-400" />
                  <h2 className="font-semibold">Upcoming broadcasts</h2>
                </div>
                <button
                  onClick={() => navigate('/studio#schedule')}
                  className="text-sm text-brand-300 hover:text-brand-200"
                >
                  Create new
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {loadingData ? (
                  <div className="col-span-2 flex items-center justify-center py-4">
                    <Loader2 size={18} className="animate-spin text-gray-500" />
                    <span className="ml-2 text-sm text-gray-500">Loading schedules...</span>
                  </div>
                ) : schedules.length > 0 ? (
                  schedules.map((s) => (
                    <div key={s.id} className="p-3 rounded-lg border border-gray-700 bg-dark-900">
                      <p className="text-sm font-semibold">{s.title}</p>
                      <p className="text-xs text-gray-400">
                        {new Date(s.scheduledAt).toLocaleDateString(undefined, {
                          weekday: 'short',
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </p>
                      <div className="mt-2 flex items-center gap-2 text-xs text-gray-300">
                        <Clock size={14} />{' '}
                        {s.platforms.length > 0 ? s.platforms.join(' + ') : 'No platforms set'}
                        {s.autoStart && <span className="text-brand-400">· Auto-start</span>}
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="p-3 rounded-lg border border-gray-700 bg-dark-900">
                    <p className="text-sm font-semibold">No upcoming broadcasts</p>
                    <p className="text-xs text-gray-400">Schedule your first stream</p>
                    <div className="mt-2 flex items-center gap-2 text-xs text-gray-300">
                      <Wand2 size={14} /> Plan ahead to build your audience
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="p-5 border border-gray-800 rounded-xl bg-dark-800/70">
              <div className="flex items-center gap-2 mb-3">
                <LayoutTemplate size={16} className="text-purple-300" />
                <h2 className="font-semibold">Templates & chat settings</h2>
              </div>
              <p className="text-sm text-gray-300 mb-3">
                Save overlays, chat moderation defaults, and payout routing in one place—just like
                Streamlabs or Streamyard.
              </p>
              <div className="flex flex-wrap gap-2">
                <span className="px-3 py-1 rounded-full text-xs bg-purple-500/15 text-purple-200 border border-purple-500/30">
                  Overlay packs
                </span>
                <span className="px-3 py-1 rounded-full text-xs bg-amber-500/15 text-amber-200 border border-amber-500/30">
                  Auto-moderation
                </span>
                <span className="px-3 py-1 rounded-full text-xs bg-emerald-500/15 text-emerald-200 border border-emerald-500/30">
                  Payout rules
                </span>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <div className="p-5 border border-gray-800 rounded-xl bg-dark-800/70">
              <div className="flex items-center gap-2 mb-2">
                <Globe size={16} className="text-brand-400" />
                <h3 className="font-semibold">Destinations</h3>
              </div>
              <div className="space-y-2">
                {destinations.map((dest) => (
                  <div
                    key={dest.platform}
                    className="p-3 rounded-lg border border-gray-700 bg-dark-900 flex items-center gap-3"
                  >
                    <div
                      className={`w-2 h-2 rounded-full shrink-0 ${dest.isConnected ? 'bg-green-400' : 'bg-gray-600'}`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold">{dest.name}</p>
                      <p className="text-xs text-gray-400 truncate">{dest.status}</p>
                    </div>
                    {dest.isConnected && disconnecting !== dest.platform && (
                      <button
                        onClick={() => setDisconnecting(dest.platform)}
                        className="text-[10px] text-red-400 hover:text-red-300 font-bold uppercase shrink-0"
                      >
                        Disconnect
                      </button>
                    )}
                    {dest.isConnected && disconnecting === dest.platform && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={async () => {
                            setDisconnectError('');
                            try {
                              await disconnectPlatform(dest.platform);
                              await refreshProfile();
                              setDisconnecting(null);
                            } catch (err) {
                              setDisconnectError(
                                err instanceof Error ? err.message : 'Failed to disconnect',
                              );
                              setDisconnecting(null);
                            }
                          }}
                          className="text-[10px] bg-red-600 hover:bg-red-500 text-white font-bold px-2 py-0.5 rounded"
                        >
                          Confirm
                        </button>
                        <button
                          onClick={() => {
                            setDisconnecting(null);
                            setDisconnectError('');
                          }}
                          className="text-[10px] text-gray-400 hover:text-white font-bold px-1"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                {disconnectError && (
                  <div className="p-2 bg-red-900/30 border border-red-500/30 rounded-lg text-xs text-red-400">
                    {disconnectError}
                  </div>
                )}
              </div>
              <button
                onClick={() => navigate('/studio#destinations')}
                className="mt-3 text-sm text-brand-300 hover:text-brand-200 inline-flex items-center gap-1"
              >
                <ExternalLink size={13} /> Manage in Studio
              </button>
            </div>
            <div className="p-5 border border-gray-800 rounded-xl bg-dark-800/70">
              <div className="flex items-center gap-2 mb-2">
                <Users size={16} className="text-emerald-300" />
                <h3 className="font-semibold">Top Donors</h3>
              </div>
              {analytics && analytics.topDonors.length > 0 ? (
                <div className="space-y-1.5">
                  {analytics.topDonors.map((d, i) => (
                    <div key={d.name} className="flex items-center justify-between text-sm">
                      <span className="text-gray-300 truncate max-w-[60%]">
                        {i + 1}. {d.name}
                      </span>
                      <span className="text-emerald-400 font-medium">${d.total.toFixed(2)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-gray-400">
                  No donations yet. Share your stream link to start receiving screams!
                </p>
              )}
            </div>

            <div className="p-5 border border-gray-800 rounded-xl bg-dark-800/70">
              <div className="flex items-center gap-2 mb-2">
                <Wallet2 size={16} className="text-emerald-300" />
                <h3 className="font-semibold">Monetization</h3>
              </div>
              <p className="text-sm text-gray-300">
                Donations pay out to your Stripe account. Connect onboarding takes a few minutes;
                until then donations are collected by the platform and held for you.
              </p>

              {/* Connect onboarding status */}
              <div className="mt-3 space-y-2">
                {monetizationLoading ? (
                  <p className="text-xs text-gray-400 flex items-center gap-2">
                    <Loader2 size={14} className="animate-spin" /> Loading payout status…
                  </p>
                ) : connectStatus?.connected ? (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 text-xs">
                      <ShieldCheck
                        size={14}
                        className={
                          connectStatus.status?.onboardingComplete
                            ? 'text-emerald-400'
                            : 'text-amber-400'
                        }
                      />
                      {connectStatus.status?.onboardingComplete ? (
                        <span className="text-emerald-300">
                          Payouts connected — donations go straight to your Stripe account.
                        </span>
                      ) : (
                        <span className="text-amber-300">
                          Onboarding incomplete — finish the Stripe steps to receive payouts.
                        </span>
                      )}
                    </div>
                    {connectStatus.status &&
                      connectStatus.status.requirementsDue.length > 0 && (
                        <p className="text-xs text-gray-400">
                          Still needed: {connectStatus.status.requirementsDue.join(', ')}
                        </p>
                      )}
                    {!connectStatus.status?.onboardingComplete && (
                      <button
                        onClick={handleConnectOnboarding}
                        disabled={connectLoading}
                        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-60"
                      >
                        {connectLoading ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <ExternalLink size={14} />
                        )}
                        Continue Stripe onboarding
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-gray-400">
                      No payout account yet. Donations are held by the platform until you connect.
                    </p>
                    <button
                      onClick={handleConnectOnboarding}
                      disabled={connectLoading}
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-60"
                    >
                      {connectLoading ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <ExternalLink size={14} />
                      )}
                      Connect Stripe payouts
                    </button>
                  </div>
                )}
                {connectError && <p className="text-xs text-red-400">{connectError}</p>}
              </div>

              {/* Totals */}
              {screamSummary && (
                <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                  <div className="bg-dark-950/60 rounded-lg p-2">
                    <p className="text-sm font-bold text-white">
                      {formatCents(screamSummary.grossCents)}
                    </p>
                    <p className="text-[11px] text-gray-400">Donated</p>
                  </div>
                  <div className="bg-dark-950/60 rounded-lg p-2">
                    <p className="text-sm font-bold text-emerald-300">
                      {formatCents(screamSummary.netCreatorCents)}
                    </p>
                    <p className="text-[11px] text-gray-400">Your share</p>
                  </div>
                  <div className="bg-dark-950/60 rounded-lg p-2">
                    <p className="text-sm font-bold text-white">
                      {formatCents(screamSummary.paidOutCents)}
                    </p>
                    <p className="text-[11px] text-gray-400">Paid out</p>
                  </div>
                </div>
              )}
              {screamSummary && screamSummary.heldCents > 0 && (
                <p className="text-xs text-amber-300 mt-2">
                  {formatCents(screamSummary.heldCents)} held — finish Stripe onboarding to
                  release it to your payouts.
                </p>
              )}

              {/* Transaction history */}
              <div className="mt-4">
                <h4 className="text-xs font-semibold text-gray-300 mb-2">
                  Recent donations {transactions.length > 0 && `(${transactions.length})`}
                </h4>
                {transactions.length === 0 ? (
                  <p className="text-xs text-gray-500">
                    No donations yet. Share your ChatScream link to start receiving screams.
                  </p>
                ) : (
                  <ul className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                    {transactions.map((tx) => (
                      <li
                        key={tx.id}
                        className="flex items-center justify-between gap-2 text-xs bg-dark-950/60 rounded-lg px-2.5 py-2"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-white">{tx.donorName}</span>
                          <span className="text-gray-400"> · {formatCents(tx.amountCents)}</span>
                          {tx.payoutRoute === 'platform_hold' && (
                            <span className="text-amber-300"> · held</span>
                          )}
                          {tx.status !== 'paid' && (
                            <span className="text-red-300"> · {tx.status.replace('_', ' ')}</span>
                          )}
                          <span className="block text-gray-500 truncate">
                            {new Date(tx.createdAt).toLocaleDateString()} · your share{' '}
                            {formatCents(tx.creatorCents)}
                          </span>
                        </div>
                        {tx.status !== 'refunded' && (
                          <button
                            onClick={() => handleRefund(tx)}
                            disabled={refundingId === tx.id}
                            className="shrink-0 px-2 py-1 rounded-md bg-gray-800 hover:bg-gray-700 text-gray-200 font-semibold disabled:opacity-60"
                          >
                            {refundingId === tx.id ? '…' : 'Refund'}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {refundError && <p className="text-xs text-red-400 mt-2">{refundError}</p>}
              </div>

              {/* Payouts */}
              {payouts.length > 0 && (
                <div className="mt-4">
                  <h4 className="text-xs font-semibold text-gray-300 mb-2">Payouts</h4>
                  <ul className="space-y-1.5">
                    {payouts.map((payout) => (
                      <li
                        key={payout.id}
                        className="flex items-center justify-between gap-2 text-xs bg-dark-950/60 rounded-lg px-2.5 py-2"
                      >
                        <span className="font-semibold text-white">
                          {formatCents(payout.amountCents)}
                        </span>
                        <span className="text-gray-400 capitalize">{payout.status}</span>
                        {payout.arrivalDate && (
                          <span className="text-gray-500">
                            {new Date(payout.arrivalDate).toLocaleDateString()}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {leaderboardStats && (
              <div className="p-5 border border-gray-800 rounded-xl bg-dark-800/70">
                <div className="flex items-center gap-2 mb-2">
                  <Trophy size={16} className="text-yellow-400" />
                  <h3 className="font-semibold">Weekly Leaderboard</h3>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-gray-400">Your rank</span>
                    <span className="text-sm font-bold text-white">
                      #{leaderboardStats.rank} of {leaderboardStats.totalEntries}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-gray-400">Screams this week</span>
                    <span className="text-sm font-bold text-brand-300">
                      {leaderboardStats.screams}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-gray-400">Total donated</span>
                    <span className="text-sm font-bold text-emerald-300">
                      ${leaderboardStats.donated.toFixed(2)}
                    </span>
                  </div>
                  {leaderboardStats.previousWins > 0 && (
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-gray-400">Previous wins</span>
                      <span className="text-sm font-bold text-yellow-300">
                        {leaderboardStats.previousWins}x
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {plan === 'free' && nextPlan && (
              <div className="p-5 border border-brand-500/30 rounded-xl bg-brand-500/5">
                <p className="text-xs text-brand-400 font-semibold uppercase tracking-wide mb-1">
                  Upgrade your plan
                </p>
                <p className="text-sm text-gray-300 mb-3">
                  Unlock more destinations and advanced screams with {nextPlan.name}. Cloud
                  streaming is on the roadmap and not yet available.
                </p>
                {upgradeError && <p className="text-xs text-red-400 mb-2">{upgradeError}</p>}
                <button
                  onClick={handleUpgrade}
                  disabled={upgrading}
                  className="w-full py-2.5 rounded-xl bg-gradient-to-r from-brand-600 to-pink-600 hover:from-brand-500 hover:to-pink-500 font-semibold text-white text-sm flex items-center justify-center gap-2 disabled:opacity-60 transition-all"
                >
                  <ArrowUpRight size={15} />
                  {upgrading
                    ? 'Redirecting…'
                    : `Upgrade to ${nextPlan.name} — $${nextPlan.price}/mo`}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default CreatorDashboard;
