// Client-side destination preflight (Assembly Bible Phase 4, item 17).
//
// Runs before a broadcast starts (RTMPSender calls it) and on demand from
// the UI. Pure shape + state checks only — no network: URL parses, key
// present and well-formed, OAuth token fresh, no duplicate live targets.
// Reachability of the ingest host is the server's job
// (POST /api/destinations/preflight, server/destinationPreflight.js);
// this report flags when that server check has not been run.
//
// Every check carries a `fix`: preflight that only says "failed" is a dead
// end. Statuses: 'pass' | 'warn' (go-live allowed, operator should know) |
// 'fail' (go-live must not start with this destination).

import type { Destination } from '../../types';
import {
  approvalRequirementFor,
  defaultIngestUrlFor,
  eligibilityNoteFor,
  getCatalogEntry,
  parseIngestUrl,
} from './destinationCatalog';

export type PreflightStatus = 'pass' | 'warn' | 'fail';

export interface PreflightCheck {
  id: string;
  label: string;
  status: PreflightStatus;
  detail: string;
  fix: string | null;
}

export interface DestinationPreflightResult {
  destinationId: string;
  platform: string;
  name: string;
  /** False when any check failed — this destination must not go live. */
  ready: boolean;
  checks: PreflightCheck[];
}

export interface ConnectedAccountInfo {
  expiresAt?: string | Date | null;
  accountName?: string | null;
}

export interface PreflightOptions {
  /** Connected OAuth accounts by oauth platform key ('youtube', ...).
   *  When provided, token freshness is checked; when absent, an OAuth
   *  destination reports a warning instead of a failure, because the
   *  server refreshes the token when the stream key is fetched. */
  connectedAccounts?: Record<string, ConnectedAccountInfo | null | undefined>;
  /** True when the server reachability probe already ran for these
   *  destinations (POST /api/destinations/preflight). */
  serverProbeRan?: boolean;
}

const TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;

const isExpiringSoon = (expiresAt: string | Date | null | undefined): boolean => {
  if (!expiresAt) return true;
  const ms = new Date(expiresAt).getTime();
  if (!Number.isFinite(ms)) return true;
  return ms <= Date.now() + TOKEN_REFRESH_SKEW_MS;
};

const PLACEHOLDER_STREAM_KEY = 'oauth-linked';

const validateStreamKey = (key: string): PreflightCheck => {
  const trimmed = key.trim();
  if (!trimmed || trimmed === PLACEHOLDER_STREAM_KEY) {
    return {
      id: 'stream-key',
      label: 'Stream key',
      status: 'fail',
      detail:
        trimmed === PLACEHOLDER_STREAM_KEY
          ? 'Stream key was never fetched for this linked account.'
          : 'No stream key is set for this destination.',
      fix: 'Reconnect the platform account and re-pick the channel or Page so ChatScream can fetch a fresh stream key.',
    };
  }
  if (/\s/.test(trimmed)) {
    return {
      id: 'stream-key',
      label: 'Stream key',
      status: 'fail',
      detail: 'Stream key contains whitespace — it was probably pasted with a line break.',
      fix: 'Re-paste the stream key from the platform dashboard, with no spaces or line breaks.',
    };
  }
  if (/^(rtmps?:|srt:)/i.test(trimmed)) {
    return {
      id: 'stream-key',
      label: 'Stream key',
      status: 'fail',
      detail: 'The stream-key field contains a full server URL, not a key.',
      fix: 'Put the server URL in the server URL field and only the key itself in the stream-key field.',
    };
  }
  if (trimmed.length < 4) {
    return {
      id: 'stream-key',
      label: 'Stream key',
      status: 'fail',
      detail: 'Stream key looks truncated (under 4 characters).',
      fix: 'Re-paste the full stream key from the platform dashboard.',
    };
  }
  return {
    id: 'stream-key',
    label: 'Stream key',
    status: 'pass',
    detail: 'Stream key is set.',
    fix: null,
  };
};

const validateIngestUrl = (destination: Destination): PreflightCheck => {
  const entry = getCatalogEntry(destination.platform);
  const serverUrl = String(destination.serverUrl || '').trim();
  const fallback = defaultIngestUrlFor(destination.platform);

  if (!serverUrl) {
    if (fallback) {
      return {
        id: 'ingest-url',
        label: 'Ingest server',
        status: 'pass',
        detail: `No server URL set — the relay will use the platform default (${fallback}).`,
        fix: null,
      };
    }
    return {
      id: 'ingest-url',
      label: 'Ingest server',
      status: 'fail',
      detail: `${entry?.label || destination.platform} issues a per-broadcast server URL — none is set.`,
      fix: entry?.setupHint || 'Paste the RTMP server URL from the platform dashboard.',
    };
  }

  const parsed = parseIngestUrl(serverUrl);
  if (!parsed.ok) {
    return {
      id: 'ingest-url',
      label: 'Ingest server',
      status: 'fail',
      detail: parsed.error || 'Ingest server URL is invalid.',
      fix: 'Paste the RTMP server URL exactly as the platform shows it (rtmp:// or rtmps://, no key appended).',
    };
  }
  if (parsed.scheme === 'srt') {
    const hasStreamId = /[?&]streamid=/i.test(serverUrl);
    return {
      id: 'ingest-url',
      label: 'Ingest server',
      status: hasStreamId ? 'pass' : 'warn',
      detail: hasStreamId
        ? `SRT gateway ${parsed.host}:${parsed.port} with a streamid parameter.`
        : `SRT URL has no streamid parameter — most gateways route by streamid, so the gateway may not know which stream this is.`,
      fix: hasStreamId ? null : 'Add ?streamid=<your-stream-id> to the SRT URL (and &mode=caller if your gateway needs it).',
    };
  }
  return {
    id: 'ingest-url',
    label: 'Ingest server',
    status: 'pass',
    detail: `Ingest server ${parsed.host}:${parsed.port} (${String(parsed.scheme || 'rtmp').toUpperCase()}).`,
    fix: null,
  };
};

