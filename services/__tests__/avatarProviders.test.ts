import { describe, it, expect, vi } from 'vitest';
import {
  AvatarProviderError,
  AnamAvatarProvider,
  MockAvatarProvider,
  createAvatarProvider,
  isAvatarNotConfigured,
} from '../avatarProviders';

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

  it('speak is a safe no-op while media attach is owed', async () => {
    const provider = new AnamAvatarProvider();
    const session = {
      provider: 'anam',
      personaId: 'marcus-cole',
      stream: null,
      hasMedia: false,
      status: 'degraded' as const,
      connectedAt: new Date().toISOString(),
    };
    await expect(provider.speak(session, 'Hello.')).resolves.toBeUndefined();
  });
});

describe('AnamAvatarProvider — configured endpoint (mocked fetch)', () => {
  const okFetch = (body: unknown, status = 200) =>
    vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as unknown as Response);

  it('mints a session token from the server and carries no media yet', async () => {
    const fetchImpl = okFetch({ sessionToken: 'tok-1', roomUrl: 'wss://anam.example.test/room' });
    const provider = new AnamAvatarProvider({
      sessionEndpoint: '/api/avatar/anam/session',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(provider.isConfigured()).toBe(true);
    const session = await provider.connect('marcus-cole');
    expect(session.sessionToken).toBe('tok-1');
    expect(session.roomUrl).toBe('wss://anam.example.test/room');
    // Media attach is owed work: a minted session honestly reports no video.
    expect(session.stream).toBeNull();
    expect(session.hasMedia).toBe(false);
    expect(session.status).toBe('degraded');
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/avatar/anam/session',
      expect.objectContaining({ method: 'POST' }),
    );
    // The client request never carries an API key.
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body ?? '{}'));
    expect(body).not.toHaveProperty('apiKey');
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
