import { describe, it, expect, vi } from 'vitest';
import { AIProducerEngine, type AIProducerInputs } from '../engine';
import { defaultAIProducerSettings } from '../settings';
import { MockAIProducerProvider, NoAIProducerProvider } from '../providers';
import { createDefaultNewsRundown } from '../../rundown';
import type { Scene } from '../../../types';
import type { AIProducerSettings } from '../types';

const scene = (id: string, name: string, deviceIds: string[] = []): Scene =>
  ({
    id,
    name,
    transition: { type: 'cut', duration: 0, easing: 'linear' },
    sources: deviceIds.map((deviceId, i) => ({
      id: `src-${id}-${i}`,
      type: 'camera',
      deviceId,
      x: 0,
      y: 0,
      width: 1280,
      height: 720,
      zIndex: 1,
      opacity: 1,
      isVisible: true,
    })),
    createdAt: '',
    updatedAt: '',
  }) as Scene;

const baseInputs = (overrides: Partial<AIProducerInputs> = {}): AIProducerInputs => ({
  isLive: true,
  scenes: [
    scene('camera-only', 'Camera Only', ['host-mic']),
    scene('guest-cam', 'Guest Cam', ['guest-1']),
  ],
  activeSceneId: 'camera-only',
  activeSpeakers: [],
  secondsSinceCut: 0,
  audioLevels: { mic: 0.5, screen: 0, music: 0.4, video: 0, master: 0.6 },
  chatMessages: [],
  rundown: null,
  captionActive: true,
  captionText: 'hello',
  secondsSinceCaption: 1,
  ...overrides,
});

/** Settings with the given capabilities granted the given permissions. */
const settingsWith = (
  grants: Partial<Record<string, string[]>>,
  extra: Partial<AIProducerSettings> = {},
): AIProducerSettings => {
  const settings = defaultAIProducerSettings();
  for (const [capability, permissions] of Object.entries(grants)) {
    settings.capabilities[capability as keyof typeof settings.capabilities] = {
      enabled: true,
      permissions: permissions as never,
      autoExecute: false,
    };
  }
  return { ...settings, ...extra };
};

