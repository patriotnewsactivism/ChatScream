import { describe, expect, it, vi } from 'vitest';

// The server Sentry module reads process.env at import time; these tests
// run with no SENTRY_DSN set, so the module must be a harmless no-op.
import {
  captureException,
  captureMessage,
  installGlobalHandlers,
  isSentryEnabled,
  sentryEnvironment,
  sentryErrorMiddleware,
  sentryRelease,
} from '../sentry.js';

describe('server Sentry wiring (item 26)', () => {
  it('is disabled without SENTRY_DSN', () => {
    expect(isSentryEnabled).toBe(false);
  });

  it('release defaults to the package version and environment to NODE_ENV', () => {
    expect(sentryRelease).toMatch(/^chatscream@/);
    expect(typeof sentryEnvironment).toBe('string');
    expect(sentryEnvironment.length).toBeGreaterThan(0);
  });

  it('capture calls are no-ops (no fetch) when disabled', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      await captureException(new Error('boom'), { route: '/api/health' });
      await captureMessage('hello', 'info');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('error middleware passes the error onward unchanged', () => {
    const err = new Error('downstream broke');
    const next = vi.fn();
    sentryErrorMiddleware(err, { method: 'GET', originalUrl: '/api/x' }, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(err);
  });

  it('installGlobalHandlers is safe to call twice', () => {
    expect(() => {
      installGlobalHandlers();
      installGlobalHandlers();
    }).not.toThrow();
  });
});
