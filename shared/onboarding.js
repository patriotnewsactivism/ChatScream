/**
 * Guided onboarding logic (pure, shared client/server).
 *
 * One source of truth for the questionnaire Matthew asked for Dec 5, 2026:
 * ask what the user wants, ask the right follow-ups, and customize the
 * account/studio setup from the answers instead of a blank studio.
 *
 * This module is plain ESM with no Node/browser APIs (same pattern as
 * shared/planCatalog.js) so the client page, the profile-write validator
 * on the server, and tests all agree on answer shape, branching, plan
 * recommendation, and starter scenes.
 */
import { PLAN_TIERS } from './planCatalog.js';
import { DESTINATION_DEFINITIONS } from './destinationCatalog.js';

export const ONBOARDING_VERSION = 1;

export const STREAM_TYPES = Object.freeze([
  { id: 'news', label: 'News / commentary', hint: 'Anchors, interviews, rundowns, lower thirds' },
  { id: 'gaming', label: 'Gaming', hint: 'Gameplay with facecam and chat' },
  { id: 'church', label: 'Church / ministry', hint: 'Services, sermons, worship' },
  { id: 'sports', label: 'Sports', hint: 'Games, scoreboards, commentary' },
  { id: 'business', label: 'Business / events', hint: 'Webinars, panels, product demos' },
  { id: 'other', label: 'Something else', hint: 'A flexible general-purpose setup' },
]);

export const DEVICE_TYPES = Object.freeze([
  { id: 'phone', label: 'Phone', hint: 'Broadcast from your phone camera' },
  { id: 'desktop', label: 'Computer', hint: 'Webcam, screen share, OBS-style sources' },
  { id: 'both', label: 'Both', hint: 'Phone cameras plus a computer directing' },
]);

export const EXPERIENCE_LEVELS = Object.freeze([
  { id: 'new', label: 'New to streaming', hint: 'Keep it simple and guided' },
  { id: 'some', label: 'Some experience', hint: 'You have streamed before' },
  { id: 'pro', label: 'Professional', hint: 'Full production controls' },
]);

export const RECORDING_NEEDS = Object.freeze([
  { id: 'none', label: 'Just go live', hint: 'No recording needed' },
  { id: 'record', label: 'Record every show', hint: 'Keep a copy of each broadcast' },
  { id: 'clips', label: 'Clips & highlights', hint: 'Pull short clips after the show' },
  { id: 'both', label: 'Record + clips', hint: 'Full recordings and highlights' },
]);

export const BRAND_COLORS = Object.freeze([
  { id: 'red', label: 'Red', hex: '#dc2626' },
  { id: 'blue', label: 'Blue', hex: '#2563eb' },
  { id: 'green', label: 'Green', hex: '#16a34a' },
  { id: 'purple', label: 'Purple', hex: '#9333ea' },
  { id: 'orange', label: 'Orange', hex: '#ea580c' },
  { id: 'neutral', label: 'Neutral', hex: '#374151' },
]);

const STREAM_TYPE_IDS = new Set(STREAM_TYPES.map((t) => t.id));
const DEVICE_IDS = new Set(DEVICE_TYPES.map((t) => t.id));
const EXPERIENCE_IDS = new Set(EXPERIENCE_LEVELS.map((t) => t.id));
const RECORDING_IDS = new Set(RECORDING_NEEDS.map((t) => t.id));
const COLOR_IDS = new Set(BRAND_COLORS.map((t) => t.id));
const DESTINATION_KEYS = new Set(DESTINATION_DEFINITIONS.map((d) => d.key));

/**
 * Questionnaire steps in order. `when(answers)` is the branching rule:
 * a step only appears when its follow-up applies to earlier answers.
 * `kind`: single | multi | text | summary.
 */
