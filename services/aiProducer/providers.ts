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
 *
 * A real provider (server-side, keys never in a client bundle) plugs in
 * here by implementing the same interface — see services/aiClient.ts and
 * server/ai.js for the existing server-side AI routes. Wiring one is
 * live work still owed; this module deliberately contains no credentials
 * and no HTTP calls to any model endpoint.
 */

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

export type AIProducerProviderId = 'none' | 'mock';

export const createAIProducerProvider = (id: AIProducerProviderId): AIProducerProvider =>
  id === 'mock' ? new MockAIProducerProvider() : new NoAIProducerProvider();
