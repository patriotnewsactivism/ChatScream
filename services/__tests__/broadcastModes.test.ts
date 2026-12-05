import { describe, expect, it } from 'vitest';
import {
  BROADCAST_MODE_IDS,
  describeBroadcastModes,
  projectToCloudStartPayload,
  validateBroadcastProject,
} from '../broadcastModes';

describe('describeBroadcastModes', () => {
  it('offers local when the phone is connected', () => {
    const modes = describeBroadcastModes({
      workerConfigured: false,
      planHasCloudHours: false,
      hoursRemaining: 0,
      phoneConnected: true,
    });
    expect(modes.find((m) => m.id === 'local')?.available).toBe(true);
    expect(modes.find((m) => m.id === 'cloud')?.available).toBe(false);
    expect(modes.find((m) => m.id === 'automated')?.available).toBe(false);
  });

  it('offers cloud and automated when the worker is configured and hours remain', () => {
    const modes = describeBroadcastModes({
      workerConfigured: true,
      planHasCloudHours: true,
      hoursRemaining: 2,
      phoneConnected: false,
    });
    expect(modes.find((m) => m.id === 'cloud')?.available).toBe(true);
    expect(modes.find((m) => m.id === 'automated')?.available).toBe(true);
    expect(modes.find((m) => m.id === 'local')?.available).toBe(false);
  });

  it('blocks cloud modes when hours are exhausted', () => {
    const modes = describeBroadcastModes({
      workerConfigured: true,
      planHasCloudHours: true,
      hoursRemaining: 0,
      phoneConnected: true,
    });
    expect(modes.find((m) => m.id === 'cloud')?.unavailableReason).toMatch(/exhausted/);
  });

  it('covers exactly the three spec modes', () => {
    expect(BROADCAST_MODE_IDS).toEqual(['local', 'cloud', 'automated']);
  });
});

describe('validateBroadcastProject', () => {
  it('requires a playlist and destinations for automated mode', () => {
    const result = validateBroadcastProject({ name: 'Auto', mode: 'automated' });
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toMatch(/playlist/);
    expect(result.errors.join(' ')).toMatch(/destination/);
  });

  it('rejects non-RTMP destinations', () => {
    const result = validateBroadcastProject({
      name: 'Show',
      mode: 'cloud',
      destinations: [{ platform: 'youtube', ingestUrl: 'https://example.com/live' }],
    });
    expect(result.valid).toBe(false);
  });

  it('accepts a well-formed cloud project', () => {
    expect(
      validateBroadcastProject({
        name: 'Show',
        mode: 'cloud',
        destinations: [{ platform: 'youtube', ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/' }],
      }).valid,
    ).toBe(true);
  });
});

describe('projectToCloudStartPayload', () => {
  const project = {
    name: 'Show',
    mode: 'cloud' as const,
    destinations: [{ platform: 'youtube', ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/' }],
  };

  it('builds a cloud start payload with stream keys supplied at start time', () => {
    const payload = projectToCloudStartPayload(project, [
      { platform: 'youtube', ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/', streamKey: 'key-1' },
    ]);
    expect(payload.mode).toBe('cloud');
    expect(payload.destinations[0].streamKey).toBe('key-1');
  });

  it('refuses to start without stream keys', () => {
    expect(() =>
      projectToCloudStartPayload(project, [
        { platform: 'youtube', ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/', streamKey: '  ' },
      ]),
    ).toThrow(/stream key/);
  });

  it('refuses an invalid project', () => {
    expect(() =>
      projectToCloudStartPayload({ name: 'x', mode: 'automated' }, [
        { platform: 'youtube', ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/', streamKey: 'k' },
      ]),
    ).toThrow(/playlist/);
  });
});
