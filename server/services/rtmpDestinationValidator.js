/**
 * rtmpDestinationValidator — SSRF guard for custom RTMP destinations.
 *
 * The relay spawns FFmpeg against a server URL the director supplies
 * (custom RTMP). Without validation that URL can point at the internal
 * network (localhost, RFC 1918, link-local incl. cloud metadata
 * 169.254.169.254) and turn the relay into an SSRF / internal-port-scan
 * proxy. This module validates a destination before any FFmpeg process
 * is spawned:
 *
 *  - scheme must be rtmp:// or rtmps:// (no http, no file, no gopher…)
 *  - no userinfo, no fragment
 *  - every IP the hostname resolves to must be a public unicast address
 *    (rejects loopback, private, link-local, multicast, unspecified,
 *    reserved, and ULA/CG NAT ranges, v4 and v6)
 *  - stream key must be a plain token (no URL delimiters, whitespace,
 *    or control characters — a key containing `?`, `#` or `/` would
 *    rewrite the URL FFmpeg connects to)
 *
 * Residual risk (documented, not fixable from here): DNS is resolved at
 * validation time and again by FFmpeg at connect time, so a rebinding
 * hostname could resolve differently between the two lookups (TOCTOU).
 * The relay re-validates immediately before spawn to shrink that window;
 * a fully airtight fix needs FFmpeg to connect to a pinned IP, which it
 * does not support for RTMP. Treat unknown/custom hosts as untrusted
 * accordingly and keep the relay on a network segment with no sensitive
 * internal services reachable from it.
 *
 * Pure logic + injectable DNS lookup, so it is unit-testable without
 * network access.
 */

import dns from 'node:dns';

const ALLOWED_SCHEMES = new Set(['rtmp:', 'rtmps:']);

/** Stream keys are opaque tokens: 1–256 chars, no URL syntax inside. */
const STREAM_KEY_PATTERN = /^[A-Za-z0-9._\-~+=]{1,256}$/;

/** Standalone stream-key check (also used for built-in platform URLs). */
export const isValidStreamKey = (key) => STREAM_KEY_PATTERN.test(String(key || '').trim());

/**
 * Is this IP address a public unicast address? Anything else (private,
 * loopback, link-local, multicast, reserved, unspecified) is rejected.
 * Handles IPv4 dotted quads and IPv6 (compressed or full).
 */
export const isPublicIp = (ip) => {
  if (typeof ip !== 'string' || !ip) return false;
  const value = ip.trim();
  // IPv6 (contains ':').
  if (value.includes(':')) return isPublicIpv6(value);
  return isPublicIpv4(value);
};

const ipv4Parts = (value) => {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const nums = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    nums.push(n);
  }
  return nums;
};

const isPublicIpv4 = (value) => {
  const [a, b] = ipv4Parts(value) || [];
  if (a === undefined) return false;
  if (a === 0) return false; // 0.0.0.0/8 "this network"
  if (a === 10) return false; // 10/8 private
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64/10 CG NAT
  if (a === 127) return false; // 127/8 loopback
  if (a === 169 && b === 254) return false; // 169.254/16 link-local (incl. cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16/12 private
  if (a === 192 && b === 0 && value.startsWith('192.0.0.')) return false; // 192.0.0/24 IETF assignments
  if (a === 192 && b === 0 && value.startsWith('192.0.2.')) return false; // 192.0.2/24 TEST-NET-1
  if (a === 192 && b === 88 && value.startsWith('192.88.99.')) return false; // 192.88.99/24 deprecated
  if (a === 192 && b === 168) return false; // 192.168/16 private
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18/15 benchmarking
  if (a === 198 && b === 51 && value.startsWith('198.51.100.')) return false; // TEST-NET-2
  if (a === 203 && b === 0 && value.startsWith('203.0.113.')) return false; // TEST-NET-3
  if (a >= 224) return false; // 224/4 multicast + 240/4 reserved
  if (a === 255) return false; // broadcast
  return true;
};

