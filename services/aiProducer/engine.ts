/**
 * AI broadcast producer — engine (Assembly Bible item 22).
 *
 * Owns the permission model. The rules, enforced here and nowhere else:
 *
 * 1. An action not in the registry cannot be proposed or executed.
 * 2. A capability that is disabled, or lacks the permission scope an
 *    action requires, never produces that suggestion.
 * 3. A sensitive action NEVER executes automatically. It is queued for
 *    manual approval, and `approve()` on it only runs it after the
 *    approval queue records an approval for that specific item.
 * 4. A non-sensitive execute action runs automatically only when the
 *    capability is enabled, holds the `act` permission, and has
 *    auto-execute on. Otherwise it waits as a suggestion for a human.
 * 5. Observe actions never execute anything; approving one just
 *    acknowledges it.
 * 6. No provider configured means model suggestions and translation are
 *    unavailable — the heuristic detectors keep working.
 */
import type { Scene } from '../../types';
import type { AudioLevels } from '../../hooks/useAudioPipeline';
import type { AggregatedMessage } from '../unifiedChat';
import type { Rundown, RundownSnapshot } from '../rundown';
import type { QualitySignals } from '../streamQuality';
import type { LibraryItemMeta } from '../mediaLibrary';
import type { CoHostFeed } from './coHost';
import { getProducerAction, PRODUCER_ACTIONS, requiredPermission } from './actionRegistry';
import { ApprovalQueue } from './approvalQueue';
import {
  capabilityHasPermission,
  defaultAIProducerSettings,
  loadAIProducerSettings,
  saveAIProducerSettings,
} from './settings';
import {
  createAIProducerProvider,
  type AIProducerProvider,
  type AIProducerProviderId,
} from './providers';
import {
  detectAbusiveChat,
  detectAudioIssues,
  detectCaptionIssues,
  detectCoHostOpportunities,
  detectDirectorCut,
  detectHighlightMoments,
  detectMediaMatches,
  detectQualityIssues,
  detectRundownIssues,
  detectTranslationNeeds,
  type DetectorFinding,
} from './detectors';
import {
  PRODUCER_PERMISSIONS,
  type AICapabilityId,
  type AIProducerSettings,
  type ProducerSuggestion,
} from './types';

export interface AIProducerInputs {
  isLive: boolean;
  scenes: Scene[];
  activeSceneId: string | null;
  activeSpeakers?: string[];
  secondsSinceCut?: number;
  audioLevels: AudioLevels;
  chatMessages: AggregatedMessage[];
  rundown: Rundown | null;
  rundownSnapshot?: RundownSnapshot | null;
  qualitySignals?: QualitySignals | null;
  captionActive: boolean;
  captionText: string;
  secondsSinceCaption?: number;
  chatRatePerMin?: number;
  chatBaselineRatePerMin?: number;
  recentScreamCount?: number;
  streamElapsedSeconds?: number;
  bufferSeconds?: number;
  libraryItems?: LibraryItemMeta[];
  mediaQuery?: string;
  translationLanguages?: string[];
  activeTranslationTracks?: string[];
  coHostFeeds?: CoHostFeed[];
  activeCoHostFeedIds?: string[];
}

export type ProducerExecutor = (
  payload: Record<string, unknown>,
) => boolean | Promise<boolean> | void;

export type AIProducerExecutors = Partial<Record<string, ProducerExecutor>>;

export interface AIProducerEngineOptions {
  settings?: AIProducerSettings;
  provider?: AIProducerProvider;
  executors?: AIProducerExecutors;
  /** Clock, injectable for tests. Defaults to Date.now. */
  now?: () => number;
  /** Persist settings changes. Defaults to the localStorage writer. */
  persistSettings?: boolean;
  approvalTtlMs?: number;
  /** Session token for the server's /api/ai/* routes (the studio brain). */
  authToken?: string;
}

/** Payload keys that identify a suggestion's target (stable across ticks). */
const STABLE_PAYLOAD_KEYS = [
  'sceneId',
  'messageId',
  'feedId',
  'language',
  'segmentId',
  'rundownId',
  'query',
  'reason',
  'category',
  'topMatchId',
] as const;

const dedupKey = (actionId: string, payload: Record<string, unknown>): string => {
  const stable: Record<string, unknown> = {};
  for (const key of STABLE_PAYLOAD_KEYS) {
    if (payload[key] !== undefined) stable[key] = payload[key];
  }
  return `${actionId}:${JSON.stringify(stable)}`;
};

export class AIProducerEngine {
  private settings: AIProducerSettings;
  private provider: AIProducerProvider;
  private executors: AIProducerExecutors;
  private readonly now: () => number;
  private readonly persistSettings: boolean;
  private readonly queue: ApprovalQueue;
  private authToken: string;
  private suggestions: ProducerSuggestion[] = [];
  private suggestionToApproval = new Map<string, string>();
  private recentKeys = new Map<string, number>();
  private counter = 0;

