// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  DESTINATION_DEFINITIONS,
  buildDestinationOutputUrl,
  destinationRequiresApproval,
  getDestinationDefinition,
  parseIngestUrl,
  resolveDefaultIngestUrl,
} from '../../shared/destinationCatalog.js';
import {
  approvalRequirementFor,
  chatTransportFor,
  defaultIngestUrlFor,
  getCatalogEntry,
} from '../destinations/destinationCatalog';
import { Platform } from '../../types';

describe('destination catalog', () => {
  it('covers every supported destination', () => {
    const keys = DESTINATION_DEFINITIONS.map((d) => d.key);
    for (const key of [
      'youtube',
      'facebook',
      'twitch',
      'kick',
      'rumble',
      'tiktok',
      'linkedin',
      'instagram',
      'custom_rtmp',
      'srt',
    ]) {
      expect(keys).toContain(key);
    }
  });

  it('keeps the relay default ingest URLs', () => {
    expect(resolveDefaultIngestUrl('youtube')).toBe('rtmp://a.rtmp.youtube.com/live2/');
    expect(resolveDefaultIngestUrl('facebook')).toBe('rtmps://live-api-s.facebook.com:443/rtmp/');
    expect(resolveDefaultIngestUrl('twitch')).toBe('rtmp://live.twitch.tv/app/');
    expect(resolveDefaultIngestUrl('kick')).toBe(
      'rtmps://fa723fc1b171.global-contribute.live-video.net:443/app/',
    );
    expect(resolveDefaultIngestUrl('rumble')).toBe('rtmp://live-ingest.rumble.com/live/');
    expect(resolveDefaultIngestUrl('tiktok')).toBe('rtmp://push.tiktokv.com/live/');
  });

  it('has no stable default where the platform issues per-broadcast URLs', () => {
    expect(resolveDefaultIngestUrl('linkedin')).toBeNull();
    expect(resolveDefaultIngestUrl('instagram')).toBeNull();
    expect(resolveDefaultIngestUrl('x')).toBeNull();
    expect(resolveDefaultIngestUrl('custom_rtmp')).toBeNull();
    expect(resolveDefaultIngestUrl('srt')).toBeNull();
  });

  it('marks approval-gated platforms honestly', () => {
    expect(destinationRequiresApproval('facebook')).toBe(true);
    expect(destinationRequiresApproval('tiktok')).toBe(true);
    expect(destinationRequiresApproval('linkedin')).toBe(true);
    expect(destinationRequiresApproval('instagram')).toBe(true);
    expect(destinationRequiresApproval('youtube')).toBe(false);
    expect(destinationRequiresApproval('twitch')).toBe(false);
    expect(destinationRequiresApproval('kick')).toBe(false);
    expect(approvalRequirementFor(Platform.TIKTOK)).toMatch(/LIVE/);
  });

  it('looks definitions up by key, enum value, or label', () => {
    expect(getDestinationDefinition('youtube')?.platform).toBe('YouTube');
    expect(getDestinationDefinition('YouTube')?.key).toBe('youtube');
    expect(getDestinationDefinition('YOUTUBE')?.key).toBe('youtube');
    expect(getDestinationDefinition('Custom RTMP')?.key).toBe('custom_rtmp');
    expect(getDestinationDefinition('nope')).toBeNull();
    expect(getCatalogEntry(Platform.TWITCH)?.oauthPlatform).toBe('twitch');
    expect(getCatalogEntry(Platform.KICK)?.oauthPlatform).toBeNull();
    expect(defaultIngestUrlFor(Platform.RUMBLE)).toBe('rtmp://live-ingest.rumble.com/live/');
  });

  it('knows the live-chat transport per platform', () => {
    expect(chatTransportFor(Platform.TWITCH)).toBe('irc');
    expect(chatTransportFor(Platform.YOUTUBE)).toBe('api');
    expect(chatTransportFor(Platform.KICK)).toBe('none');
  });
});

describe('parseIngestUrl', () => {
  it('parses RTMP(S) URLs with default ports', () => {
    expect(parseIngestUrl('rtmp://a.rtmp.youtube.com/live2/')).toEqual({
      ok: true,
      scheme: 'rtmp',
      host: 'a.rtmp.youtube.com',
      port: 1935,
      path: '/live2/',
      query: '',
      url: 'rtmp://a.rtmp.youtube.com/live2/',
    });
    const rtmps = parseIngestUrl('rtmps://live-api-s.facebook.com:443/rtmp/');
    expect(rtmps.ok).toBe(true);
    if (rtmps.ok) {
      expect(rtmps.scheme).toBe('rtmps');
      expect(rtmps.port).toBe(443);
    }
  });

  it('parses SRT URLs with their query string', () => {
    const parsed = parseIngestUrl('srt://gateway.example.com:9000?streamid=live&mode=caller');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.scheme).toBe('srt');
      expect(parsed.port).toBe(9000);
      expect(parsed.query).toBe('?streamid=live&mode=caller');
    }
  });

  it('rejects empty, whitespace, wrong-scheme, and malformed URLs', () => {
    expect(parseIngestUrl('').ok).toBe(false);
    // Interior whitespace (a pasted line break in the middle of the URL).
    expect(parseIngestUrl('rtmp://a.rtmp.youtube.com/live 2/').ok).toBe(false);
    expect(parseIngestUrl('https://example.com/live').ok).toBe(false);
    expect(parseIngestUrl('not a url').ok).toBe(false);
    expect(parseIngestUrl('rtmp://host:99999/app').ok).toBe(false);
  });
});

describe('buildDestinationOutputUrl', () => {
  it('appends the stream key to RTMP(S) server URLs', () => {
    expect(buildDestinationOutputUrl('rtmp://a.rtmp.youtube.com/live2/', 'key-1')).toBe(
      'rtmp://a.rtmp.youtube.com/live2/key-1',
    );
    expect(buildDestinationOutputUrl('rtmp://live.twitch.tv/app', 'key-2')).toBe(
      'rtmp://live.twitch.tv/app/key-2',
    );
  });

  it('passes SRT URLs through unchanged', () => {
    const srt = 'srt://gateway.example.com:9000?streamid=live&mode=caller';
    expect(buildDestinationOutputUrl(srt, 'ignored-key')).toBe(srt);
  });

  it('returns empty for an empty server URL', () => {
    expect(buildDestinationOutputUrl('', 'key')).toBe('');
  });
});
