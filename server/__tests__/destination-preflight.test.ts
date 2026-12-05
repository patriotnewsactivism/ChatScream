// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import net from 'node:net';
import { preflightDestinations, probeIngestEndpoint } from '../destinationPreflight.js';

let listener: net.Server;
let port: number;

const startListener = () =>
  new Promise<void>((resolve) => {
    listener = net.createServer((socket) => socket.end());
    listener.listen(0, '127.0.0.1', () => {
      port = (listener.address() as net.AddressInfo).port;
      resolve();
    });
  });

beforeEach(async () => {
  await startListener();
});

afterEach(
  () =>
    new Promise<void>((resolve) => {
      listener.close(() => resolve());
    }),
);

describe('probeIngestEndpoint', () => {
  it('reports a listening ingest host as reachable with latency', async () => {
    const result = await probeIngestEndpoint(`rtmp://127.0.0.1:${port}/live/`);
    expect(result.ok).toBe(true);
    expect(result.scheme).toBe('rtmp');
    expect(result.host).toBe('127.0.0.1');
    expect(result.port).toBe(port);
    expect(typeof result.latencyMs).toBe('number');
  });

  it('reports a closed port as unreachable', async () => {
    const closed = await new Promise<number>((resolve) => {
      const probe = net.createServer();
      probe.listen(0, '127.0.0.1', () => {
        const p = (probe.address() as net.AddressInfo).port;
        probe.close(() => resolve(p));
      });
    });
    const result = await probeIngestEndpoint(`rtmp://127.0.0.1:${closed}/live/`);
    expect(result.ok).toBe(false);
    expect(result.code).toBe('unreachable');
    expect(result.error).toMatch(/Could not connect/);
  });

  it('reports an invalid URL without dialing', async () => {
    const result = await probeIngestEndpoint('https://example.com/live');
    expect(result.ok).toBe(false);
    expect(result.code).toBe('invalid_url');
  });

  // NOTE: no unresolvable-host test here — this VM's egress proxy answers
  // DNS synthetically for every name, so a bogus host still "connects"
  // through the proxy and the dns_failed branch cannot be observed locally.
  // It is covered by code review: ENOTFOUND/EAI_AGAIN map to dns_failed.
});

describe('preflightDestinations', () => {
  it('marks a reachable destination with a key ready and a keyless one not ready', async () => {
    const results = await preflightDestinations([
      {
        id: 'good',
        platform: 'YouTube',
        serverUrl: `rtmp://127.0.0.1:${port}/live/`,
        streamKey: 'key-123',
      },
      { id: 'bad', platform: 'Twitch', serverUrl: 'rtmp://live.twitch.tv/app/', streamKey: '' },
    ]);
    expect(results).toHaveLength(2);
    expect(results[0].ready).toBe(true);
    expect(results[1].ready).toBe(false);
    expect(results[1].checks.find((c) => c.id === 'stream-key')?.status).toBe('fail');
  });

  it('fails the oauth-linked placeholder key', async () => {
    const [result] = await preflightDestinations([
      {
        id: 'd1',
        platform: 'YouTube',
        serverUrl: `rtmp://127.0.0.1:${port}/live/`,
        streamKey: 'oauth-linked',
      },
    ]);
    expect(result.ready).toBe(false);
  });

  it('fails a destination with no server URL', async () => {
    const [result] = await preflightDestinations([
      { id: 'd1', platform: 'LinkedIn', serverUrl: '', streamKey: 'key-1' },
    ]);
    expect(result.ready).toBe(false);
    expect(result.checks.find((c) => c.id === 'ingest-url')?.status).toBe('fail');
  });
});
