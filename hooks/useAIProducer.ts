/**
 * useAIProducer — React binding over the AI broadcast producer engine
 * (Assembly Bible Phase 6, item 22).
 *
 * The caller (App.tsx) feeds the hook a snapshot of live studio state —
 * scenes, audio meters, unified chat, rundown, quality signals, captions,
 * library, co-host feeds — and the executors that actually perform
 * approved actions (scene switch, hide message, export clip, ...). The
 * hook evaluates the engine on a tick (default 5 s) and exposes the
 * suggestion feed, the manual approval queue, and per-capability
 * settings for the AIProducerPanel.
 *
 * The hook never executes anything by itself: every execution goes
 * through the engine, which enforces the permission model (sensitive
 * actions need a queued manual approval, every time).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AIProducerEngine,
  type AIProducerExecutors,
  type AIProducerInputs,
} from '../services/aiProducer/engine';
import type { ApprovalItem } from '../services/aiProducer/approvalQueue';
import type {
  AICapabilityId,
  AIProducerSettings,
  CapabilitySettings,
  ProducerSuggestion,
} from '../services/aiProducer/types';
import type { AIProducerProvider } from '../services/aiProducer/providers';
import { loadAIProducerSettings } from '../services/aiProducer/settings';

export interface UseAIProducerOptions {
  /** Live studio snapshot; read fresh on every evaluation tick. */
  inputs: AIProducerInputs;
  /** Executors that perform approved actions. */
  executors?: AIProducerExecutors;
  /** Evaluation interval in ms. Defaults to 5000. */
  tickMs?: number;
  /** Master switch for evaluation. Defaults to true. */
  enabled?: boolean;
  /** Initial settings override (defaults to the stored settings). */
  initialSettings?: AIProducerSettings;
  /** Do not persist settings changes (tests). Defaults to false. */
  persistSettings?: boolean;
  /** Session token for the server's /api/ai/* routes (the studio brain). */
  authToken?: string;
}

export interface UseAIProducerResult {
  suggestions: ProducerSuggestion[];
  pendingSuggestions: ProducerSuggestion[];
  /** Sensitive actions waiting for a human decision. */
  approvals: ApprovalItem[];
  settings: AIProducerSettings;
  provider: AIProducerProvider;
  providerAvailable: boolean;
  approve: (suggestionId: string) => boolean;
  reject: (suggestionId: string) => boolean;
  approveQueued: (approvalId: string) => boolean;
  rejectQueued: (approvalId: string) => boolean;
  updateCapability: (
    capability: AICapabilityId,
    patch: Partial<CapabilitySettings>,
  ) => void;
  setProviderId: (providerId: 'none' | 'mock' | 'openrouter') => void;
  /** Turn every AI capability on with full permissions and auto-act. */
  enableAllCapabilities: () => void;
  /** Ask the model provider for suggestions for one capability (no-op without a provider). */
  requestModelSuggestions: (
    capability: AICapabilityId,
    context: Record<string, unknown>,
    prompt: string,
  ) => Promise<ProducerSuggestion[]>;
  translate: (
    text: string,
    targetLang: string,
  ) => Promise<{ ok: boolean; text?: string; reason?: string }>;
  /** Run one evaluation immediately instead of waiting for the tick. */
  evaluateNow: () => void;
}

export const useAIProducer = (options: UseAIProducerOptions): UseAIProducerResult => {
  const { inputs, executors, tickMs = 5000, enabled = true } = options;

  const engineRef = useRef<AIProducerEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new AIProducerEngine({
      settings: options.initialSettings ?? loadAIProducerSettings(),
      executors,
      persistSettings: options.persistSettings ?? true,
      authToken: options.authToken,
    });
  }
  const engine = engineRef.current;

  const [suggestions, setSuggestions] = useState<ProducerSuggestion[]>(() =>
    engine.getSuggestions(),
  );
  const [approvals, setApprovals] = useState<ApprovalItem[]>(() =>
    engine.getPendingApprovals(),
  );
  const [settings, setSettings] = useState<AIProducerSettings>(() => engine.getSettings());
  const [provider, setProvider] = useState<AIProducerProvider>(() => engine.getProvider());

  const inputsRef = useRef(inputs);
  inputsRef.current = inputs;
  const executorsRef = useRef(executors);
  executorsRef.current = executors;

  const refresh = useCallback(() => {
    setSuggestions(engine.getSuggestions());
    setApprovals(engine.getPendingApprovals());
    setSettings(engine.getSettings());
    setProvider(engine.getProvider());
  }, [engine]);

  const evaluateNow = useCallback(() => {
    engine.setExecutors(executorsRef.current ?? {});
    engine.evaluate(inputsRef.current);
    refresh();
  }, [engine, refresh]);

  // Keep the engine's executors current when the caller re-wires them.
  useEffect(() => {
    engine.setExecutors(executors ?? {});
  }, [engine, executors]);

  // The studio mounts before a session exists; rebuild the brain provider
  // as soon as a token arrives so the AI staff leaves its paused state.
  useEffect(() => {
    engine.setAuthToken(options.authToken ?? '');
    refresh();
  }, [engine, options.authToken, refresh]);

  useEffect(() => {
    if (!enabled) return;
    evaluateNow();
    const id = window.setInterval(evaluateNow, tickMs);
    return () => window.clearInterval(id);
  }, [enabled, tickMs, evaluateNow]);

  const approve = useCallback(
    (suggestionId: string) => {
      const ok = engine.approve(suggestionId);
      refresh();
      return ok;
    },
    [engine, refresh],
  );

  const reject = useCallback(
    (suggestionId: string) => {
      const ok = engine.reject(suggestionId);
      refresh();
      return ok;
    },
    [engine, refresh],
  );

  const approveQueued = useCallback(
    (approvalId: string) => {
      const ok = engine.approveQueued(approvalId);
      refresh();
      return ok;
    },
    [engine, refresh],
  );

  const rejectQueued = useCallback(
    (approvalId: string) => {
      const ok = engine.rejectQueued(approvalId);
      refresh();
      return ok;
    },
    [engine, refresh],
  );

  const updateCapability = useCallback(
    (capability: AICapabilityId, patch: Partial<CapabilitySettings>) => {
      engine.updateCapability(capability, patch);
      refresh();
    },
    [engine, refresh],
  );

  const setProviderId = useCallback(
    (providerId: 'none' | 'mock' | 'openrouter') => {
      engine.updateSettings({ providerId });
      refresh();
    },
    [engine, refresh],
  );

  const enableAllCapabilities = useCallback(() => {
    engine.enableAllCapabilities();
    refresh();
  }, [engine, refresh]);

  const requestModelSuggestions = useCallback(
    async (
      capability: AICapabilityId,
      context: Record<string, unknown>,
      prompt: string,
    ): Promise<ProducerSuggestion[]> => {
      const created = await engine.requestModelSuggestions(capability, context, prompt);
      refresh();
      return created;
    },
    [engine, refresh],
  );

  const translate = useCallback(
    (text: string, targetLang: string) => engine.translate(text, targetLang),
    [engine],
  );

  return {
    suggestions,
    pendingSuggestions: suggestions.filter((s) => s.status === 'pending'),
    approvals,
    settings,
    provider,
    providerAvailable: provider.available,
    approve,
    reject,
    approveQueued,
    rejectQueued,
    updateCapability,
    setProviderId,
    enableAllCapabilities,
    requestModelSuggestions,
    translate,
    evaluateNow,
  };
};
