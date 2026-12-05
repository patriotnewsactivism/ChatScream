// Guided onboarding: branching, plan recommendation, starter scenes,
// sanitization, and client persistence (local resume + scene merge).
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildOnboardingSetup,
  onboardingComplete,
  recommendPlan,
  sanitizeOnboardingAnswers,
  sanitizeOnboardingRecord,
  starterScenes,
  visibleQuestions,
} from '../../shared/onboarding.js';
import {
  applyStarterScenes,
  emptyAnswers,
  loadLocalOnboarding,
  saveLocalOnboarding,
  type OnboardingRecord,
} from '../onboarding';
import { SCENES_STORAGE_KEY } from '../../hooks/useScenes';

const newsAnswers = {
  streamType: 'news',
  showName: 'Morning Report',
  platforms: ['youtube', 'facebook', 'rumble'],
  audience: 'guests',
  guestCount: 2,
  device: 'desktop',
  experience: 'some',
  recording: 'both',
  cloud: 'no',
  lowerThirds: 'yes',
  brandColor: 'blue',
};

describe('guided onboarding branching', () => {
  it('asks guest count only for guests/team and lower thirds only for titled formats', () => {
    const soloGaming = visibleQuestions({ streamType: 'gaming', audience: 'solo' }).map((q) => q.id);
    expect(soloGaming).not.toContain('guestCount');
    expect(soloGaming).not.toContain('lowerThirds');
    expect(soloGaming).not.toContain('cloud');
    const newsGuests = visibleQuestions(newsAnswers).map((q) => q.id);
    expect(newsGuests).toContain('guestCount');
    expect(newsGuests).toContain('lowerThirds');
    expect(newsGuests).toContain('cloud');
  });

  it('complete only when visible required questions are answered', () => {
    expect(onboardingComplete(newsAnswers)).toBe(true);
    expect(onboardingComplete({ ...newsAnswers, platforms: [] })).toBe(false);
    expect(onboardingComplete({})).toBe(false);
  });
});

describe('guided onboarding plan recommendation', () => {
  it('solo single destination stays free', () => {
    const rec = recommendPlan({ platforms: ['youtube'], audience: 'solo' });
    expect(rec.planId).toBe('free');
    expect(rec.price).toBe(0);
  });

  it('multistream without guests recommends Creator', () => {
    const rec = recommendPlan({ platforms: ['youtube', 'twitch'], audience: 'solo' });
    expect(rec.planId).toBe('creator');
    expect(rec.price).toBe(9.99);
  });

  it('guests recommend Professional; team + cloud + many destinations Broadcast at 59.99', () => {
    expect(recommendPlan(newsAnswers).planId).toBe('professional');
    const big = recommendPlan({
      platforms: ['youtube', 'facebook', 'twitch', 'tiktok', 'kick', 'rumble'],
      audience: 'team',
      guestCount: 4,
      cloud: 'yes',
    });
    expect(big.planId).toBe('broadcast');
    expect(big.price).toBe(59.99);
  });
});

describe('guided onboarding setup + scenes', () => {
  it('builds destination checklist from the real catalog and defaults from answers', () => {
    const setup = buildOnboardingSetup(newsAnswers);
    expect(setup.destinations.map((d) => d.key)).toEqual(['youtube', 'facebook', 'rumble']);
    expect(setup.destinations[0].setupHint).toContain('Connect the Google account');
    expect(setup.quality).toBe('1080p');
    expect(setup.recordingDefault).toBe(true);
    expect(setup.clipsDefault).toBe(true);
    expect(setup.guestInvites).toBe(true);
    expect(setup.starterSceneNames).toContain('Interview');
  });

  it('starter scenes are namespaced and type-appropriate', () => {
    const scenes = starterScenes(newsAnswers);
    expect(scenes.every((s) => s.id.startsWith('onboarding-'))).toBe(true);
    expect(scenes.map((s) => s.name)).toContain('Host + Guests');
    const gaming = starterScenes({ streamType: 'gaming', audience: 'solo', device: 'desktop' });
    expect(gaming.map((s) => s.name)).toContain('Screen + Cam');
    expect(gaming.map((s) => s.name)).not.toContain('Interview');
  });
});

describe('guided onboarding sanitization', () => {
  it('drops unknown values and rebuilds setup server-side', () => {
    const answers = sanitizeOnboardingAnswers({
      streamType: 'hacking',
      platforms: ['youtube', 'myspace', 'youtube'],
      audience: 'guests',
      guestCount: 99,
      showName: 'x'.repeat(200),
    });
    expect(answers.streamType).toBeNull();
    expect(answers.platforms).toEqual(['youtube']);
    expect(answers.guestCount).toBeNull();
    expect(answers.showName).toHaveLength(80);

    const record = sanitizeOnboardingRecord({
      status: 'completed',
      answers: newsAnswers,
      setup: { recommendedPlan: { planId: 'free', price: 0 } },
      completedAt: '2026-12-05T00:00:00.000Z',
    });
    expect(record.status).toBe('completed');
    // Setup is rebuilt, not trusted from the client.
    expect(record.setup.recommendedPlan.planId).toBe('professional');
    expect(sanitizeOnboardingRecord(null)).toBeNull();
    expect(sanitizeOnboardingRecord('nope')).toBeNull();
  });
});

describe('guided onboarding persistence', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('local record round-trips for resume', () => {
    const record = {
      version: 1,
      status: 'in-progress',
      step: 'platforms',
      answers: { ...emptyAnswers(), streamType: 'news' },
      setup: buildOnboardingSetup({ streamType: 'news' }),
      updatedAt: null,
      completedAt: null,
    } as OnboardingRecord;
    saveLocalOnboarding(record);
    const loaded = loadLocalOnboarding();
    expect(loaded?.status).toBe('in-progress');
    expect(loaded?.answers.streamType).toBe('news');
  });

  it('applying starter scenes keeps user scenes and refreshes onboarding ones', () => {
    window.localStorage.setItem(
      SCENES_STORAGE_KEY,
      JSON.stringify([
        { id: 'my-scene', name: 'Mine', sources: [] },
        { id: 'onboarding-main', name: 'Old Main', sources: [] },
      ]),
    );
    const names = applyStarterScenes({ ...emptyAnswers(), ...newsAnswers });
    const stored = JSON.parse(window.localStorage.getItem(SCENES_STORAGE_KEY) || '[]');
    expect(stored.map((s: { name: string }) => s.name)).toContain('Mine');
    expect(stored.map((s: { name: string }) => s.name)).not.toContain('Old Main');
    expect(names).toContain('Host + Guests');
    expect(window.localStorage.getItem('chatscream.scenes.active.v1')).toBe('onboarding-main');
  });
});
