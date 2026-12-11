import { describe, it, expect, vi, beforeEach } from 'vitest';

const requestProducerSuggestions = vi.fn();
const requestTranslation = vi.fn();

vi.mock('../../aiClient', () => ({
  requestProducerSuggestions: (...args: unknown[]) => requestProducerSuggestions(...args),
  requestTranslation: (...args: unknown[]) => requestTranslation(...args),
}));

const { OpenRouterAIProducerProvider, createAIProducerProvider } = await import('../providers');

describe('OpenRouterAIProducerProvider', () => {
  beforeEach(() => {
    requestProducerSuggestions.mockReset();
    requestTranslation.mockReset();
  });

  it('is unavailable without a session token and never calls the network', async () => {
    const provider = new OpenRouterAIProducerProvider();
    expect(provider.available).toBe(false);
    expect(provider.unavailableReason).toMatch(/session is active/i);
    await expect(provider.suggest({ capability: 'director', context: {}, prompt: 'x' })).resolves.toEqual(
      [],
    );
    await expect(provider.translate('hi', 'Spanish')).rejects.toThrow(/session is active/i);
    expect(requestProducerSuggestions).not.toHaveBeenCalled();
  });

  it('maps server suggestions onto ModelSuggestion and clamps confidence', async () => {
    requestProducerSuggestions.mockResolvedValue({
      capability: 'director',
      suggestions: [
        { title: 'Cut to camera 2', detail: 'The host is off-axis.', confidence: 2 },
        { title: 'Hold', detail: 'Nothing needs changing.', confidence: -1 },
      ],
    });

    const provider = createAIProducerProvider('openrouter', { authToken: 'tok' });
    expect(provider.available).toBe(true);

    const out = await provider.suggest({
      capability: 'director',
      context: { scene: 'desk' },
      prompt: 'Who is next?',
    });

    expect(requestProducerSuggestions).toHaveBeenCalledWith(
      'tok',
      'director',
      { scene: 'desk' },
      'Who is next?',
    );
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ title: 'Cut to camera 2', confidence: 1 });
    expect(out[1].confidence).toBe(0);
  });

  it('degrades to no suggestions when the brain call fails', async () => {
    requestProducerSuggestions.mockRejectedValue(new Error('502 bad gateway'));
    const provider = new OpenRouterAIProducerProvider({ authToken: 'tok' });
    await expect(
      provider.suggest({ capability: 'audio', context: {}, prompt: 'mix?' }),
    ).resolves.toEqual([]);
  });

  it('returns the translated text and throws when the server says it failed', async () => {
    requestTranslation.mockResolvedValueOnce({ ok: true, text: 'Hola' });
    const provider = new OpenRouterAIProducerProvider({ authToken: 'tok' });
    await expect(provider.translate('Hello', 'Spanish')).resolves.toBe('Hola');

    requestTranslation.mockResolvedValueOnce({ ok: false, reason: 'rate limited' });
    await expect(provider.translate('Hello', 'Spanish')).rejects.toThrow(/rate limited/);
  });
});