export const ONBOARDING_QUESTIONS = Object.freeze([
  {
    id: 'streamType',
    kind: 'single',
    title: 'What do you stream?',
    body: 'This picks your starter scenes and studio layout.',
    options: STREAM_TYPES,
    when: () => true,
  },
  {
    id: 'showName',
    kind: 'text',
    title: 'What is your show called?',
    body: 'Used for your starter scenes and on-screen titles. You can change it later.',
    placeholder: 'e.g. Morning Report',
    optional: true,
    when: () => true,
  },
  {
    id: 'platforms',
    kind: 'multi',
    title: 'Where do you want to broadcast?',
    body: 'Pick every platform. You will connect each one in the studio — nothing is connected for you here.',
    when: () => true,
  },
  {
    id: 'audience',
    kind: 'single',
    title: 'Who is on camera?',
    body: 'Remote guests join from a link — no app install for them.',
    options: [
      { id: 'solo', label: 'Just me', hint: 'Solo host' },
      { id: 'guests', label: 'Me + remote guests', hint: 'Interviews and co-hosts by invite link' },
      { id: 'team', label: 'A team', hint: 'Multiple people directing/producing' },
    ],
    when: () => true,
  },
  {
    id: 'guestCount',
    kind: 'single',
    title: 'How many guests at once?',
    body: 'This sizes your guest layout and plan recommendation.',
    options: [
      { id: '1', label: '1 guest', hint: 'One-on-one interviews' },
      { id: '2', label: '2 guests', hint: 'Small panel' },
      { id: '4', label: '3–4 guests', hint: 'Full panel' },
    ],
    when: (a) => a.audience === 'guests' || a.audience === 'team',
  },
  {
    id: 'device',
    kind: 'single',
    title: 'What will you broadcast from?',
    body: 'Sets your default quality and layout.',
    options: DEVICE_TYPES,
    when: () => true,
  },
  {
    id: 'experience',
    kind: 'single',
    title: 'How much streaming have you done?',
    body: 'New streamers get a simpler starter layout.',
    options: EXPERIENCE_LEVELS,
    when: () => true,
  },
  {
    id: 'recording',
    kind: 'single',
    title: 'Recording and clips?',
    body: 'Sets up recording defaults for your shows.',
    options: RECORDING_NEEDS,
    when: () => true,
  },
  {
    id: 'cloud',
    kind: 'single',
    title: 'Should shows run without you?',
    body: 'Cloud broadcasts run scheduled shows even when your phone/computer is off.',
    options: [
      { id: 'no', label: 'No — I run every show live', hint: 'Local streaming only' },
      { id: 'yes', label: 'Yes — scheduled/cloud shows', hint: 'Uses included cloud hours' },
    ],
    when: (a) => a.streamType !== 'gaming',
  },
  {
    id: 'lowerThirds',
    kind: 'single',
    title: 'On-screen names and titles?',
    body: 'Lower thirds show who is speaking, headlines, and segment names.',
    options: [
      { id: 'yes', label: 'Yes — names/titles on screen', hint: 'News-style graphics in your starter scenes' },
      { id: 'no', label: 'No — keep it clean', hint: 'No title graphics by default' },
    ],
    when: (a) => ['news', 'church', 'sports', 'business'].includes(a.streamType),
  },
  {
    id: 'brandColor',
    kind: 'single',
    title: 'Pick a brand color',
    body: 'Used for your starter scene titles and accents.',
    options: BRAND_COLORS,
    when: () => true,
  },
]);

export const visibleQuestions = (answers = {}) =>
  ONBOARDING_QUESTIONS.filter((q) => {
    try {
      return q.when(answers || {});
    } catch {
      return false;
    }
  });

const cleanText = (value, max) => String(value || '').trim().slice(0, max);

/**
 * Validate/normalize an answers object from any source (client, profile
 * write, stored JSON). Unknown values are dropped, never trusted.
 */
