import { describe, expect, it } from 'vitest';
import { explainDestinationError } from '../destinations/destinationErrors';

describe('explainDestinationError', () => {
  it('explains a refused ingest connection as retryable', () => {
    const explained = explainDestinationError('YouTube', 'Connection refused');
    expect(explained.code).toBe('unreachable');
    expect(explained.retryable).toBe(true);
    expect(explained.fix).toMatch(/server URL/i);
  });

  it('explains auth rejections as non-retryable with a key fix', () => {
    const explained = explainDestinationError(
      'Twitch',
      'RTMP_Connect0, failed to connect socket. 401 Unauthorized',
    );
    expect(explained.code).toBe('auth');
    expect(explained.retryable).toBe(false);
    expect(explained.fix).toMatch(/stream key/i);
  });

  it('explains a bad stream key', () => {
    const explained = explainDestinationError('Kick', 'invalid stream key');
    expect(explained.code).toBe('invalid_key');
    expect(explained.retryable).toBe(false);
  });

  it('explains a missing server URL', () => {
    const explained = explainDestinationError('Custom RTMP', 'No RTMP server URL configured.');
    expect(explained.code).toBe('no_server_url');
    expect(explained.retryable).toBe(false);
  });

  it('explains DNS failures', () => {
    const explained = explainDestinationError(
      'YouTube',
      'failed to resolve a.rtmp.youtube.com',
    );
    expect(explained.code).toBe('unreachable');
  });

  it('explains relay process failures as retryable', () => {
    const explained = explainDestinationError('Facebook', 'Relay process exited with code 1.');
    expect(explained.code).toBe('relay_failed');
    expect(explained.retryable).toBe(true);
  });

  it('preserves unknown lines instead of dropping them', () => {
    const explained = explainDestinationError('Rumble', 'weird ffmpeg line 42');
    expect(explained.code).toBe('unknown');
    expect(explained.summary).toContain('weird ffmpeg line 42');
  });

  it('handles an empty message', () => {
    const explained = explainDestinationError('YouTube', '');
    expect(explained.code).toBe('unknown');
    expect(explained.summary).toMatch(/YouTube/);
  });
});