/**
 * Preflight one destination. Pure: reads only the destination record and
 * the optional connected-account map.
 */
export const preflightDestination = (
  destination: Destination,
  options: PreflightOptions = {},
): DestinationPreflightResult => {
  const checks: PreflightCheck[] = [];
  const entry = getCatalogEntry(destination.platform);

  checks.push(validateIngestUrl(destination));

  // SRT carries its key inside the URL; every other destination needs one.
  if (entry?.key === 'srt') {
    checks.push({
      id: 'stream-key',
      label: 'Stream key',
      status: 'pass',
      detail: 'SRT destinations carry the key inside the URL (streamid) — no separate key.',
      fix: null,
    });
  } else {
    checks.push(validateStreamKey(destination.streamKey || ''));
  }

  if (destination.authType === 'oauth' && entry?.oauthPlatform) {
    const account = options.connectedAccounts?.[entry.oauthPlatform];
    if (account && account.expiresAt) {
      checks.push({
        id: 'oauth-token',
        label: 'Account token',
        status: isExpiringSoon(account.expiresAt) ? 'warn' : 'pass',
        detail: isExpiringSoon(account.expiresAt)
          ? `Access token for ${account.accountName || entry.label} expires soon — it will be refreshed when the broadcast starts.`
          : `Access token for ${account.accountName || entry.label} is valid.`,
        fix: isExpiringSoon(account.expiresAt)
          ? 'If the broadcast fails to start, reconnect the account.'
          : null,
      });
    } else if (account) {
      checks.push({
        id: 'oauth-token',
        label: 'Account token',
        status: 'warn',
        detail: `No token expiry is recorded for ${entry.label} — the server will refresh it when the broadcast starts.`,
        fix: 'If the broadcast fails to start, reconnect the account.',
      });
    } else {
      checks.push({
        id: 'oauth-token',
        label: 'Account token',
        status: 'warn',
        detail: `No connected ${entry.label} account was found in this session — the server will refresh the stored token when the broadcast starts.`,
        fix: 'If the broadcast fails to start, reconnect the account.',
      });
    }
  }

  const approval = approvalRequirementFor(destination.platform);
  if (approval) {
    checks.push({
      id: 'platform-approval',
      label: 'Platform approval',
      status: 'warn',
      detail: `${entry?.label || destination.platform} needs platform approval or account eligibility outside ChatScream: ${approval}`,
      fix: 'Complete the platform approval step, then re-run preflight.',
    });
  }

  const eligibility = eligibilityNoteFor(destination.platform);
  if (eligibility && !approval) {
    checks.push({
      id: 'account-eligibility',
      label: 'Account eligibility',
      status: 'warn',
      detail: eligibility,
      fix: null,
    });
  }

  if (!options.serverProbeRan) {
    checks.push({
      id: 'server-probe',
      label: 'Ingest reachability',
      status: 'warn',
      detail: 'Ingest reachability has not been probed from the relay yet — shape checks only.',
      fix: 'Run the server preflight (POST /api/destinations/preflight) before going live.',
    });
  }

  return {
    destinationId: destination.id,
    platform: destination.platform,
    name: destination.name,
    ready: checks.every((c) => c.status !== 'fail'),
    checks,
  };
};

/**
 * Preflight a whole broadcast's destinations, including the cross-cutting
 * check for the same platform enabled twice (two YouTube destinations
 * would fight over one channel's ingest).
 */
export const runDestinationPreflight = (
  destinations: Destination[],
  options: PreflightOptions = {},
): DestinationPreflightResult[] => {
  const enabled = destinations.filter((d) => d.isEnabled);
  const seen = new Map<string, number>();
  for (const d of enabled) {
    seen.set(d.platform, (seen.get(d.platform) || 0) + 1);
  }
  return enabled.map((destination) => {
    const result = preflightDestination(destination, options);
    if ((seen.get(destination.platform) || 0) > 1) {
      result.checks.push({
        id: 'duplicate-platform',
        label: 'Duplicate destination',
        status: 'warn',
        detail: `${destination.platform} is enabled ${seen.get(destination.platform)} times in this broadcast — each target needs its own channel/Page and key.`,
        fix: 'Disable the duplicate, or point it at a different channel/Page with its own stream key.',
      });
    }
    return result;
  });
};

/** One-line summary for a preflight report, for logs and the UI. */
export const summarizePreflight = (results: DestinationPreflightResult[]): string => {
  const ready = results.filter((r) => r.ready).length;
  const failed = results
    .filter((r) => !r.ready)
    .map((r) => {
      const firstFail = r.checks.find((c) => c.status === 'fail');
      return `${r.name}: ${firstFail?.detail || 'not ready'}`;
    });
  const base = `${ready}/${results.length} destination(s) ready`;
  return failed.length ? `${base} — ${failed.join('; ')}` : base;
};