describe('AIProducerEngine — permission model', () => {
  it('sensitive actions never execute without a queued manual approval', () => {
    const switchScene = vi.fn(() => true);
    const engine = new AIProducerEngine({
      settings: settingsWith({ director: ['suggest', 'on-air'] }),
      executors: { 'director.switch-scene': switchScene },
      persistSettings: false,
    });
    const created = engine.evaluate(
      baseInputs({ activeSpeakers: ['guest-1'], secondsSinceCut: 10 }),
    );
    expect(created).toHaveLength(1);
    const suggestion = created[0];
    expect(suggestion.actionId).toBe('director.switch-scene');
    expect(suggestion.requiresApproval).toBe(true);
    // Not executed yet: only queued.
    expect(switchScene).not.toHaveBeenCalled();
    expect(engine.getPendingApprovals()).toHaveLength(1);
    expect(engine.getPendingApprovals()[0].suggestionId).toBe(suggestion.id);

    // Approve from the queue: executes exactly once.
    expect(engine.approveQueued(engine.getPendingApprovals()[0].id)).toBe(true);
    expect(switchScene).toHaveBeenCalledTimes(1);
    expect(switchScene).toHaveBeenCalledWith({ sceneId: 'guest-cam', speaker: 'guest-1' });
    expect(engine.getSuggestions()[0].status).toBe('executed');
    // A second approval is refused: one-shot.
    expect(engine.approve(suggestion.id)).toBe(false);
    expect(switchScene).toHaveBeenCalledTimes(1);
  });

  it('a sensitive suggestion is not even proposed without the on-air permission', () => {
    const engine = new AIProducerEngine({
      settings: settingsWith({ director: ['suggest'] }),
      executors: { 'director.switch-scene': () => true },
      persistSettings: false,
    });
    const created = engine.evaluate(
      baseInputs({ activeSpeakers: ['guest-1'], secondsSinceCut: 10 }),
    );
    expect(created).toHaveLength(0);
    expect(engine.getPendingApprovals()).toHaveLength(0);
  });

  it('rejecting a queued item never executes it', () => {
    const switchScene = vi.fn(() => true);
    const engine = new AIProducerEngine({
      settings: settingsWith({ director: ['suggest', 'on-air'] }),
      executors: { 'director.switch-scene': switchScene },
      persistSettings: false,
    });
    const [suggestion] = engine.evaluate(
      baseInputs({ activeSpeakers: ['guest-1'], secondsSinceCut: 10 }),
    );
    expect(engine.reject(suggestion.id)).toBe(true);
    expect(switchScene).not.toHaveBeenCalled();
    expect(engine.getPendingApprovals()).toHaveLength(0);
    expect(engine.getSuggestions()[0].status).toBe('rejected');
  });

  it('an expired approval cannot execute the action', () => {
    let now = 1_000_000;
    const switchScene = vi.fn(() => true);
    const engine = new AIProducerEngine({
      settings: settingsWith({ director: ['suggest', 'on-air'] }),
      executors: { 'director.switch-scene': switchScene },
      persistSettings: false,
      now: () => now,
      approvalTtlMs: 60_000,
    });
    const [suggestion] = engine.evaluate(
      baseInputs({ activeSpeakers: ['guest-1'], secondsSinceCut: 10 }),
    );
    const approvalId = engine.getPendingApprovals()[0].id;
    now += 120_000; // past the TTL
    expect(engine.approve(suggestion.id)).toBe(false);
    expect(engine.approveQueued(approvalId)).toBe(false);
    expect(switchScene).not.toHaveBeenCalled();
  });

  it('non-sensitive actions auto-execute only with act permission and autoExecute on', () => {
    const hideMessage = vi.fn(() => true);
    const settings = settingsWith({ moderator: ['suggest', 'act'] });
    settings.capabilities.moderator.autoExecute = true;
    const engine = new AIProducerEngine({
      settings,
      executors: { 'moderator.hide-message': hideMessage },
      persistSettings: false,
    });
    const created = engine.evaluate(
      baseInputs({
        chatMessages: [
          {
            id: 'm1',
            platform: 'youtube',
            displayName: 'troll',
            content: 'kys please',
            createdAt: new Date(),
          } as never,
        ],
      }),
    );
    // flag (observe) stays pending; hide auto-executes.
    const hide = created.find((s) => s.actionId === 'moderator.hide-message');
    expect(hide?.status).toBe('executed');
    expect(hideMessage).toHaveBeenCalledTimes(1);
  });

  it('non-sensitive actions wait as suggestions when autoExecute is off', () => {
    const hideMessage = vi.fn(() => true);
    const engine = new AIProducerEngine({
      settings: settingsWith({ moderator: ['suggest', 'act'] }),
      executors: { 'moderator.hide-message': hideMessage },
      persistSettings: false,
    });
    const created = engine.evaluate(
      baseInputs({
        chatMessages: [
          {
            id: 'm1',
            platform: 'youtube',
            displayName: 'troll',
            content: 'kys please',
            createdAt: new Date(),
          } as never,
        ],
      }),
    );
    const hide = created.find((s) => s.actionId === 'moderator.hide-message');
    expect(hide?.status).toBe('pending');
    expect(hideMessage).not.toHaveBeenCalled();
    // Manual approve runs it.
    expect(engine.approve(hide!.id)).toBe(true);
    expect(hideMessage).toHaveBeenCalledTimes(1);
  });

  it('a disabled capability produces no suggestions', () => {
    const settings = settingsWith({ director: ['suggest', 'on-air'] });
    settings.capabilities.director.enabled = false;
    const engine = new AIProducerEngine({ settings, persistSettings: false });
    expect(
      engine.evaluate(baseInputs({ activeSpeakers: ['guest-1'], secondsSinceCut: 10 })),
    ).toHaveLength(0);
  });

  it('deduplicates repeat suggestions inside the cooldown window', () => {
    let now = 1_000_000;
    const engine = new AIProducerEngine({
      settings: settingsWith({ director: ['suggest', 'on-air'] }),
      persistSettings: false,
      now: () => now,
    });
    const inputs = baseInputs({ activeSpeakers: ['guest-1'], secondsSinceCut: 10 });
    expect(engine.evaluate(inputs)).toHaveLength(1);
    expect(engine.evaluate(inputs)).toHaveLength(0);
    now += 31_000; // past the 30s default cooldown
    expect(engine.evaluate(inputs)).toHaveLength(1);
  });

  it('marks a suggestion failed when no executor is wired', () => {
    const engine = new AIProducerEngine({
      settings: settingsWith({ clips: ['suggest', 'act'] }),
      executors: {},
      persistSettings: false,
    });
    const created = engine.evaluate(
      baseInputs({
        chatRatePerMin: 90,
        chatBaselineRatePerMin: 20,
        streamElapsedSeconds: 600,
        bufferSeconds: 30,
      }),
    );
    const exportSuggestion = created.find((s) => s.actionId === 'clips.export-highlight');
    expect(exportSuggestion).toBeDefined();
    expect(engine.approve(exportSuggestion!.id)).toBe(false);
    expect(exportSuggestion!.status).toBe('failed');
  });
});

