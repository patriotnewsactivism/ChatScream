// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  isPublicIp,
  validateRtmpDestination,
} from '../services/rtmpDestinationValidator.js';

const publicLookup = async () => ['93.184.216.34'];
const privateLookup = async () => ['10.0.0.5'];
const metadataLookup = async () => ['169.254.169.254'];
const mixedLookup = async () => ['93.184.216.34', '192.168.1.1'];
const failingLookup = async () => {
  throw new Error('ENOTFOUND');
};

describe('isPublicIp', () => {
  it('accepts public v4 and v6 addresses', () => {
    expect(isPublicIp('8.8.8.8')).toBe(true);
    expect(isPublicIp('93.184.216.34')).toBe(true);
    expect(isPublicIp('2606:4700:4700::1111')).toBe(true);
  });

  it('rejects loopback, private, link-local, and metadata ranges', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '169.254.169.254',
      '0.0.0.0',
      '100.64.0.1',
      '198.18.0.1',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      'fe80::1',
      'fc00::1',
      'fd00::1',
      '2001:db8::1',
      '::',
      '::ffff:10.0.0.1',
    ]) {
      expect(isPublicIp(ip), ip).toBe(false);
    }
  });

  it('rejects malformed input', () => {
    expect(isPublicIp('')).toBe(false);
    expect(isPublicIp('not-an-ip')).toBe(false);
    expect(isPublicIp('999.1.1.1')).toBe(false);
    expect(isPublicIp(null)).toBe(false);
  });
});

describe('validateRtmpDestination', () => {
  it('accepts a public rtmp/rtmps destination with a plain stream key', async () => {
    const result = await validateRtmpDestination(
      { serverUrl: 'rtmp://live.example.com/app/', streamKey: 'abc-123_XYZ' },
      { lookup: publicLookup },
    );
    expect(result.ok).toBe(true);
    expect(result.url).toBe('rtmp://live.example.com/app/');
  });

  it('accepts rtmps with an explicit port', async () => {
    const result = await validateRtmpDestination(
      { serverUrl: 'rtmps://live.example.com:443/app', streamKey: 'key1' },
      { lookup: publicLookup },
    );
    expect(result.ok).toBe(true);
    expect(result.url).toBe('rtmps://live.example.com:443/app/');
  });

  it('rejects non-rtmp schemes', async () => {
    for (const serverUrl of [
      'http://live.example.com/app',
      'https://live.example.com/app',
      'file:///etc/passwd',
      'rtmp://live.example.com/app', // control: valid scheme is fine, tested below
    ]) {
      const result = await validateRtmpDestination({ serverUrl, streamKey: 'k' }, { lookup: publicLookup });
      if (serverUrl.startsWith('rtmp://')) expect(result.ok).toBe(true);
      else expect(result.ok).toBe(false);
    }
  });

  it('rejects credentials and fragments in the URL', async () => {
    expect(
      (await validateRtmpDestination(
        { serverUrl: 'rtmp://user:pass@live.example.com/app', streamKey: 'k' },
        { lookup: publicLookup },
      )).ok,
    ).toBe(false);
    expect(
      (await validateRtmpDestination(
        { serverUrl: 'rtmp://live.example.com/app#frag', streamKey: 'k' },
        { lookup: publicLookup },
      )).ok,
    ).toBe(false);
  });

  it('rejects hosts resolving to private / link-local / metadata IPs', async () => {
    for (const lookup of [privateLookup, metadataLookup, mixedLookup]) {
      const result = await validateRtmpDestination(
        { serverUrl: 'rtmp://internal.example.com/app', streamKey: 'k' },
        { lookup },
      );
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/internal or reserved/);
    }
  });

  it('allows private hosts only with the explicit dev/test escape hatch', async () => {
    const blocked = await validateRtmpDestination(
      { serverUrl: 'rtmp://127.0.0.1:1935/live', streamKey: 'k' },
      { lookup: async () => ['127.0.0.1'] },
    );
    expect(blocked.ok).toBe(false);
    const allowed = await validateRtmpDestination(
      { serverUrl: 'rtmp://127.0.0.1:1935/live', streamKey: 'k' },
      { lookup: async () => ['127.0.0.1'], allowPrivate: true },
    );
    expect(allowed.ok).toBe(true);
    expect(allowed.url).toBe('rtmp://127.0.0.1:1935/live/');
  });

  it('rejects unresolvable hosts', async () => {
    const result = await validateRtmpDestination(
      { serverUrl: 'rtmp://does-not-exist.invalid/app', streamKey: 'k' },
      { lookup: failingLookup },
    );
    expect(result.ok).toBe(false);
  });

  it('rejects stream keys that could rewrite the URL', async () => {
    for (const streamKey of ['key?x=1', 'key#frag', 'a/b', 'has space', 'ke\ny', '', 'a'.repeat(257)]) {
      const result = await validateRtmpDestination(
        { serverUrl: 'rtmp://live.example.com/app', streamKey },
        { lookup: publicLookup },
      );
      expect(result.ok, JSON.stringify(streamKey)).toBe(false);
    }
  });

  it('rejects missing URL or key', async () => {
    expect((await validateRtmpDestination({ serverUrl: '', streamKey: 'k' }, { lookup: publicLookup })).ok).toBe(false);
    expect((await validateRtmpDestination({ serverUrl: 'rtmp://live.example.com/app', streamKey: '' }, { lookup: publicLookup })).ok).toBe(false);
  });
});
