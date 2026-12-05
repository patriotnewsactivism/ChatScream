import { describe, expect, it, vi } from 'vitest';
import { SentryClient, getSentryRelease, isSentryEnabled } from '../sentry';

describe('client Sentry wiring (item 26)', () => {
  it('is disabled without a DSN and never throws on capture', () => {
    const client = new SentryClient('');
    expect(client.isEnabled()).toBe(false);
    expect(() => client.captureException(new Error('boom'))).not.toThrow();
    expect(() => client.captureMessage('hello')).not.toThrow();
    // The module singleton is likewise disabled in tests (no DSN in env).
    expect(isSentryEnabled()).toBe(false);
  });

  it('parses a DSN into an enabled client and reports to the right host', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const client = new SentryClient('https://publickey123@o0.ingest.sentry.io/456');
      expect(client.isEnabled()).toBe(true);
      client.captureException(new Error('test error'), { route: '/studio' });
      // send() is async; let the microtask run.
      await new Promise((r) => setTimeout(r, 0));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, Record<string, unknown>];
      expect(url).toBe('https://o0.ingest.sentry.io/api/456/store/');
      const headers = init.headers as Record<string, string>;
      expect(headers['X-Sentry-Auth']).toContain('sentry_key=publickey123');
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      expect(body.message).toBe('test error');
      expect(body.level).toBe('error');
      expect((body.extra as Record<string, unknown>).route).toBe('/studio');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('stays disabled on a malformed DSN', () => {
    const client = new SentryClient('not a url at all ::');
    expect(client.isEnabled()).toBe(false);
  });

  it('release tag names the app version when no explicit release is set', () => {
    expect(getSentryRelease()).toMatch(/^chatscream@/);
  });
});
