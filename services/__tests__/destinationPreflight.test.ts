import { describe, expect, it } from 'vitest';
import { Platform, type Destination } from '../../types';
import {
  preflightDestination,
  runDestinationPreflight,
  summarizePreflight,
} from '../destinations/destinationPreflight';

const dest = (overrides: Partial<Destination> = {}): Destination => ({
  id: 'd1',
  platform: Platform.YOUTUBE,
  name: 'YouTube',
  streamKey: 'live-key-123',
  serverUrl: 'rtmp://a.rtmp.youtube.com/live2/',
  authType: 'manual',
  isEnabled: true,
  status: 'offline',
  ...overrides,
});

describe('destination preflight', () => {
  it('passes a well-formed manual destination', () => {
    const result = preflightDestination(dest(), { serverProbeRan: true });
    expect(result.ready).toBe(true);
    expect(result.checks.find((c) => c.id === 'ingest-url')?.status).toBe('pass');
    expect(result.checks.find((c) => c.id === 'stream-key')?.status).toBe('pass');
  });

  it('fails a missing stream key with a fix', () => {
    const result = preflightDestination(dest({ streamKey: '' }));
    expect(result.ready).toBe(false);
    const check = result.checks.find((c) => c.id === 'stream-key');
    expect(check?.status).toBe('fail');
    expect(check?.fix).toMatch(/stream key/i);
  });

  it('fails the oauth-linked placeholder key', () => {
    const result = preflightDestination(
      dest({ authType: 'oauth', streamKey: 'oauth-linked' }),
    );
    expect(result.ready).toBe(false);
    expect(result.checks.find((c) => c.id === 'stream-key')?.detail).toMatch(/never fetched/);
  });

  it('fails a key with whitespace and a key that is really a URL', () => {
    expect(
      preflightDestination(dest({ streamKey: 'abc def' })).checks.find(
        (c) => c.id === 'stream-key',
      )?.status,
    ).toBe('fail');
    expect(
      preflightDestination(dest({ streamKey: 'rtmp://a.rtmp.youtube.com/live2/key' })).checks.find(
        (c) => c.id === 'stream-key',
      )?.status,
    ).toBe('fail');
  });

  it('uses the platform default ingest URL when none is set', () => {
    const result = preflightDestination(dest({ serverUrl: undefined }));
    expect(result.checks.find((c) => c.id === 'ingest-url')?.status).toBe('pass');
  });

  it('fails a platform with no default and no server URL', () => {
    const result = preflightDestination(
      dest({ platform: Platform.LINKEDIN, serverUrl: undefined, name: 'LinkedIn' }),
    );
    expect(result.ready).toBe(false);
    expect(result.checks.find((c) => c.id === 'ingest-url')?.status).toBe('fail');
  });

  it('fails an invalid ingest scheme', () => {
    const result = preflightDestination(dest({ serverUrl: 'https://example.com/live' }));
    expect(result.ready).toBe(false);
    expect(result.checks.find((c) => c.id === 'ingest-url')?.detail).toMatch(/rtmp/);
  });

  it('warns on SRT without a streamid and passes with one', () => {
    const noId = preflightDestination(
      dest({
        platform: Platform.CUSTOM_RTMP,
        name: 'SRT gateway',
        serverUrl: 'srt://gateway.example.com:9000',
        streamKey: '',
      }),
    );
    expect(noId.checks.find((c) => c.id === 'ingest-url')?.status).toBe('warn');
    const withId = preflightDestination(
      dest({
        platform: Platform.CUSTOM_RTMP,
        name: 'SRT gateway',
        serverUrl: 'srt://gateway.example.com:9000?streamid=live&mode=caller',
        streamKey: '',
      }),
    );
    expect(withId.checks.find((c) => c.id === 'ingest-url')?.status).toBe('pass');
  });

  it('checks OAuth token freshness when the account is known', () => {
    const fresh = preflightDestination(dest({ authType: 'oauth' }), {
      connectedAccounts: {
        youtube: {
          expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          accountName: 'Test Channel',
        },
      },
    });
    expect(fresh.checks.find((c) => c.id === 'oauth-token')?.status).toBe('pass');

    const stale = preflightDestination(dest({ authType: 'oauth' }), {
      connectedAccounts: {
        youtube: { expiresAt: new Date(Date.now() - 1000).toISOString() },
      },
    });
    expect(stale.checks.find((c) => c.id === 'oauth-token')?.status).toBe('warn');
    // A stale token warns, it does not block: the server refreshes on use.
    expect(stale.ready).toBe(true);
  });

  it('warns on approval-gated platforms', () => {
    const result = preflightDestination(
      dest({
        platform: Platform.TIKTOK,
        name: 'TikTok LIVE',
        serverUrl: 'rtmp://push.tiktokv.com/live/',
      }),
    );
    const check = result.checks.find((c) => c.id === 'platform-approval');
    expect(check?.status).toBe('warn');
    expect(check?.detail).toMatch(/LIVE/);
  });

  it('warns when the server reachability probe has not run', () => {
    const result = preflightDestination(dest());
    expect(result.checks.find((c) => c.id === 'server-probe')?.status).toBe('warn');
    const probed = preflightDestination(dest(), { serverProbeRan: true });
    expect(probed.checks.find((c) => c.id === 'server-probe')).toBeUndefined();
  });

  it('warns on the same platform enabled twice', () => {
    const results = runDestinationPreflight([
      dest({ id: 'd1' }),
      dest({ id: 'd2', name: 'YouTube 2' }),
    ]);
    for (const result of results) {
      expect(result.checks.find((c) => c.id === 'duplicate-platform')?.status).toBe('warn');
    }
  });

  it('summarizes a mixed report', () => {
    const results = runDestinationPreflight([
      dest({ id: 'd1' }),
      dest({ id: 'd2', name: 'Broken', streamKey: '' }),
    ]);
    expect(summarizePreflight(results)).toMatch(/^1\/2 destination\(s\) ready/);
    expect(summarizePreflight(results)).toMatch(/Broken/);
  });
});
