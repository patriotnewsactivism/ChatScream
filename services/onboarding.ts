/**
 * Guided onboarding client service.
 *
 * Persistence is two-layer, same contract as the rest of the studio:
 * localStorage is the synchronous resume point, and the user profile
 * (`profile.onboarding`, sanitized server-side by shared/onboarding.js)
 * is the durable copy that survives a new device. Profile sync is
 * best-effort — a failed sync never blocks the studio.
 */
import {
  sanitizeOnboardingRecord,
  starterScenes,
} from '../shared/onboarding.js';
import { updateUserProfile } from './backend';
import { ACTIVE_SCENE_STORAGE_KEY, SCENES_STORAGE_KEY } from '../hooks/useScenes';
import type { Scene } from '../types';

export const GUIDED_ONBOARDING_KEY = 'chatscream.onboarding.guided.v1';

export interface OnboardingAnswers {
  streamType: string | null;
  showName: string;
  platforms: string[];
  audience: string | null;
  guestCount: number | null;
  device: string | null;
  experience: string | null;
  recording: string | null;
  cloud: string | null;
  lowerThirds: string | null;
  brandColor: string | null;
}

export interface OnboardingRecord {
  version: number;
  status: 'in-progress' | 'completed' | 'skipped';
  step: string | null;
  answers: OnboardingAnswers;
  setup: ReturnType<typeof import('../shared/onboarding.js').buildOnboardingSetup>;
  updatedAt: string | null;
  completedAt: string | null;
}

export const emptyAnswers = (): OnboardingAnswers => ({
  streamType: null,
  showName: '',
  platforms: [],
  audience: null,
  guestCount: null,
  device: null,
  experience: null,
  recording: null,
  cloud: null,
  lowerThirds: null,
  brandColor: null,
});

export const loadLocalOnboarding = (): OnboardingRecord | null => {
  try {
    const raw = window.localStorage.getItem(GUIDED_ONBOARDING_KEY);
    if (!raw) return null;
    return sanitizeOnboardingRecord(JSON.parse(raw)) as OnboardingRecord | null;
  } catch {
    return null;
  }
};

export const saveLocalOnboarding = (record: OnboardingRecord): void => {
  try {
    window.localStorage.setItem(GUIDED_ONBOARDING_KEY, JSON.stringify(record));
  } catch {
    // storage unavailable — profile copy is the fallback
  }
};

/**
 * Save locally and sync to the profile. Returns true when the profile
 * write succeeded; false means local-only (offline / API error).
 */
export const saveOnboarding = async (
  uid: string | null | undefined,
  record: OnboardingRecord,
): Promise<boolean> => {
  const clean = sanitizeOnboardingRecord({
    ...record,
    updatedAt: new Date().toISOString(),
  }) as OnboardingRecord;
  saveLocalOnboarding(clean);
  if (!uid) return false;
  try {
    await updateUserProfile(uid, { onboarding: clean } as never);
    return true;
  } catch {
    return false;
  }
};

/**
 * Merge the onboarding starter scenes into the studio scene library.
 * Scenes the user made are kept; previous onboarding scenes (same
 * `onboarding-*` ids) are refreshed. Returns the applied scene names.
 */
export const applyStarterScenes = (answers: OnboardingAnswers): string[] => {
  const starters = starterScenes(answers) as Scene[];
  try {
    const raw = window.localStorage.getItem(SCENES_STORAGE_KEY);
    const existing: Scene[] = raw ? (JSON.parse(raw) as Scene[]) : [];
    const starterIds = new Set(starters.map((s) => s.id));
    const kept = (Array.isArray(existing) ? existing : []).filter(
      (s) => s && typeof s.id === 'string' && !starterIds.has(s.id),
    );
    window.localStorage.setItem(SCENES_STORAGE_KEY, JSON.stringify([...starters, ...kept]));
    const main = starters.find((s) => s.id === 'onboarding-main') || starters[0];
    if (main) window.localStorage.setItem(ACTIVE_SCENE_STORAGE_KEY, main.id);
  } catch {
    // storage unavailable — scenes simply are not pre-seeded
  }
  return starters.map((s) => s.name);
};
