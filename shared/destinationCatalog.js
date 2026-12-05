// Multistreaming destination catalog (Assembly Bible Phase 4, item 17).
//
// Single source of truth for every destination ChatScream can stream to.
// Both the browser studio (services/destinations/*) and the relay
// (server/relay.js) import this module, so the ingest URLs the UI shows,
// the preflight checks validate, and the relay dials can never drift apart.
//
// Honesty rule: a destination whose ingest path depends on the platform
// approving the account or issuing a per-broadcast URL has
// `defaultIngestUrl: null` and says so in `requiresApproval` / `setupHint`.
// Nothing here claims an integration works live without credentials —
// platform approval and account eligibility remain external dependencies.

/**
 * One destination. `key` is the stable machine key used in API payloads
 * and the relay; `platform` matches the `Platform` enum value in types.ts.
 */
export const DESTINATION_DEFINITIONS = Object.freeze([
  Object.freeze({
    key: 'youtube',
    platform: 'YouTube',
    label: 'YouTube',
    auth: 'oauth',
    oauthPlatform: 'youtube',
    defaultIngestUrl: 'rtmp://a.rtmp.youtube.com/live2/',
    streamKeySource: 'oauth',
    chat: 'api',
    requiresApproval: null,
    eligibility:
      'Channel must be verified and live streaming enabled (first-time enablement can take up to 24 hours).',
    setupHint:
      'Connect the Google account, pick the channel, and ChatScream fetches the reusable stream key from the YouTube Live Streaming API.',
  }),
  Object.freeze({
    key: 'facebook',
    platform: 'Facebook',
    label: 'Facebook',
    auth: 'oauth',
    oauthPlatform: 'facebook',
    defaultIngestUrl: 'rtmps://live-api-s.facebook.com:443/rtmp/',
    streamKeySource: 'oauth',
    chat: 'api',
    requiresApproval:
      'Meta App Review for the Page permissions (pages_show_list, pages_read_engagement, pages_manage_posts).',
    eligibility:
      'Page-only: personal-profile broadcasting is not supported. The account must manage at least one Facebook Page eligible for Facebook Live.',
    setupHint:
      'Connect Facebook, pick a managed Page, and ChatScream creates a LiveVideo on that Page and reads back its RTMPS URL and stream key.',
  }),
  Object.freeze({
    key: 'twitch',
    platform: 'Twitch',
    label: 'Twitch',
    auth: 'oauth',
    oauthPlatform: 'twitch',
    defaultIngestUrl: 'rtmp://live.twitch.tv/app/',
    streamKeySource: 'oauth',
    chat: 'irc',
    requiresApproval: null,
    eligibility:
      'No platform approval beyond a registered Twitch application; the stream key needs the channel:read:stream_key scope.',
    setupHint:
      'Connect Twitch and ChatScream fetches the stream key from the Helix streams/key endpoint.',
  }),
  Object.freeze({
    key: 'tiktok',
    platform: 'TikTok',
    label: 'TikTok',
    auth: 'oauth-or-manual',
    oauthPlatform: 'tiktok',
    defaultIngestUrl: 'rtmp://push.tiktokv.com/live/',
    streamKeySource: 'manual',
    chat: 'none',
    requiresApproval:
      'TikTok LIVE access and an approved LIVE integration (live.room.manage scope).',
    eligibility:
      'Most accounts must apply for TikTok LIVE access first; without it TikTok issues no stream key.',
    setupHint:
      'Paste the RTMP stream key from TikTok LIVE Center / LIVE Studio. OAuth connect is available once the TikTok app is approved for LIVE scopes.',
  }),
  Object.freeze({
    key: 'kick',
    platform: 'Kick',
    label: 'Kick',
    auth: 'manual',
    oauthPlatform: null,
    defaultIngestUrl: 'rtmps://fa723fc1b171.global-contribute.live-video.net:443/app/',
    streamKeySource: 'manual',
    chat: 'none',
    requiresApproval: null,
    eligibility:
      'Kick requires a verified creator account to stream; the key comes from the Kick Creator Dashboard.',
    setupHint:
      'Copy the stream key from the Kick Creator Dashboard. There is no Kick OAuth client in ChatScream yet, so this destination is manual RTMP only.',
  }),
  Object.freeze({
    key: 'rumble',
    platform: 'Rumble',
    label: 'Rumble',
    auth: 'manual',
    oauthPlatform: null,
    defaultIngestUrl: 'rtmp://live-ingest.rumble.com/live/',
    streamKeySource: 'manual',
    chat: 'none',
    requiresApproval: null,
    eligibility:
      'Livestreaming availability depends on the account standing; the key comes from the Rumble creator dashboard.',
    setupHint:
      'Copy the stream key from Rumble. There is no Rumble OAuth client in ChatScream, so this destination is manual RTMP only.',
  }),
  Object.freeze({
    key: 'linkedin',
    platform: 'LinkedIn',
    label: 'LinkedIn',
    auth: 'manual',
    oauthPlatform: null,
    defaultIngestUrl: null,
    streamKeySource: 'manual',
    chat: 'none',
    requiresApproval:
      'LinkedIn Live access is application-gated: the account must be approved for LinkedIn Live.',
    eligibility:
      'LinkedIn issues a fresh RTMP URL and stream key per broadcast; there is no stable ingest URL to default to.',
    setupHint:
      'Create the LinkedIn Live event first, then paste the per-broadcast RTMP URL and stream key LinkedIn issues for it.',
  }),
  Object.freeze({
    key: 'instagram',
    platform: 'Instagram',
    label: 'Instagram',
    auth: 'manual',
    oauthPlatform: null,
    defaultIngestUrl: null,
    streamKeySource: 'manual',
    chat: 'none',
    requiresApproval:
      'Instagram Live Producer integration is available to eligible accounts only.',
    eligibility:
      'Instagram issues a fresh RTMP URL and stream key per broadcast in Live Producer; there is no stable ingest URL to default to.',
    setupHint:
      'Start a Live Producer broadcast in Instagram, then paste the per-broadcast RTMP URL and stream key it issues.',
  }),
  Object.freeze({
    key: 'x',
    platform: 'X (Twitter)',
    label: 'X (Twitter)',
    auth: 'manual',
    oauthPlatform: null,
    defaultIngestUrl: null,
    streamKeySource: 'manual',
    chat: 'none',
    requiresApproval: null,
    eligibility:
      'X issues the RTMP server URL and stream key per account from Media Studio (Producer).',
    setupHint:
      'Copy the RTMP server URL and stream key from X Media Studio → Producer. There is no stable ingest URL to default to.',
  }),
  Object.freeze({
    key: 'custom_rtmp',
    platform: 'Custom RTMP',
    label: 'Custom RTMP',
    auth: 'manual',
    oauthPlatform: null,
    defaultIngestUrl: null,
    streamKeySource: 'manual',
    chat: 'none',
    requiresApproval: null,
    eligibility: null,
    setupHint:
      'Any RTMP/RTMPS server that accepts a stream key: paste its server URL and key.',
  }),
  Object.freeze({
    key: 'srt',
    platform: 'SRT',
    label: 'SRT contribution gateway',
    auth: 'manual',
    oauthPlatform: null,
    defaultIngestUrl: null,
    streamKeySource: 'none',
    chat: 'none',
    requiresApproval: null,
    eligibility:
      'Requires your own SRT ingest/output gateway (or a contribution partner that accepts SRT). ChatScream hands the full srt:// URL to FFmpeg unchanged.',
    setupHint:
      'Paste the complete srt:// URL, including host, port, and streamid/mode parameters (e.g. srt://gateway.example.com:9000?streamid=chatscream-live&mode=caller). No separate stream key is appended.',
  }),
]);