/** Expand a possibly-compressed IPv6 address into 8 hextets. */
const expandIpv6 = (value) => {
  const addr = value.split('%')[0]; // strip zone id (fe80::1%eth0)
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parseGroup = (group) => {
    if (!group) return [];
    return group.split(':').map((h) => {
      if (!/^[0-9a-fA-F]{1,4}$/.test(h)) return NaN;
      return Number.parseInt(h, 16);
    });
  };
  const head = parseGroup(halves[0] || '');
  const tail = halves.length === 2 ? parseGroup(halves[1] || '') : [];
  if (head.some(Number.isNaN) || tail.some(Number.isNaN)) return null;
  if (halves.length === 1) {
    if (head.length !== 8) return null;
    return head;
  }
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  return [...head, ...Array(missing).fill(0), ...tail];
};

const isPublicIpv6 = (value) => {
  const groups = expandIpv6(value);
  if (!groups) return false;
  const [g0, g1] = groups;
  if (groups.every((g) => g === 0)) return false; // ::
  if (g0 === 0 && groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return false; // ::1 loopback
  if ((g0 & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((g0 & 0xfe00) === 0xfc00) return false; // fc00::/7 unique-local
  if (g0 === 0x2001 && g1 === 0x0002) return false; // 2001:2::/48 benchmarking
  if (g0 === 0x2001 && g1 === 0x000a) return false; // 2001:10::/28 ORCHID (deprecated)
  if (g0 === 0x2001 && g1 === 0xdb8) return false; // 2001:db8::/32 documentation
  if ((g0 & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  if ((g0 & 0xfe00) === 0xfe00) return false; // fe00::/8 site-local (deprecated)
  // IPv4-mapped / compatible forms (::ffff:a.b.c.d): judge the embedded v4.
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const a = (groups[6] >> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >> 8) & 0xff;
    const d = groups[7] & 0xff;
    return isPublicIpv4(`${a}.${b}.${c}.${d}`);
  }
  return true;
};

const defaultLookup = (hostname) =>
  new Promise((resolve, reject) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses.map((entry) => entry.address));
    });
  });

/**
 * Validate one custom RTMP destination.
 * Returns `{ ok: true, url }` with the normalized `rtmp(s)://host[:port]/path`
 * FFmpeg should connect to, or `{ ok: false, error }` with a message safe
 * to surface to the director (no resolved IPs, no internals).
 *
 * `allowPrivate` is a dev/test escape hatch only (RELAY_ALLOW_PRIVATE_RTMP):
 * it skips the public-IP check so a local RTMP server (127.0.0.1, LAN)
 * can be used as a destination. It must never be set in production.
 */
export const validateRtmpDestination = async (
  { serverUrl, streamKey } = {},
  { lookup = defaultLookup, allowPrivate = false } = {},
) => {
  const rawUrl = String(serverUrl || '').trim();
  const key = String(streamKey || '').trim();
  if (!rawUrl) return { ok: false, error: 'No RTMP server URL configured.' };
  if (!key) return { ok: false, error: 'No stream key configured.' };
  if (!isValidStreamKey(key)) {
    return {
      ok: false,
      error: 'Stream key contains characters that are not allowed (letters, digits, . _ - ~ + = only).',
    };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'RTMP server URL is not a valid URL.' };
  }
  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    return { ok: false, error: 'RTMP server URL must use rtmp:// or rtmps://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'RTMP server URL must not contain credentials.' };
  }
  if (parsed.hash) {
    return { ok: false, error: 'RTMP server URL must not contain a fragment.' };
  }
  const hostname = parsed.hostname;
  if (!hostname) return { ok: false, error: 'RTMP server URL has no host.' };
  if (parsed.port) {
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, error: 'RTMP server URL has an invalid port.' };
    }
  }

  let addresses;
  try {
    addresses = await lookup(hostname);
  } catch {
    return { ok: false, error: 'RTMP server hostname could not be resolved.' };
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { ok: false, error: 'RTMP server hostname could not be resolved.' };
  }
  for (const address of addresses) {
    if (!allowPrivate && !isPublicIp(address)) {
      return {
        ok: false,
        error: 'RTMP server resolves to an internal or reserved address; custom destinations must point at a public streaming host.',
      };
    }
  }

  // Normalized URL: scheme + host (+ port) + path, no query/fragment.
  // The stream key is appended by the caller as the final path segment.
  const normalized = `${parsed.protocol}//${hostname}${parsed.port ? `:${parsed.port}` : ''}${parsed.pathname.replace(/\/*$/, '/')}`;
  return { ok: true, url: normalized };
};