  constructor(options: AIProducerEngineOptions = {}) {
    this.settings = options.settings ?? loadAIProducerSettings();
    this.authToken = String(options.authToken || '').trim();
    this.provider =
      options.provider ??
      createAIProducerProvider(this.settings.providerId, { authToken: this.authToken });
    this.executors = options.executors ?? {};
    this.now = options.now ?? Date.now;
    this.persistSettings = options.persistSettings ?? true;
    this.queue = new ApprovalQueue({ ttlMs: options.approvalTtlMs, now: this.now });
  }

  // ── state accessors ────────────────────────────────────────────────

  getSettings(): AIProducerSettings {
    return this.settings;
  }

  getProvider(): AIProducerProvider {
    return this.provider;
  }

  getSuggestions(): ProducerSuggestion[] {
    return [...this.suggestions];
  }

  getPendingSuggestions(): ProducerSuggestion[] {
    return this.suggestions.filter((s) => s.status === 'pending');
  }

  getApprovalQueue() {
    return this.queue;
  }

  getPendingApprovals() {
    return this.queue.pending();
  }

  // ── settings ───────────────────────────────────────────────────────

  updateSettings(patch: Partial<AIProducerSettings>): void {
    this.settings = { ...this.settings, ...patch };
    if (patch.providerId && patch.providerId !== this.provider.id) {
      this.provider = createAIProducerProvider(patch.providerId, { authToken: this.authToken });
    }
    if (this.persistSettings) saveAIProducerSettings(this.settings);
  }

  updateCapability(
    capability: AICapabilityId,
    patch: Partial<AIProducerSettings['capabilities'][AICapabilityId]>,
  ): void {
    this.updateSettings({
      capabilities: {
        ...this.settings.capabilities,
        [capability]: { ...this.settings.capabilities[capability], ...patch },
      },
    });
  }

  setProvider(provider: AIProducerProvider): void {
    this.provider = provider;
  }

  /**
   * Update the session token used by the brain provider.
   *
   * The studio mounts before a session exists, so the engine is built with
   * no token and the brain starts unavailable. When the session arrives the
   * provider has to be rebuilt, otherwise the panel keeps saying "paused"
   * for the rest of the session.
   */
  setAuthToken(authToken: string): void {
    const next = String(authToken || '').trim();
    if (next === this.authToken) return;
    this.authToken = next;
    if (this.settings.providerId === 'openrouter') {
      this.provider = createAIProducerProvider('openrouter', { authToken: this.authToken });
    }
  }

  /**
   * Turn the whole AI staff on: every capability enabled, holding all
   * permissions, with auto-act on. Sensitive (on-air) actions still land
   * in the approval queue — this enables the roles, it does not remove
   * the human gate.
   */
  enableAllCapabilities(): void {
    const capabilities = { ...this.settings.capabilities };
    for (const id of Object.keys(capabilities) as AICapabilityId[]) {
      capabilities[id] = {
        enabled: true,
        permissions: [...PRODUCER_PERMISSIONS],
        autoExecute: true,
      };
    }
    this.updateSettings({ capabilities });
  }

  setExecutors(executors: AIProducerExecutors): void {
    this.executors = executors;
  }

  // ── evaluation ─────────────────────────────────────────────────────