export const sanitizeOnboardingAnswers = (input) => {
  const raw = input && typeof input === 'object' ? input : {};
  const platforms = Array.isArray(raw.platforms)
    ? [...new Set(raw.platforms.filter((p) => DESTINATION_KEYS.has(p)))].slice(0, 10)
    : [];
  const guestCount = [1, 2, 4].includes(Number(raw.guestCount)) ? Number(raw.guestCount) : null;
  return {
    streamType: STREAM_TYPE_IDS.has(raw.streamType) ? raw.streamType : null,
    showName: cleanText(raw.showName, 80),
    platforms,
    audience: ['solo', 'guests', 'team'].includes(raw.audience) ? raw.audience : null,
    guestCount,
    device: DEVICE_IDS.has(raw.device) ? raw.device : null,
    experience: EXPERIENCE_IDS.has(raw.experience) ? raw.experience : null,
    recording: RECORDING_IDS.has(raw.recording) ? raw.recording : null,
    cloud: raw.cloud === 'yes' || raw.cloud === true ? 'yes' : raw.cloud === 'no' ? 'no' : null,
    lowerThirds:
      raw.lowerThirds === 'yes' || raw.lowerThirds === true
        ? 'yes'
        : raw.lowerThirds === 'no'
          ? 'no'
          : null,
    brandColor: COLOR_IDS.has(raw.brandColor) ? raw.brandColor : null,
  };
};

/**
 * Stored onboarding record on the user profile:
 * { version, status: 'in-progress'|'completed'|'skipped', step, answers,
 *   setup, updatedAt, completedAt }
 */
export const sanitizeOnboardingRecord = (input) => {
  if (!input || typeof input !== 'object') return null;
  const status = ['in-progress', 'completed', 'skipped'].includes(input.status)
    ? input.status
    : 'in-progress';
  const answers = sanitizeOnboardingAnswers(input.answers);
  const setup = buildOnboardingSetup(answers);
  return {
    version: ONBOARDING_VERSION,
    status,
    step: cleanText(input.step, 40) || null,
    answers,
    setup,
    updatedAt: cleanText(input.updatedAt, 40) || null,
    completedAt: status === 'completed' ? cleanText(input.completedAt, 40) || null : null,
  };
};

/**
 * Cheapest purchasable plan whose limits cover the answers.
 * Returns { planId, planName, price, reasons[] } from shared/planCatalog.
 */
export const recommendPlan = (rawAnswers) => {
  const a = sanitizeOnboardingAnswers(rawAnswers);
  const destinations = Math.max(1, a.platforms.length);
  const remoteCameras = a.audience === 'solo' ? 0 : a.guestCount || 1;
  const teamSeats = a.audience === 'team' ? 2 : 1;
  const cloudHours = a.cloud === 'yes' ? 1 : 0;
  const reasons = [];
  if (destinations > 1) reasons.push(`${destinations} simultaneous destinations`);
  if (remoteCameras > 0) reasons.push(`${remoteCameras} remote guest camera${remoteCameras > 1 ? 's' : ''}`);
  if (teamSeats > 1) reasons.push('team directing seats');
  if (cloudHours > 0) reasons.push('scheduled cloud broadcasts');
  if (a.recording === 'record' || a.recording === 'both') reasons.push('recording every show');

  const tiers = PLAN_TIERS.filter((t) => t.purchasable && !t.legacy);
  const fits = (tier) =>
    tier.limits.destinations >= destinations &&
    tier.limits.remoteCameras >= remoteCameras &&
    tier.limits.teamSeats >= teamSeats &&
    tier.limits.cloudHours >= cloudHours;
  const tier = tiers.find(fits) || tiers[tiers.length - 1];
  return {
    planId: tier.id,
    planName: tier.name,
    price: tier.price,
    reasons: reasons.length ? reasons : ['single destination, solo local streaming'],
  };
};

const src = (id, type, extra = {}) => ({
  id,
  type,
  x: 0,
  y: 0,
  width: 1280,
  height: 720,
  zIndex: 1,
  opacity: 1,
  isVisible: true,
  ...extra,
});

const scene = (id, name, sources, description) => ({
  id: `onboarding-${id}`,
  name,
  description,
  transition: { type: 'fade', duration: 400, easing: 'ease-in-out' },
  sources,
});

/**
 * Starter scenes for the answers. Ids are namespaced `onboarding-*` so
 * applying them never collides with scenes the user already made; the
 * client merges by id (re-running onboarding refreshes these, keeps the
 * user's own scenes).
 */
