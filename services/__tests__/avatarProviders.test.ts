import { describe, it, expect, vi } from 'vitest';
import {
  AvatarProviderError,
  AnamAvatarProvider,
  MockAvatarProvider,
  createAvatarProvider,
  isAvatarNotConfigured,
} from '../avatarProviders';

const sdk = vi.hoisted(() => ({
  stream: vi.fn(),
  talk: vi.fn().mockResolvedValue(undefined),
  stopStreaming: vi.fn().mockResolvedValue(undefined),
  addListener: vi.fn(),
  addContext: vi.fn(),
}));

vi.mock('@anam-ai/js-sdk', () => ({
  createClient: () => sdk,
  AnamEvent: { CONNECTION_CLOSED: 'CONNECTION_CLOSED', MESSAGE_HISTORY_UPDATED: 'MESSAGE_HISTORY_UPDATED' },
}));

describe('MockAvatarProvider', () => {
  it('is always configured and connects without a provider', async () => {
    const provider = new MockAvatarProvider();
    expect(provider.id).toBe('mock');
    expect(provider.isConfigured()).toBe(true);
    const session = await provider.connect('marcus-cole');
    expect(session.provider).toBe('mock');
    expect(session.personaId).toBe('marcus-cole');
    // jsdom has no canvas capture: a connected session with no media is
    // a successful connect that degrades to a placeholder, not an error.
    expect(session.hasMedia).toBe(false);
    expect(session.stream).toBeNull();
    expect(session.status).toBe('degraded');
  });

  it('records spoken lines and ends cleanly', async () => {
    const provider = new MockAvatarProvider();
    const session = await provider.connect('hank-vance');
    await provider.speak(session, 'Welcome to Bad Actors.');
    await provider.speak(session, 'Line two.');
    expect(session.spokenLines).toEqual(['Welcome to Bad Actors.', 'Line two.']);
    provider.disconnect(session);
    expect(session.status).toBe('ended');
  });

  it('the factory returns the mock provider for mock and unknown ids', () => {
    expect(createAvatarProvider('mock')).toBeInstanceOf(MockAvatarProvider);
    // A bad provider name in a saved scene degrades to mock, never throws.
    expect(createAvatarProvider('no-such-provider')).toBeInstanceOf(MockAvatarProvider);
  });
});

describe('AnamAvatarProvider — unconfigured', () => {
  it('reports not-configured and connect() rejects with a typed error', async () => {
    const provider = new AnamAvatarProvider();
    expect(provider.id).toBe('anam');
    expect(provider.isConfigured()).toBe(false);
    const error = await provider.connect('marcus-cole').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AvatarProviderError);
    expect((error as AvatarProviderError).code).toBe('not-configured');
    expect(isAvatarNotConfigured(error)).toBe(true);
    expect(isAvatarNotConfigured(new Error('boom'))).toBe(false);
  });

  it('the factory leaves Anam unconfigured with no endpoint', () => {
    const provider = createAvatarProvider('anam');
    expect(provider).toBeInstanceOf(AnamAvatarProvider);
    expect(provider.isConfigured()).toBe(false);
  });

  it('rejects a script when the session has no media', async () => {
    const provider = new AnamAvatarProvider();
    const session = {
      provider: 'anam',
      personaId: 'marcus-cole',
      stream: null,
      hasMedia: false,
      status: 'degraded' as const,
      connectedAt: new Date().toISOString(),
    };
    await expect(provider.speak(session, 'Hello.')).rejects.toMatchObject({ code: 'disconnected' });
  });
});

