// Human-readable destination errors (Assembly Bible Phase 4, item 17).
//
// The relay reports destination failures as raw FFmpeg stderr lines
// ("Connection refused", "401 Unauthorized", "Relay process exited with
// code 1"). Those are accurate and useless to a creator mid-broadcast.
// This maps the raw line to a stable code, a plain-language summary, and
// the fix — and says whether an automatic retry can help, so the router
// only retries failures that retrying can actually fix.

export interface ExplainedDestinationError {
  /** Stable machine code: 'auth' | 'unreachable' | 'invalid_key' |
   *  'no_server_url' | 'denied' | 'relay_failed' | 'unknown'. */
  code: string;
  summary: string;
  /** What the creator should do, or null when there is nothing to do. */
  fix: string | null;
  /** True when an automatic retry has a realistic chance of succeeding. */
  retryable: boolean;
}

const PLATFORM_INGEST_HELP: Record<string, string> = {
  YouTube: 'YouTube Studio → Go Live → Stream settings',
  Facebook: 'the Facebook Page → Live Producer',
  Twitch: 'the Twitch Creator Dashboard → Settings → Stream',
  TikTok: 'TikTok LIVE Center / LIVE Studio',
  Kick: 'the Kick Creator Dashboard',
  Rumble: 'the Rumble creator dashboard',
  LinkedIn: 'LinkedIn Live event setup',
  Instagram: 'Instagram Live Producer',
};

const keyHelp = (platform: string): string =>
  PLATFORM_INGEST_HELP[platform] ||
  'the platform dashboard where the stream key is issued';

/**
 * Explain a raw destination failure. Never throws; unknown lines map to
 * 'unknown' with the raw line preserved as the summary so nothing is lost.
 */
export const explainDestinationError = (
  platform: string,
  rawMessage: string | null | undefined,
): ExplainedDestinationError => {
  const raw = String(rawMessage || '').trim();
  const lower = raw.toLowerCase();

  if (!raw) {
    return {
      code: 'unknown',
      summary: `${platform} connection failed with no error detail.`,
      fix: 'Check the destination settings and try again; if it repeats, re-run preflight.',
      retryable: true,
    };
  }

  if (/no rtmp server url configured/i.test(raw)) {
    return {
      code: 'no_server_url',
      summary: `${platform} has no ingest server URL configured.`,
      fix: 'Enter the RTMP server URL from the platform dashboard, or connect the account so ChatScream can fetch it.',
      retryable: false,
    };
  }

  if (/connection refused/i.test(lower)) {
    return {
      code: 'unreachable',
      summary: `${platform} ingest server refused the connection — it may be down or the address may be wrong.`,
      fix: 'Verify the server URL in the destination settings, then re-run preflight to check reachability.',
      retryable: true,
    };
  }

  if (/connection timed out|timed out|timeout/i.test(lower)) {
    return {
      code: 'unreachable',
      summary: `${platform} ingest server did not answer in time.`,
      fix: 'Check the network path to the ingest server and re-run preflight; a brief outage usually clears on retry.',
      retryable: true,
    };
  }

  if (/could not resolve|failed to resolve|name or service not known|nodename nor servname/i.test(lower)) {
    return {
      code: 'unreachable',
      summary: `${platform} ingest host could not be resolved (DNS failure).`,
      fix: 'Check the server URL for a typo in the host name.',
      retryable: false,
    };
  }

  if (/401|403|unauthorized|forbidden|authentication failed/i.test(lower)) {
    return {
      code: 'auth',
      summary: `${platform} rejected the connection — the stream key or account token was not accepted.`,
      fix: `Fetch a fresh stream key from ${keyHelp(platform)} and update the destination. If the account is OAuth-linked, reconnect it.`,
      retryable: false,
    };
  }

  if (/invalid.*stream key|stream key|bad key|wrong.*key/i.test(lower)) {
    return {
      code: 'invalid_key',
      summary: `${platform} rejected the stream key.`,
      fix: `Copy a fresh stream key from ${keyHelp(platform)} — keys rotate, and an old or mistyped key is rejected.`,
      retryable: false,
    };
  }

  if (/relay process exited|ffmpeg failed/i.test(lower)) {
    return {
      code: 'relay_failed',
      summary: `${platform} relay process stopped unexpectedly (${raw}).`,
      fix: 'Retry the destination; if it keeps failing, check the relay logs for the FFmpeg error line.',
      retryable: true,
    };
  }

  if (/broadcast session is no longer live|unknown_session/i.test(lower)) {
    return {
      code: 'unknown',
      summary: 'The broadcast session ended on the relay.',
      fix: 'Start a new broadcast.',
      retryable: false,
    };
  }

  return {
    code: 'unknown',
    summary: `${platform}: ${raw}`,
    fix: 'Check the destination settings and re-run preflight; the relay log holds the full FFmpeg output.',
    retryable: true,
  };
};
