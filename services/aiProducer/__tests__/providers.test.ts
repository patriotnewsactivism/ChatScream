import { describe, it, expect } from 'vitest';
import {
  MockAIProducerProvider,
  NoAIProducerProvider,
  createAIProducerProvider,
} from '../providers';

describe('providers — provider seam', () => {
  it('no-provider degrades gracefully: unavailable, empty suggestions, translation refused', async () => {
    const provider = new NoAIProducerProvider();
    expect(provider.available).toBe(false);
    expect(provider.unavailableReason).toMatch(/No AI provider/);
    await expect(
      provider.suggest({ capability: 'director', context: {}, prompt: 'suggest a cut' }),
    ).resolves.toEqual([]);
    await expect(provider.translate('hello', 'es')).rejects.toThrow(/No AI provider/);
    expect(createAIProducerProvider('none')).toBeInstanceOf(NoAIProducerProvider);
  });

  it('mock provider is deterministic and marks its translations as mock', async () => {
    const provider = new MockAIProducerProvider();
    expect(provider.available).toBe(true);
    const first = await provider.suggest({
      capability: 'news',
      context: { topic: 'rundown' },
      prompt: 'organise the rundown',
    });
    const second = await provider.suggest({
      capability: 'news',
      context: { topic: 'rundown' },
      prompt: 'organise the rundown',
    });
    expect(first).toEqual(second);
    expect(first[0].title).toMatch(/rundown/);
    await expect(provider.translate('hello', 'es')).resolves.toBe('[mock es] hello');
    expect(createAIProducerProvider('mock')).toBeInstanceOf(MockAIProducerProvider);
  });
});