  /**
   * Run every enabled capability's detectors over the live snapshot and
   * surface new suggestions. Sensitive actions are queued for approval;
   * non-sensitive execute actions auto-run only when the capability has
   * the `act` permission and auto-execute on. Returns the suggestions
   * created by this evaluation.
   */
  evaluate(inputs: AIProducerInputs): ProducerSuggestion[] {
    this.queue.sweepExpired();
    const findings: DetectorFinding[] = [];
    const cap = this.settings.capabilities;

    if (cap.director.enabled) {
      findings.push(
        ...detectDirectorCut({
          scenes: inputs.scenes,
          activeSceneId: inputs.activeSceneId,
          activeSpeakers: inputs.activeSpeakers ?? [],
          secondsSinceCut: inputs.secondsSinceCut ?? 0,
          segmentType: inputs.rundownSnapshot?.currentSegment?.type ?? null,
        }),
      );
    }
    if (cap.audio.enabled) {
      findings.push(...detectAudioIssues({ levels: inputs.audioLevels, isLive: inputs.isLive }));
    }
    if (cap.moderator.enabled) {
      findings.push(...detectAbusiveChat(inputs.chatMessages));
    }
    if (cap.assistant.enabled && inputs.mediaQuery) {
      findings.push(
        ...detectMediaMatches({
          libraryItems: inputs.libraryItems ?? [],
          query: inputs.mediaQuery,
          activeSceneId: inputs.activeSceneId,
        }),
      );
    }
    if (cap.news.enabled) {
      findings.push(...detectRundownIssues(inputs.rundown, inputs.rundownSnapshot ?? null));
    }
    if (cap.captioning.enabled) {
      findings.push(
        ...detectCaptionIssues({
          captionActive: inputs.captionActive,
          captionText: inputs.captionText,
          secondsSinceCaption: inputs.secondsSinceCaption ?? 0,
          isLive: inputs.isLive,
        }),
      );
    }
    if (cap.clips.enabled) {
      findings.push(
        ...detectHighlightMoments({
          chatRatePerMin: inputs.chatRatePerMin ?? 0,
          chatBaselineRatePerMin: inputs.chatBaselineRatePerMin ?? 0,
          recentScreamCount: inputs.recentScreamCount ?? 0,
          streamElapsedSeconds: inputs.streamElapsedSeconds ?? 0,
          bufferSeconds: inputs.bufferSeconds ?? 30,
        }),
      );
    }
    if (cap.quality.enabled) {
      findings.push(
        ...detectQualityIssues({
          signals: inputs.qualitySignals ?? null,
          masterLevel: inputs.audioLevels.master,
          isLive: inputs.isLive,
        }),
      );
    }
    if (cap.translator.enabled) {
      findings.push(
        ...detectTranslationNeeds({
          captionText: inputs.captionText,
          targetLanguages: inputs.translationLanguages ?? [],
          activeTracks: inputs.activeTranslationTracks ?? [],
          isLive: inputs.isLive,
        }),
      );
    }
    if (cap.cohost.enabled) {
      findings.push(
        ...detectCoHostOpportunities({
          segmentType: inputs.rundownSnapshot?.currentSegment?.type ?? null,
          feeds: inputs.coHostFeeds ?? [],
          activeFeedIds: inputs.activeCoHostFeedIds ?? [],
          isLive: inputs.isLive,
        }),
      );
    }

    const created: ProducerSuggestion[] = [];
    for (const finding of findings) {
      const suggestion = this.admitFinding(finding, 'heuristic');
      if (suggestion) created.push(suggestion);
    }
    return created;
  }

  /**
   * Ask the configured model provider for suggestions for one capability.
   * Returns [] when no provider is available — never an error.
   */
  async requestModelSuggestions(
    capability: AICapabilityId,
    context: Record<string, unknown>,
    prompt: string,
  ): Promise<ProducerSuggestion[]> {
    if (!this.provider.available) return [];
    const capabilitySettings = this.settings.capabilities[capability];
    if (!capabilitySettings?.enabled) return [];
    let results;
    try {
      results = await this.provider.suggest({ capability, context, prompt });
    } catch {
      return [];
    }
    const created: ProducerSuggestion[] = [];
    for (const result of results) {
      const actionId = this.resolveModelActionId(capability, result.actionId);
      const suggestion = this.admitFinding(
        {
          actionId,
          title: result.title,
          detail: result.detail,
          confidence: result.confidence,
          severity: 'info',
          payload: result.payload ?? {},
        },
        'model',
      );
      if (suggestion) created.push(suggestion);
    }
    return created;
  }

