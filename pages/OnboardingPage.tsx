/**
 * OnboardingPage — guided setup questionnaire.
 *
 * Asks what the user wants, branches follow-ups from the answers
 * (shared/onboarding.js), then applies the customization: starter
 * scenes merged into the studio library, destination connect checklist
 * (connecting itself happens in the studio's real DestinationManager),
 * defaults, and a plan recommendation from the shared catalog.
 *
 * Never blocks the studio: Skip is always available, progress is saved
 * (local + profile) so it can be resumed, and existing users reach it
 * from the dashboard/account nav.
 */
import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Radio, Sparkles } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  buildOnboardingSetup,
  sanitizeOnboardingAnswers,
  visibleQuestions,
} from '../shared/onboarding.js';
import { DESTINATION_DEFINITIONS } from '../shared/destinationCatalog.js';
import {
  applyStarterScenes,
  emptyAnswers,
  loadLocalOnboarding,
  saveOnboarding,
  type OnboardingAnswers,
  type OnboardingRecord,
} from '../services/onboarding';
import { markOnboardingDone } from '../components/OnboardingWalkthrough';

const PLATFORM_OPTIONS = DESTINATION_DEFINITIONS.filter((d) => d.key !== 'srt');

const OnboardingPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, userProfile, refreshProfile } = useAuth();

  const initial = useMemo<OnboardingRecord | null>(() => {
    const fromProfile = userProfile?.onboarding as OnboardingRecord | null | undefined;
    return fromProfile || loadLocalOnboarding();
    // Seed once on mount; profile refreshes must not reset answers mid-flow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [answers, setAnswers] = useState<OnboardingAnswers>(() =>
    initial?.answers ? sanitizeOnboardingAnswers(initial.answers) : emptyAnswers(),
  );
  const [stepIndex, setStepIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const [appliedScenes, setAppliedScenes] = useState<string[] | null>(null);

  const questions = visibleQuestions(answers);
  const isSummary = stepIndex >= questions.length;
  const question = isSummary ? null : questions[Math.min(stepIndex, questions.length - 1)];
  const setup = useMemo(() => buildOnboardingSetup(answers), [answers]);

  const persist = async (status: OnboardingRecord['status'], step: string | null) => {
    const record: OnboardingRecord = {
      version: 1,
      status,
      step,
      answers: sanitizeOnboardingAnswers(answers),
      setup,
      updatedAt: new Date().toISOString(),
      completedAt: status === 'completed' ? new Date().toISOString() : null,
    };
    setSaving(true);
    try {
      await saveOnboarding(user?.uid, record);
      if (status !== 'in-progress') await refreshProfile().catch(() => undefined);
    } finally {
      setSaving(false);
    }
  };

  const setAnswer = (id: string, value: unknown) => {
    setAnswers((prev) => {
      const next = { ...prev, [id]: id === 'guestCount' ? Number(value) : value };
      return sanitizeOnboardingAnswers(next);
    });
  };

  const togglePlatform = (key: string) => {
    setAnswers((prev) => {
      const has = prev.platforms.includes(key);
      return sanitizeOnboardingAnswers({
        ...prev,
        platforms: has ? prev.platforms.filter((p) => p !== key) : [...prev.platforms, key],
      });
    });
  };

  const canContinue = () => {
    if (!question) return true;
    if (question.optional) return true;
    const value = (answers as unknown as Record<string, unknown>)[question.id];
    if (question.kind === 'multi') return Array.isArray(value) && value.length > 0;
    return value !== null && value !== undefined && value !== '';
  };

  const next = async () => {
    const nextIndex = stepIndex + 1;
    await persist('in-progress', questions[nextIndex]?.id || 'summary');
    setStepIndex(nextIndex);
  };

  const skip = async () => {
    await persist('skipped', question?.id || null);
    navigate('/dashboard');
  };

  const finish = async () => {
    const names = applyStarterScenes(answers);
    setAppliedScenes(names);
    markOnboardingDone();
    await persist('completed', null);
  };

  const progress = isSummary ? 100 : Math.round((stepIndex / Math.max(1, questions.length)) * 100);

  return (
    <main className="min-h-screen bg-dark-900 text-white px-4 py-8">
      <div className="max-w-2xl mx-auto">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-gray-400 flex items-center gap-2">
            <Sparkles size={16} className="text-brand-400" />
            Set up your studio
          </p>
          {!isSummary && (
            <button onClick={skip} className="text-sm text-gray-400 hover:text-white underline">
              Skip for now
            </button>
          )}
        </div>

        <div
          className="h-1.5 bg-gray-800 rounded-full mt-4"
          role="progressbar"
          aria-valuenow={progress}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Onboarding progress"
        >
          <div className="h-1.5 bg-brand-500 rounded-full transition-all" style={{ width: `${progress}%` }} />
        </div>

        {question && (
          <fieldset className="mt-8">
            <legend className="text-2xl font-bold">{question.title}</legend>
            <p className="text-sm text-gray-400 mt-2">{question.body}</p>

            {question.kind === 'text' && (
              <input
                type="text"
                value={answers.showName}
                maxLength={80}
                placeholder={question.placeholder}
                onChange={(e) => setAnswer('showName', e.target.value)}
                className="mt-6 w-full rounded-xl bg-dark-800 border border-gray-700 focus:border-brand-500 px-4 py-3 text-white"
                aria-label={question.title}
              />
            )}

            {question.kind === 'single' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-6">
                {(question.options || []).map((option) => {
                  const selected = String((answers as unknown as Record<string, unknown>)[question.id] ?? '') === option.id;
                  return (
                    <label
                      key={option.id}
                      className={`block rounded-xl border p-4 cursor-pointer ${
                        selected
                          ? 'border-brand-500 bg-brand-500/10'
                          : 'border-gray-700 bg-dark-800 hover:border-gray-500'
                      }`}
                    >
                      <input
                        type="radio"
                        name={question.id}
                        value={option.id}
                        checked={selected}
                        onChange={() => setAnswer(question.id, option.id)}
                        className="sr-only"
                      />
                      <span className="font-semibold flex items-center gap-2">
                        {'hex' in option && option.hex && (
                          <span
                            className="inline-block w-4 h-4 rounded-full border border-white/30"
                            style={{ backgroundColor: (option as { hex?: string }).hex }}
                            aria-hidden="true"
                          />
                        )}
                        {option.label}
                        {selected && <Check size={16} className="text-brand-400" />}
                      </span>
                      {'hint' in option && option.hint && <span className="block text-xs text-gray-400 mt-1">{option.hint}</span>}
                    </label>
                  );
                })}
              </div>
            )}

            {question.kind === 'multi' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-6">
                {PLATFORM_OPTIONS.map((dest) => {
                  const selected = answers.platforms.includes(dest.key);
                  return (
                    <label
                      key={dest.key}
                      className={`block rounded-xl border p-4 cursor-pointer ${
                        selected
                          ? 'border-brand-500 bg-brand-500/10'
                          : 'border-gray-700 bg-dark-800 hover:border-gray-500'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => togglePlatform(dest.key)}
                        className="sr-only"
                      />
                      <span className="font-semibold flex items-center gap-2">
                        <Radio size={16} className="text-brand-400" />
                        {dest.label}
                        {selected && <Check size={16} className="text-brand-400" />}
                      </span>
                      <span className="block text-xs text-gray-400 mt-1">
                        {dest.auth === 'oauth' ? 'Connect with OAuth in the studio' : 'Stream key in the studio'}
                        {dest.requiresApproval ? ' · platform approval may apply' : ''}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </fieldset>
        )}

        {isSummary && (
          <section className="mt-8" aria-label="Your setup">
            <h1 className="text-2xl font-bold">Your studio, set up for you</h1>
            <div className="mt-6 space-y-4">
              <div className="rounded-xl border border-gray-800 bg-dark-800/70 p-4">
                <h2 className="font-semibold">Starter scenes</h2>
                <p className="text-sm text-gray-300 mt-1">{setup.starterSceneNames.join(' · ')}</p>
                {appliedScenes && (
                  <p className="text-sm text-emerald-300 mt-2">
                    Added to your studio: {appliedScenes.join(', ')}. Your own scenes were kept.
                  </p>
                )}
              </div>
              <div className="rounded-xl border border-gray-800 bg-dark-800/70 p-4">
                <h2 className="font-semibold">Defaults</h2>
                <ul className="text-sm text-gray-300 mt-1 space-y-1">
                  <li>Quality: {setup.quality} · Layout: {setup.layout === 'director-mobile' ? 'mobile director' : 'desktop studio'}</li>
                  <li>Recording: {setup.recordingDefault ? 'on by default' : 'off'} · Clips: {setup.clipsDefault ? 'enabled' : 'off'}</li>
                  {setup.guestInvites && <li>Guest invites: ready — send invite links from the studio</li>}
                  {setup.lowerThirds && <li>Lower thirds: included in starter scenes</li>}
                </ul>
              </div>
              <div className="rounded-xl border border-gray-800 bg-dark-800/70 p-4">
                <h2 className="font-semibold">Connect your destinations</h2>
                {setup.destinations.length === 0 ? (
                  <p className="text-sm text-gray-300 mt-1">No platforms picked — add them anytime in the studio.</p>
                ) : (
                  <ul className="text-sm text-gray-300 mt-1 space-y-2">
                    {setup.destinations.map((d) => (
                      <li key={d.key}>
                        <span className="font-semibold text-white">{d.label}</span> — {d.setupHint}
                      </li>
                    ))}
                  </ul>
                )}
                <button
                  onClick={() => navigate('/studio')}
                  className="mt-3 px-4 py-2 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-sm font-bold"
                >
                  Connect in the studio
                </button>
              </div>
              <div className="rounded-xl border border-brand-500/40 bg-dark-800/70 p-4">
                <h2 className="font-semibold">
                  Recommended plan: {setup.recommendedPlan.planName}
                  {setup.recommendedPlan.price > 0 ? ` — $${setup.recommendedPlan.price.toFixed(2)}/mo` : ' — free'}
                </h2>
                <p className="text-sm text-gray-300 mt-1">
                  Based on {setup.recommendedPlan.reasons.join(', ')}.
                </p>
                <Link to="/pricing" className="text-sm text-brand-400 underline mt-2 inline-block">
                  Compare plans
                </Link>
              </div>
            </div>
          </section>
        )}

        <div className="flex items-center justify-between mt-8">
          {stepIndex > 0 && !appliedScenes ? (
            <button
              onClick={() => setStepIndex(stepIndex - 1)}
              className="flex items-center gap-1 px-4 py-2 rounded-lg bg-gray-800 text-gray-200 text-sm"
            >
              <ArrowLeft size={14} /> Back
            </button>
          ) : (
            <span />
          )}
          {!isSummary && (
            <button
              onClick={next}
              disabled={!canContinue() || saving}
              className="flex items-center gap-1 px-5 py-2.5 rounded-lg bg-brand-500 hover:bg-brand-600 disabled:opacity-40 text-white text-sm font-bold"
            >
              Continue <ArrowRight size={14} />
            </button>
          )}
          {isSummary && !appliedScenes && (
            <button
              onClick={finish}
              disabled={saving}
              className="flex items-center gap-1 px-5 py-2.5 rounded-lg bg-brand-500 hover:bg-brand-600 disabled:opacity-40 text-white text-sm font-bold"
            >
              <Check size={14} /> Apply my setup
            </button>
          )}
          {isSummary && appliedScenes && (
            <button
              onClick={() => navigate('/studio')}
              className="flex items-center gap-1 px-5 py-2.5 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-sm font-bold"
            >
              Open studio <ArrowRight size={14} />
            </button>
          )}
        </div>
      </div>
    </main>
  );
};

export default OnboardingPage;