describe('AnamAvatarProvider — configured endpoint (mocked fetch)', () => {
  const okFetch = (body: unknown, status = 200) =>
    vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as unknown as Response);

  it('emits each completed transcript message once from the SDK history', async () => {
    const video = { kind: 'video', stop: vi.fn() };
    const audio = { kind: 'audio', stop: vi.fn() };
    vi.stubGlobal('MediaStream', class {
      getVideoTracks() { return [video]; }
      getAudioTracks() { return [audio]; }
      getTracks() { return [video, audio]; }
    });
    sdk.stream.mockResolvedValue([{ getTracks: () => [video, audio] }]);
    try {
      const provider = new AnamAvatarProvider({
        sessionEndpoint: '/api/avatar/anam/session',
        fetchImpl: okFetch({ sessionToken: 'test-token' }) as unknown as typeof fetch,
      });
      const onDialogue = vi.fn();
      await provider.connect('marcus-cole', { onDialogue });
      const emit = sdk.addListener.mock.calls.find(([event]) => event === 'MESSAGE_HISTORY_UPDATED')?.[1];
      const host = { role: 'user', id: 'turn-1', content: 'Host question' };
      const avatar = { role: 'persona', id: 'turn-2', content: 'On-air answer', interrupted: true };
      emit([host]);
      emit([host, avatar]);
      expect(onDialogue.mock.calls).toEqual([
        [{ role: 'user', text: 'Host question', interrupted: false }],
        [{ role: 'persona', text: 'On-air answer', interrupted: true }],
      ]);
    } finally {
      vi.unstubAllGlobals();
      vi.clearAllMocks();
    }
  });

  it('joins Anam, combines the live tracks, speaks and stops the session', async () => {
    const video = { kind: 'video', stop: vi.fn() };
    const audio = { kind: 'audio', stop: vi.fn() };
    vi.stubGlobal('MediaStream', class {
      constructor(readonly tracks: Array<{ kind: string }>) {}
      getTracks() { return this.tracks; }
      getVideoTracks() { return this.tracks.filter((track) => track.kind === 'video'); }
      getAudioTracks() { return this.tracks.filter((track) => track.kind === 'audio'); }
    });
    sdk.stream.mockResolvedValue([{ getTracks: () => [video] }, { getTracks: () => [audio] }]);
    const fetchImpl = okFetch({ sessionToken: 'test-token' });
    try {
      const provider = new AnamAvatarProvider({
        sessionEndpoint: '/api/avatar/anam/session',
        authToken: 'studio-session',
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      const inputAudioStream = new MediaStream();
      const session = await provider.connect('marcus-cole', { inputAudioStream });
      expect(sdk.stream).toHaveBeenCalledWith(inputAudioStream);
      expect(session.stream?.getTracks()).toEqual([video, audio]);
      expect(session.status).toBe('connected');
      expect(fetchImpl).toHaveBeenCalledWith(
        '/api/avatar/anam/session',
        expect.objectContaining({ method: 'POST' }),
      );
      await provider.speak(session, 'Welcome back.');
      expect(sdk.talk).toHaveBeenCalledWith('Welcome back.');
      provider.shareChatContext(session, 'A viewer asked a question.');
      expect(sdk.addContext).toHaveBeenCalledWith('A viewer asked a question.');
      provider.disconnect(session);
      expect(video.stop).toHaveBeenCalledOnce();
      expect(audio.stop).toHaveBeenCalledOnce();
      expect(sdk.stopStreaming).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a server error becomes a typed connect-failed error', async () => {
    const provider = new AnamAvatarProvider({
      sessionEndpoint: '/api/avatar/anam/session',
      fetchImpl: okFetch({ error: 'nope' }, 500) as unknown as typeof fetch,
    });
    const error = await provider.connect('marcus-cole').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AvatarProviderError);
    expect((error as AvatarProviderError).code).toBe('connect-failed');
  });

  it('a response with no session token becomes connect-failed', async () => {
    const provider = new AnamAvatarProvider({
      sessionEndpoint: '/api/avatar/anam/session',
      fetchImpl: okFetch({}) as unknown as typeof fetch,
    });
    const error = await provider.connect('marcus-cole').catch((e: unknown) => e);
    expect((error as AvatarProviderError).code).toBe('connect-failed');
  });

  it('a network failure becomes connect-failed, not a crash', async () => {
    const provider = new AnamAvatarProvider({
      sessionEndpoint: '/api/avatar/anam/session',
      fetchImpl: (async () => {
        throw new Error('down');
      }) as unknown as typeof fetch,
    });
    const error = await provider.connect('marcus-cole').catch((e: unknown) => e);
    expect((error as AvatarProviderError).code).toBe('connect-failed');
  });
});
