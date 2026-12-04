import { describe, expect, it } from 'vitest';
import { loadClientEnv } from '../env';

describe('loadClientEnv', () => {
  it('returns trimmed values for optional client configuration', () => {
    const env = loadClientEnv({
      VITE_SENTRY_DSN: ' https://example.com/1 ',
      VITE_API_BASE_URL: ' https://api.example.com ',
      VITE_FUNCTIONS_BASE_URL: 'https://api.example.com/ai ',
    });

    expect(env.VITE_SENTRY_DSN).toBe('https://example.com/1');
    expect(env.VITE_API_BASE_URL).toBe('https://api.example.com');
    expect(env.VITE_FUNCTIONS_BASE_URL).toBe('https://api.example.com/ai');
  });

  it('allows missing optional keys without throwing', () => {
    const env = loadClientEnv({
      VITE_SENTRY_DSN: '   ',
      VITE_API_BASE_URL: undefined,
      VITE_FUNCTIONS_BASE_URL: undefined,
    });

    expect(env.VITE_SENTRY_DSN).toBeUndefined();
    expect(env.VITE_API_BASE_URL).toBeUndefined();
    expect(env.VITE_FUNCTIONS_BASE_URL).toBeUndefined();
  });

  it('passes through guest-camera TURN fallback vars (Phase 2, item 9)', () => {
    const env = loadClientEnv({
      VITE_TURN_URLS: 'turn:turn.example.test:3478',
      VITE_TURN_USERNAME: 'guest-user',
      VITE_TURN_CREDENTIAL: 'guest-secret',
    });

    expect(env.VITE_TURN_URLS).toBe('turn:turn.example.test:3478');
    expect(env.VITE_TURN_USERNAME).toBe('guest-user');
    expect(env.VITE_TURN_CREDENTIAL).toBe('guest-secret');
  });
});