/** OAuth platforms ChatScream has a client-side connect flow for. */
export const DESTINATION_OAUTH_PLATFORMS = Object.freeze(
  DESTINATION_DEFINITIONS.filter((d) => d.oauthPlatform).map((d) => d.oauthPlatform),
);

const byKey = new Map(DESTINATION_DEFINITIONS.map((d) => [d.key, d]));
const byPlatform = new Map(
  DESTINATION_DEFINITIONS.map((d) => [String(d.platform).toLowerCase(), d]),
);

/**
 * Look a destination up by catalog key ('youtube'), Platform enum value
 * ('YouTube'), or label — case-insensitive. Returns null when unknown.
 */
export const getDestinationDefinition = (keyOrPlatform) => {
  const needle = String(keyOrPlatform || '').trim().toLowerCase();
  if (!needle) return null;
  return byKey.get(needle) || byPlatform.get(needle) || null;
};

/** Stable default ingest URL for a destination, or null when the platform
 *  issues per-broadcast URLs (LinkedIn, Instagram, X) or the user supplies
 *  their own (Custom RTMP, SRT). */
export const resolveDefaultIngestUrl = (keyOrPlatform) =>
  getDestinationDefinition(keyOrPlatform)?.defaultIngestUrl || null;

/** True when connecting this destination needs platform approval or an
 *  account-eligibility step outside ChatScream. */
export const destinationRequiresApproval = (keyOrPlatform) =>
  Boolean(getDestinationDefinition(keyOrPlatform)?.requiresApproval);

/**
 * Parse an ingest URL into its parts. Accepts rtmp://, rtmps:// and srt://.
 * Returns `{ ok: false, error }` with a human-readable reason instead of
 * throwing, so preflight can surface the exact problem.
 */
export const parseIngestUrl = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return { ok: false, error: 'No ingest server URL is set.' };
  if (/\s/.test(raw)) {
    return { ok: false, error: 'Ingest server URL contains whitespace — check for a pasted line break.' };
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: `Ingest server URL is not a valid URL: ${raw}` };
  }
  const scheme = url.protocol.replace(':', '').toLowerCase();
  if (!['rtmp', 'rtmps', 'srt'].includes(scheme)) {
    return {
      ok: false,
      error: `Ingest URL must use rtmp://, rtmps:// or srt:// — got ${url.protocol}.`,
    };
  }
  if (!url.hostname) return { ok: false, error: 'Ingest server URL has no host.' };
  const defaultPort = scheme === 'rtmps' ? 443 : scheme === 'srt' ? 9000 : 1935;
  const port = url.port ? Number(url.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: `Ingest server URL has an invalid port: ${url.port}.` };
  }
  return {
    ok: true,
    scheme,
    host: url.hostname,
    port,
    path: url.pathname || '/',
    query: url.search || '',
    url: raw,
  };
};

/**
 * Build the FFmpeg output URL for a destination. RTMP(S): the stream key is
 * appended to the server URL (the relay's long-standing behaviour). SRT:
 * the URL is used exactly as given — the stream key lives inside it as a
 * `streamid` parameter, and appending a bare key would corrupt it.
 */
export const buildDestinationOutputUrl = (serverUrl, streamKey) => {
  const raw = String(serverUrl || '').trim();
  if (!raw) return '';
  const parsed = parseIngestUrl(raw);
  if (parsed.ok && parsed.scheme === 'srt') return raw;
  const base = raw.endsWith('/') ? raw : `${raw}/`;
  return `${base}${String(streamKey || '').trim()}`;
};
