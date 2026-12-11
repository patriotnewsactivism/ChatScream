/**
 * AI broadcast producer — provider seam (Assembly Bible item 22).
 *
 * The model-call seam. Heuristic detectors (services/aiProducer/detectors.ts)
 * run locally and need no provider. Anything that needs a model — free-form
 * suggestions, translation, deeper moderation judgement — goes through an
 * `AIProducerProvider`:
 *
 * - `NoAIProducerProvider` — the default. No provider is configured, so
 *   model-backed features report a disabled state instead of erroring and
 *   the heuristic detectors keep working. No API keys, no network calls.
 * - `MockAIProducerProvider` — deterministic, offline stand-in for tests
 *   and development. Its translations are clearly marked mock output.
 * - `OpenRouterAIProducerProvider` — the live studio brain. It calls the
 *   server's `/api/ai/*` routes with the user's session token; the
 *   OpenRouter key lives only on the server and never enters this bundle.
 *
 * This module deliberately contains no credentials. Every network call
 * goes through services/aiClient.ts, which attaches the session token.
 */

import {
  requestProducerSuggestions,
  requestTranslation,
} from '../aiClient';

export interface ProducerModelContext {
  capability: string;
  /** Free-form context the caller wants the model to see (never secrets). */
  context: Record<string, unknown>;
  prompt: string;
}

export interface ModelSuggestion {
  title: string;
  detail: string;
  confidence: number;
  /** Action id from the registry the suggestion maps to, if any. */
  actionId?: string;
  payload?: Record<string, unknown>;
}

export interface AIProducerProvider {
  readonly id: string;
  readonly label: string;
  /** False when the provider cannot serve requests right now. */
  readonly available: boolean;
  readonly unavailableReason?: string;
  suggest(input: ProducerModelContext): Promise<ModelSuggestion[]>;
  translate(text: string, targetLang: string): Promise<string>;
}

/** Default provider: none configured. Model features degrade gracefully. */
export class NoAIProducerProvider implements AIProducerProvider {
  readonly id = 'none';
  readonly label = 'No provider configured';
  readonly available = false;
  readonly unavailableReason =
    'No AI provider is configured. Heuristic suggestions still work; model suggestions and translation are disabled.';

  async suggest(): Promise<ModelSuggestion[]> {
    return [];
  }

  async translate(): Promise<string> {
    throw new Error('No AI provider is configured for translation.');
  }
}

/**
 * Deterministic offline stand-in. Used by tests and by developers running
 * the studio without a provider. Translations are prefixed so mock output
 * can never be mistaken for a real translation on air.
 */
export class MockAIProducerProvider implements AIProducerProvider {
  readonly id = 'mock';
  readonly label = 'Mock provider (offline, deterministic)';
  readonly available = true;

  async suggest(input: ProducerModelContext): Promise<ModelSuggestion[]> {
    const topic = typeof input.context.topic === 'string' ? input.context.topic : 'the show';
    return [
      {
        title: `Mock suggestion for ${topic}`,
        detail: `Mock provider response to: ${input.prompt}`,
        confidence: 0.5,
        actionId: undefined,
        payload: { mock: true },
      },
    ];
  }

  async translate(text: string, targetLang: string): Promise<string> {
    return `[mock ${targetLang}] ${text}`;
  }
}

/**
 * The live studio brain: OpenRouter, reached through this app's server.
 *
 * The provider is "available" as soon as the studio has a session token —
 * whether OpenRouter itself answers is the server's business, and a model
 * outage surfaces as an empty suggestion list (the heuristic detectors
 * keep running) rather than a broken panel.
 */
export class OpenRouterAIProducerProvider implements AIProducerProvider {
  readonly id = 'openrouter';
  readonly label = 'OpenRouter (studio brain)';
  readonly available: boolean;
  readonly unavailableReason?: string;
  private readonly authToken: string;

  constructor(config: AIProducerProviderConfig = {}) {
    this.authToken = String(config.authToken || '').trim();
    this.available = this.authToken.length > 0;
    if (!this.available) {
      this.unavailableReason =
        'Sign in to use the studio brain. Suggestions and translation resume once a session is active.';
    }
  }

  async suggest(input: ProducerModelContext): Promise<ModelSuggestion[]> {
    if (!this.available) return [];
    try {
      const result = await requestProducerSuggestions(
        this.authToken,
        input.capability,
        input.context,
        input.prompt,
      );
      return (result?.suggestions || []).map((item) => ({
        title: item.title,
        detail: item.detail,
        confidence:
          typeof item.confidence === 'number' && Number.isFinite(item.confidence)
            ? Math.min(1, Math.max(0, item.confidence))
            : 0.5,
        actionId: item.actionId,
      }));
    } catch {
      // A brain outage must never break the producer: heuristics carry on.
      return [];
    }
  }

  async translate(text: string, targetLang: string): Promise<string> {
    if (!this.available) throw new Error(this.unavailableReason || 'No session.');
    const result = await requestTranslation(this.authToken, text, targetLang);
    if (!result?.ok) throw new Error(result?.reason || 'Translation failed.');
    return result.text ?? text;
  }
}

export type AIProducerProviderId = 'none' | 'mock' | 'openrouter';

export interface AIProducerProviderConfig {
  /** Session token for the server's /api/ai/* routes. */
  authToken?: string;
}

export const createAIProducerProvider = (
  id: AIProducerProviderId,
  config: AIProducerProviderConfig = {},
): AIProducerProvider => {
  switch (id) {
    case 'mock':
      return new MockAIProducerProvider();
    case 'openrouter':
      return new OpenRouterAIProducerProvider(config);
    case 'none':
    default:
      return new NoAIProducerProvider();
  }
};
