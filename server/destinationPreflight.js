// Server-side destination preflight (Assembly Bible Phase 4, item 17).
//
// The client-side preflight (services/destinations/destinationPreflight.ts)
// validates shape — URL parses, key present, token fresh. This module does
// the part a browser cannot: resolve the ingest host and open a real TCP
// connection to it, so "the ingest server is unreachable from our relay"
// is caught before going live instead of mid-broadcast.
//
// A successful TCP connect proves the host:port accepts connections. It does
// NOT prove the platform will accept this stream key — only a real RTMP
// handshake with a valid key proves that, and that happens at broadcast
// start, where the relay reports it per destination.

import net from 'node:net';
import { parseIngestUrl } from '../shared/destinationCatalog.js';

export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 5000;

/**
 * Resolve + TCP-connect to one ingest URL.
 * Returns `{ ok, scheme, host, port, latencyMs, error?, code? }`.
 * `code` is a stable machine code for the UI to map to guidance:
 * `invalid_url` | `dns_failed` | `unreachable` | `timeout`.
 */
export const probeIngestEndpoint = (serverUrl, { timeoutMs = DEFAULT_PREFLIGHT_TIMEOUT_MS } = {}) =>
  new Promise((resolve) => {
    const parsed = parseIngestUrl(serverUrl);
    if (!parsed.ok) {
      resolve({
        ok: false,
        scheme: null,
        host: null,
        port: null,
        latencyMs: null,
        error: parsed.error,
        code: 'invalid_url',
      });
      return;
    }
    const startedAt = Date.now();
    const timer = setTimeout(() => {
      socket.destroy();
      resolve({
        ok: false,
        scheme: parsed.scheme,
        host: parsed.host,
        port: parsed.port,
        latencyMs: Date.now() - startedAt,
        error: `Timed out connecting to ${parsed.host}:${parsed.port} after ${timeoutMs}ms — the ingest server may be down or blocked by a firewall.`,
        code: 'timeout',
      });
    }, timeoutMs);
    // Unref so a hung probe can never hold the process open.
    if (typeof timer.unref === 'function') timer.unref();

    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const socket = net.connect({ host: parsed.host, port: parsed.port });
    socket.once('connect', () => {
      const latencyMs = Date.now() - startedAt;
      socket.destroy();
      settle({
        ok: true,
        scheme: parsed.scheme,
        host: parsed.host,
        port: parsed.port,
        latencyMs,
        error: null,
        code: null,
      });
    });
    socket.once('error', (error) => {
      const code = error?.code;
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
        settle({
          ok: false,
          scheme: parsed.scheme,
          host: parsed.host,
          port: parsed.port,
          latencyMs: Date.now() - startedAt,
          error: `Could not resolve ingest host ${parsed.host} — check the server URL for a typo.`,
          code: 'dns_failed',
        });
        return;
      }
      settle({
        ok: false,
        scheme: parsed.scheme,
        host: parsed.host,
        port: parsed.port,
        latencyMs: Date.now() - startedAt,
        error: `Could not connect to ${parsed.host}:${parsed.port} (${error?.message || 'connection failed'}) — the ingest server may be down or the port blocked.`,
        code: 'unreachable',
      });
    });
  });

/**
 * Preflight a whole destination list. `destinations` are the client-side
 * Destination records (id/platform/name/serverUrl/streamKey). Pure shape
 * checks run first; only destinations with a parseable URL get a live TCP
 * probe, so one bad entry never blocks the report for the rest.
 */
export const preflightDestinations = async (destinations, options = {}) => {
  const results = [];
  for (const dest of Array.isArray(destinations) ? destinations : []) {
    const id = String(dest?.id || '');
    const platform = String(dest?.platform || dest?.name || 'destination');
    const serverUrl = String(dest?.serverUrl || '').trim();
    const streamKey = String(dest?.streamKey || '').trim();
    const checks = [];

    if (!serverUrl) {
      checks.push({
        id: 'ingest-url',
        status: 'fail',
        detail: 'No ingest server URL is set for this destination.',
        fix: 'Enter the RTMP server URL from the platform dashboard, or connect the account so ChatScream can fetch it.',
      });
    } else {
      const probe = await probeIngestEndpoint(serverUrl, options);
      checks.push({
        id: 'ingest-reachable',
        status: probe.ok ? 'pass' : 'fail',
        detail: probe.ok
          ? `Ingest server ${probe.host}:${probe.port} reachable (${probe.latencyMs}ms).`
          : probe.error,
        fix: probe.ok
          ? null
          : 'Check the server URL for typos, and confirm the relay host can reach the platform ingest network.',
        code: probe.code,
      });
    }

    if (!streamKey || streamKey === 'oauth-linked') {
      checks.push({
        id: 'stream-key',
        status: 'fail',
        detail: streamKey === 'oauth-linked'
          ? 'Stream key was never fetched for this linked account.'
          : 'No stream key is set for this destination.',
        fix: 'Reconnect the platform account and re-pick the channel/Page so ChatScream can fetch a fresh stream key.',
      });
    } else {
      checks.push({
        id: 'stream-key',
        status: 'pass',
        detail: 'Stream key is set.',
        fix: null,
      });
    }

    results.push({
      id,
      platform,
      ready: checks.every((c) => c.status !== 'fail'),
      checks,
    });
  }
  return results;
};