describe('AIProducerEngine — provider seam', () => {
  it('no provider means no model suggestions and failed translation, but heuristics still run', async () => {
    const engine = new AIProducerEngine({
      settings: defaultAIProducerSettings(),
      provider: new NoAIProducerProvider(),
      persistSettings: false,
    });
    await expect(
      engine.requestModelSuggestions('news', {}, 'organise the rundown'),
    ).resolves.toEqual([]);
    await expect(engine.translate('hello', 'es')).resolves.toMatchObject({ ok: false });
    // Heuristics do not need a provider.
    const created = engine.evaluate(baseInputs({ captionActive: false }));
    expect(created.map((s) => s.actionId)).toContain('captioning.suggest-enable');
  });

  it('mock provider suggestions are admitted through the registry, never as invented actions', async () => {
    const engine = new AIProducerEngine({
      settings: defaultAIProducerSettings(),
      provider: new MockAIProducerProvider(),
      persistSettings: false,
    });
    const created = await engine.requestModelSuggestions(
      'news',
      { topic: 'rundown' },
      'organise the rundown',
    );
    expect(created).toHaveLength(1);
    // The mock returns no action id, so it falls back to the capability's
    // observe action — a model can never invent an executable action.
    expect(created[0].actionId).toBe('news.flag-rundown-issue');
    expect(created[0].source).toBe('model');
    await expect(engine.translate('hello', 'es')).resolves.toEqual({
      ok: true,
      text: '[mock es] hello',
    });
  });

  it('model suggestions respect disabled capabilities', async () => {
    const settings = defaultAIProducerSettings();
    settings.capabilities.news.enabled = false;
    const engine = new AIProducerEngine({
      settings,
      provider: new MockAIProducerProvider(),
      persistSettings: false,
    });
    await expect(
      engine.requestModelSuggestions('news', {}, 'organise the rundown'),
    ).resolves.toEqual([]);
  });
});

describe('AIProducerEngine — co-host seam', () => {
  it('proposes bringing in an authorised standby avatar feed, then executes only after approval', () => {
    const bringIn = vi.fn(() => true);
    const engine = new AIProducerEngine({
      settings: settingsWith({ cohost: ['suggest', 'on-air'] }),
      executors: { 'cohost.bring-in': bringIn },
      persistSettings: false,
    });
    const rundown = createDefaultNewsRundown();
    const interview = rundown.segments.find((s) => s.type === 'interview')!;
    const created = engine.evaluate(
      baseInputs({
        rundown,
        rundownSnapshot: {
          status: 'running',
          rundown,
          currentIndex: 4,
          currentSegment: interview,
          remainingMs: null,
          elapsedMs: 1000,
          waitingForSchedule: false,
          scheduledInMs: null,
          loopsCompleted: 0,
          totalElapsedMs: 1000,
          interruptedFrom: null,
          totalPlannedSeconds: 225,
        } as never,
        coHostFeeds: [
          {
            id: 'feed-marcus',
            name: 'Marcus',
            kind: 'avatar',
            authorized: true,
            status: 'standby',
            bringIn: () => true,
            remove: () => undefined,
          } as never,
        ],
        activeCoHostFeedIds: [],
      }),
    );
    const bringInSuggestion = created.find((s) => s.actionId === 'cohost.bring-in');
    expect(bringInSuggestion).toBeDefined();
    expect(bringIn).not.toHaveBeenCalled();
    expect(engine.approve(bringInSuggestion!.id)).toBe(true);
    expect(bringIn).toHaveBeenCalledTimes(1);
  });
});