export const starterScenes = (rawAnswers) => {
  const a = sanitizeOnboardingAnswers(rawAnswers);
  const show = a.showName || 'My Show';
  const guests = a.audience !== 'solo' && a.audience !== null;
  const scenes = [
    scene('starting-soon', 'Starting Soon', [
      src('title', 'text', { name: show, x: 340, y: 300, width: 600, height: 90, zIndex: 2 }),
    ], `${show} — starting soon`),
    scene('main', guests ? 'Host + Guests' : 'Main Camera', [
      src('cam-1', 'camera', guests ? { x: 40, y: 90, width: 760, height: 540 } : {}),
      ...(guests
        ? [src('guest-1', 'guest', { name: 'Guest', x: 830, y: 90, width: 410, height: 540, zIndex: 2 })]
        : []),
      ...(a.lowerThirds === 'yes'
        ? [src('lower-third', 'text', { name: show, x: 60, y: 600, width: 620, height: 64, zIndex: 3 })]
        : []),
    ], 'Main broadcast scene from onboarding'),
  ];
  if (a.streamType === 'gaming' || a.device === 'desktop') {
    scenes.push(
      scene('screen-cam', 'Screen + Cam', [
        src('screen-1', 'screen'),
        src('cam-1', 'camera', { x: 960, y: 500, width: 280, height: 190, zIndex: 2 }),
      ], 'Screen share with facecam'),
    );
  }
  if (a.streamType === 'news' || a.streamType === 'business') {
    scenes.push(
      scene('interview', 'Interview', [
        src('cam-1', 'camera', { x: 40, y: 110, width: 590, height: 470 }),
        src('guest-1', 'guest', { name: 'Guest', x: 650, y: 110, width: 590, height: 470, zIndex: 2 }),
        src('lower-third', 'text', { name: show, x: 60, y: 610, width: 620, height: 56, zIndex: 3 }),
      ], 'Two-box interview layout'),
    );
  }
  if (a.streamType === 'church' || a.streamType === 'sports') {
    scenes.push(
      scene('wide', a.streamType === 'church' ? 'Wide / Stage' : 'Wide / Field', [
        src('cam-1', 'camera'),
        src('lower-third', 'text', { name: show, x: 60, y: 610, width: 620, height: 56, zIndex: 2 }),
      ], 'Wide shot with title'),
    );
  }
  scenes.push(
    scene('brb', 'Be Right Back', [
      src('title', 'text', { name: 'Be Right Back', x: 440, y: 310, width: 400, height: 80, zIndex: 2 }),
    ], 'Break scene'),
  );
  return scenes;
};

/**
 * The customization summary applied from answers: defaults, destination
 * checklist (real catalog entries; connecting happens in the studio),
 * starter scene names, and the plan recommendation.
 */
export const buildOnboardingSetup = (rawAnswers) => {
  const a = sanitizeOnboardingAnswers(rawAnswers);
  const destinations = a.platforms
    .map((key) => DESTINATION_DEFINITIONS.find((d) => d.key === key))
    .filter(Boolean)
    .map((d) => ({
      key: d.key,
      label: d.label,
      auth: d.auth,
      setupHint: d.setupHint,
      requiresApproval: d.requiresApproval,
    }));
  return {
    quality: a.device === 'phone' ? '720p' : '1080p',
    layout: a.device === 'phone' ? 'director-mobile' : 'studio-desktop',
    recordingDefault: a.recording === 'record' || a.recording === 'both',
    clipsDefault: a.recording === 'clips' || a.recording === 'both',
    guestInvites: a.audience === 'guests' || a.audience === 'team',
    lowerThirds: a.lowerThirds === 'yes',
    brandColor: a.brandColor,
    showName: a.showName,
    destinations,
    starterSceneNames: starterScenes(a).map((s) => s.name),
    recommendedPlan: recommendPlan(a),
  };
};

/** True when every visible required question has an answer. */
export const onboardingComplete = (rawAnswers) => {
  const a = sanitizeOnboardingAnswers(rawAnswers);
  return visibleQuestions(a).every((q) => {
    if (q.optional) return true;
    const value = a[q.id];
    if (q.kind === 'multi') return Array.isArray(value) && value.length > 0;
    return value !== null && value !== undefined && value !== '';
  });
};
