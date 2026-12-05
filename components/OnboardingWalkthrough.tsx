/**
 * OnboardingWalkthrough — interactive first-broadcast tour (item 25).
 *
 * A small card docked at the bottom of the studio, not a blocking modal:
 * the director can keep working while it is open. Skippable, and resumable
 * — the current step is stored in localStorage, so a reload picks up where
 * the tour left off. Completing or skipping it sets `done` and it never
 * shows again unless replayed from the Dashboard.
 *
 * Steps use the i18n string table; the tour itself is UI chrome, not
 * broadcast behavior, so it never touches studio state.
 */
import React, { useEffect, useState } from 'react';
import { Camera, Check, ChevronLeft, ChevronRight, Clapperboard, Radio, X } from 'lucide-react';
import { t } from '../services/i18n';

export const ONBOARDING_DONE_KEY = 'chatscream.onboarding.done';
export const ONBOARDING_STEP_KEY = 'chatscream.onboarding.step';

export interface OnboardingStep {
  id: string;
  icon: React.ReactNode;
  titleKey: string;
  bodyKey: string;
}

export const ONBOARDING_STEPS: OnboardingStep[] = [
  {
    id: 'camera',
    icon: <Camera size={20} />,
    titleKey: 'onboarding.step.camera',
    bodyKey: 'onboarding.step.camera.body',
  },
  {
    id: 'scene',
    icon: <Clapperboard size={20} />,
    titleKey: 'onboarding.step.scene',
    bodyKey: 'onboarding.step.scene.body',
  },
  {
    id: 'destinations',
    icon: <Radio size={20} />,
    titleKey: 'onboarding.step.destinations',
    bodyKey: 'onboarding.step.destinations.body',
  },
  {
    id: 'golive',
    icon: <Check size={20} />,
    titleKey: 'onboarding.step.golive',
    bodyKey: 'onboarding.step.golive.body',
  },
];

const readDone = (): boolean => {
  try {
    return window.localStorage.getItem(ONBOARDING_DONE_KEY) === '1';
  } catch {
    return false;
  }
};

const readStep = (): number => {
  try {
    const raw = Number(window.localStorage.getItem(ONBOARDING_STEP_KEY) || '0');
    return Number.isFinite(raw) ? Math.min(Math.max(0, raw), ONBOARDING_STEPS.length - 1) : 0;
  } catch {
    return 0;
  }
};

export const markOnboardingDone = (): void => {
  try {
    window.localStorage.setItem(ONBOARDING_DONE_KEY, '1');
    window.localStorage.removeItem(ONBOARDING_STEP_KEY);
  } catch {
    // storage unavailable — the tour just shows again next visit
  }
};

export const resetOnboarding = (): void => {
  try {
    window.localStorage.removeItem(ONBOARDING_DONE_KEY);
    window.localStorage.setItem(ONBOARDING_STEP_KEY, '0');
  } catch {
    // storage unavailable — nothing to reset
  }
};

const OnboardingWalkthrough: React.FC<{ forceShow?: boolean }> = ({ forceShow = false }) => {
  const [visible, setVisible] = useState(() => forceShow || !readDone());
  const [step, setStep] = useState(() => readStep());

  useEffect(() => {
    if (forceShow) {
      setVisible(true);
      setStep(0);
    }
  }, [forceShow]);

  useEffect(() => {
    if (!visible) return;
    try {
      window.localStorage.setItem(ONBOARDING_STEP_KEY, String(step));
    } catch {
      // storage unavailable — resume just restarts at step 0
    }
  }, [step, visible]);

  if (!visible) return null;

  const current = ONBOARDING_STEPS[step];
  const isLast = step === ONBOARDING_STEPS.length - 1;

  const finish = () => {
    markOnboardingDone();
    setVisible(false);
  };

  return (
    <div
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-md bg-dark-800 border border-brand-500/40 rounded-2xl shadow-2xl p-4"
      role="dialog"
      aria-label={t('onboarding.title')}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="p-2 rounded-lg bg-brand-500/20 text-brand-400">{current.icon}</span>
          <div>
            <p className="text-xs text-gray-400">
              {t('onboarding.title')} · {step + 1} of {ONBOARDING_STEPS.length}
            </p>
            <h3 className="font-bold text-white">{t(current.titleKey)}</h3>
          </div>
        </div>
        <button
          onClick={finish}
          className="text-gray-400 hover:text-white p-1"
          aria-label={t('onboarding.skip')}
          title={t('onboarding.skip')}
        >
          <X size={16} />
        </button>
      </div>

      <p className="text-sm text-gray-300 mt-2">{t(current.bodyKey)}</p>

      <div className="flex items-center gap-1.5 mt-3" aria-hidden="true">
        {ONBOARDING_STEPS.map((s, i) => (
          <span
            key={s.id}
            className={`h-1.5 flex-1 rounded-full ${i <= step ? 'bg-brand-500' : 'bg-gray-700'}`}
          />
        ))}
      </div>

      <div className="flex items-center justify-between mt-3">
        <button
          onClick={finish}
          className="text-xs text-gray-400 hover:text-white underline"
        >
          {t('onboarding.skip')}
        </button>
        <div className="flex items-center gap-2">
          {step > 0 && (
            <button
              onClick={() => setStep(step - 1)}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-gray-800 text-gray-300 text-sm hover:text-white"
            >
              <ChevronLeft size={14} /> {t('onboarding.back')}
            </button>
          )}
          <button
            onClick={() => (isLast ? finish() : setStep(step + 1))}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-sm font-bold"
          >
            {isLast ? t('onboarding.finish') : t('onboarding.next')}
            {!isLast && <ChevronRight size={14} />}
          </button>
        </div>
      </div>
    </div>
  );
};

export default OnboardingWalkthrough;