  /** Translate caption text via the provider. Unavailable without one. */
  async translate(
    text: string,
    targetLang: string,
  ): Promise<{ ok: boolean; text?: string; reason?: string }> {
    if (!this.provider.available) {
      return { ok: false, reason: this.provider.unavailableReason };
    }
    try {
      return { ok: true, text: await this.provider.translate(text, targetLang) };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : 'Translation failed.' };
    }
  }

  // ── approval ───────────────────────────────────────────────────────

  /**
   * Approve a suggestion. For a sensitive action this approves its queued
   * item first — the approval is what authorises execution, and it covers
   * this item only. Returns false when the suggestion is unknown, already
   * decided, or its queue approval failed (expired / rejected).
   */
  approve(suggestionId: string): boolean {
    const suggestion = this.suggestions.find((s) => s.id === suggestionId);
    if (!suggestion || suggestion.status !== 'pending') return false;
    const action = getProducerAction(suggestion.actionId);
    if (!action) return false;

    if (action.sensitive) {
      const approvalId = this.suggestionToApproval.get(suggestionId);
      if (!approvalId || !this.queue.approve(approvalId)) return false;
    }

    if (action.kind === 'observe') {
      suggestion.status = 'approved';
      return true;
    }
    return this.execute(suggestion);
  }

  /** Approve directly from the queue view. Same one-shot semantics. */
  approveQueued(approvalId: string): boolean {
    const item = this.queue.get(approvalId);
    if (!item) return false;
    return this.approve(item.suggestionId);
  }

  reject(suggestionId: string): boolean {
    const suggestion = this.suggestions.find((s) => s.id === suggestionId);
    if (!suggestion || suggestion.status !== 'pending') return false;
    suggestion.status = 'rejected';
    const approvalId = this.suggestionToApproval.get(suggestionId);
    if (approvalId) this.queue.reject(approvalId);
    return true;
  }

  rejectQueued(approvalId: string): boolean {
    const item = this.queue.get(approvalId);
    if (!item) return false;
    return this.reject(item.suggestionId);
  }

  // ── internals ──────────────────────────────────────────────────────

  /**
   * Admit one detector finding as a suggestion, enforcing the permission
   * model. Returns null when the finding is filtered out (capability
   * disabled, permission missing, unknown action, or inside cooldown).
   */
  private admitFinding(
    finding: DetectorFinding,
    source: 'heuristic' | 'model',
  ): ProducerSuggestion | null {
    const action = getProducerAction(finding.actionId);
    if (!action) return null;
    const settings = this.settings.capabilities[action.capability];
    if (!settings?.enabled) return null;
    const required = requiredPermission(finding.actionId);
    if (!required || !capabilityHasPermission(this.settings, action.capability, required)) {
      return null;
    }

    const key = dedupKey(finding.actionId, finding.payload);
    const lastSeen = this.recentKeys.get(key);
    if (lastSeen !== undefined && this.now() - lastSeen < this.settings.cooldownMs) {
      return null;
    }
    this.recentKeys.set(key, this.now());

    const suggestion: ProducerSuggestion = {
      id: `sugg_${this.now()}_${++this.counter}`,
      capability: action.capability,
      actionId: action.id,
      title: finding.title,
      detail: finding.detail,
      confidence: finding.confidence,
      severity: finding.severity,
      source,
      payload: finding.payload,
      status: 'pending',
      requiresApproval: action.sensitive,
      createdAt: this.now(),
    };
    this.suggestions.push(suggestion);

    if (action.sensitive) {
      const approvalId = this.queue.enqueue({
        suggestionId: suggestion.id,
        capability: action.capability,
        actionId: action.id,
        title: finding.title,
        detail: finding.detail,
        payload: finding.payload,
      });
      this.suggestionToApproval.set(suggestion.id, approvalId);
      return suggestion;
    }

    // Non-sensitive execute actions auto-run only with `act` + autoExecute.
    if (
      action.kind === 'execute' &&
      settings.autoExecute &&
      settings.permissions.includes('act')
    ) {
      void this.execute(suggestion);
    }
    return suggestion;
  }

  /**
   * Execute a suggestion's action. Sensitive actions must have a recorded
   * queue approval; callers go through approve(), which enforces that.
   * Returns false (and marks the suggestion failed) when no executor is
   * wired or the executor reports failure.
   */
  private execute(suggestion: ProducerSuggestion): boolean {
    const action = getProducerAction(suggestion.actionId);
    if (!action || action.kind !== 'execute') return false;
    if (action.sensitive) {
      const approvalId = this.suggestionToApproval.get(suggestion.id);
      const approval = approvalId ? this.queue.get(approvalId) : undefined;
      if (!approval || approval.status !== 'approved') return false;
    }
    const executor = this.executors[suggestion.actionId];
    if (!executor) {
      suggestion.status = 'failed';
      return false;
    }
    try {
      const result = executor(suggestion.payload);
      if (result instanceof Promise) {
        void result.then((ok) => {
          suggestion.status = ok === false ? 'failed' : 'executed';
          if (ok !== false) suggestion.executedAt = this.now();
        });
        suggestion.status = 'approved';
        return true;
      }
      if (result === false) {
        suggestion.status = 'failed';
        return false;
      }
      suggestion.status = 'executed';
      suggestion.executedAt = this.now();
      return true;
    } catch {
      suggestion.status = 'failed';
      return false;
    }
  }

  /**
   * Map a model result to a registry action. A model suggestion without a
   * valid action id falls back to the capability's first observe action —
   * a model may never invent an executable action.
   */
  private resolveModelActionId(capability: AICapabilityId, actionId?: string): string {
    if (actionId) {
      const action = getProducerAction(actionId);
      if (action && action.capability === capability) return action.id;
    }
    const observe = PRODUCER_ACTIONS.find(
      (a) => a.capability === capability && a.kind === 'observe',
    );
    return observe?.id ?? 'director.suggest-cut';
  }
}

export const createDefaultAIProducerEngine = (
  options: AIProducerEngineOptions = {},
): AIProducerEngine =>
  new AIProducerEngine({
    settings: defaultAIProducerSettings(),
    ...options,
  });
