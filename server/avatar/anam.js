/**
 * Anam avatar sessions — the server half of the AI Anchor / AI Co-Host face.
 *
 * The Anam API key is server-side ONLY. It is never read, held or sent by
 * client code and never appears in a Vite bundle. The browser asks this
 * module for a session and receives a short-lived session token plus the
 * signalling details it needs to attach media.
 *
 * Anam runs the WebRTC media path in its own cloud, which is why this is
 * the avatar provider of record: no TURN server, no port mapping and no
 * GPU on our side.
 *
 * Env vars:
 *   ANAM_API_KEY            — Anam API key (server-side only)
 *   ANAM_BASE_URL           — override API base (default: https://api.anam.ai)
 *   ANAM_PERSONA_MARCUS     — Anam persona id for the Marcus Cole anchor
 *   ANAM_PERSONA_HANK       — Anam persona id for the Hank Vance anchor
 *   ANAM_PERSONA_VICTORIA   — Anam persona id for the Victoria Hayes anchor
 *   ANAM_PERSONA_REPORTER   — Anam persona id for the WTP reporter
 *   ANAM_PERSONA_<ID>       — any extra studio persona id, upper-snake-cased
 *
 * The built-in ids below are the production personas already on the Anam
 * account. They are account resources, not secrets, and every one of them
 * is overridable by env so a persona can be swapped without a deploy.
 */

const ANAM_BASE_URL = String(process.env.ANAM_BASE_URL || '').trim() || 'https://api.anam.ai';

/**
 * Studio persona id -> Anam persona id.
 *
 * A persona is a face + voice + prompt bundle that already exists on the
 * Anam account. The studio addresses anchors by its own stable ids so a
 * scene saved in localStorage keeps working when the underlying Anam
 * persona is replaced.
 */
const BUILT_IN_PERSONAS = {
  'marcus-cole': 'c2f59539-9894-5f65-ae88-3e4284953479',
  'hank-vance': '6ce9d0d2-bed5-4911-b9a8-dcf338922f48',
  'victoria-hayes': '452990a0-1a71-4ff2-ba21-c9728501a46e',
  'wtp-reporter': 'f5e60de5-d629-4353-bbde-360e358b54d8',
};

const envPersonaOverride = (studioPersonaId) => {
  const key = `ANAM_PERSONA_${String(studioPersonaId).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
  return String(process.env[key] || '').trim();
};

const getAnamKey = () => String(process.env.ANAM_API_KEY || '').trim();

export const isAnamConfigured = () => getAnamKey().length > 10;

/** Resolve a studio persona id (or a raw Anam UUID) to an Anam persona id. */
export const resolveAnamPersonaId = (studioPersonaId) => {
  const raw = String(studioPersonaId || '').trim();
  if (!raw) return null;
  // Already an Anam UUID — pass it through.
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) return raw;
  return envPersonaOverride(raw) || BUILT_IN_PERSONAS[raw] || null;
};

/** Which personas the studio can bring on air. Safe to expose (no keys). */
export const listAnamPersonas = () =>
  Object.keys(BUILT_IN_PERSONAS).map((studioPersonaId) => ({
    studioPersonaId,
    anamPersonaId: resolveAnamPersonaId(studioPersonaId),
  }));

export const getAnamInfo = () => ({
  configured: isAnamConfigured(),
  baseUrl: ANAM_BASE_URL,
  personas: listAnamPersonas(),
});

/** Typed failure so the route can pick the right HTTP status. */
export class AnamError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = 'AnamError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Mint one Anam session.
 *
 * Returns a normalized shape the client adapter already understands
 * (`sessionToken`, `roomUrl`) plus the full signalling payload, so the
 * media attach has everything it needs without a second round trip.
 */
export const mintAnamSession = async ({ personaId, avatarId, voiceId, languageCode } = {}) => {
  if (!isAnamConfigured()) {
    throw new AnamError(
      'not-configured',
      'Anam is not configured: set ANAM_API_KEY on the API server.',
      503,
    );
  }

  const anamPersonaId = resolveAnamPersonaId(personaId);
  if (!anamPersonaId) {
    throw new AnamError(
      'unknown-persona',
      `No Anam persona is mapped for studio persona "${personaId || ''}".`,
      400,
    );
  }

  // Anam accepts either a stored persona (personaId) or an ephemeral
  // config (voiceId + llmId). A stored persona is what the studio uses.
  const personaConfig = avatarId
    ? { avatarId }
    : voiceId
      ? { voiceId, ...(languageCode ? { languageCode } : {}) }
      : { personaId: anamPersonaId };

  let res;
  try {
    res = await fetch(`${ANAM_BASE_URL}/v1/engine/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getAnamKey()}`,
      },
      body: JSON.stringify({ personaConfig }),
    });
  } catch (err) {
    throw new AnamError('connect-failed', `Anam session request failed: ${err.message}`, 502);
  }

  const text = await res.text().catch(() => '');
  if (!res.ok) {
    // Anam caps concurrent sessions per organisation. Abandoned sessions
    // hold a slot until they expire, so this is a recoverable "close an
    // anchor first" state, not a broken provider.
    if (res.status === 429 || /concurrent_limit|concurrent session/i.test(text)) {
      throw new AnamError(
        'session-limit',
        'Anam is at its concurrent session limit. Take an anchor off stage and try again.',
        429,
      );
    }
    throw new AnamError('connect-failed', `Anam returned ${res.status}: ${text.slice(0, 300)}`, 502);
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AnamError('connect-failed', 'Anam returned a non-JSON session response.', 502);
  }

  const sessionId = data?.sessionId || data?.session_id || data?.sessionToken || null;
  if (!sessionId) {
    throw new AnamError('connect-failed', 'Anam did not return a session id.', 502);
  }

  const engineHost = data?.engineHost || null;
  const engineProtocol = data?.engineProtocol || 'https';
  const signalingEndpoint =
    data?.signalingEndpoint || data?.signallingEndpoint || data?.engineUrl || null;

  /**
   * Anam returns a RELATIVE signalling path plus an `engineHost` that
   * already carries the session prefix, so the absolute URL is
   * `wss://<engineHost><signalingEndpoint>`. Build it here: a relative
   * path in the browser resolves against the studio's own origin and the
   * WebSocket connect fails with no useful error.
   */
  let signalingUrl = null;
  if (signalingEndpoint && engineHost) {
    const scheme = String(engineProtocol).toLowerCase() === 'http' ? 'ws' : 'wss';
    signalingUrl = `${scheme}://${engineHost}${signalingEndpoint}`;
  } else if (signalingEndpoint && /^wss?:\/\//i.test(signalingEndpoint)) {
    signalingUrl = signalingEndpoint;
  }

  return {
    // The client adapter's contract.
    sessionToken: sessionId,
    roomUrl: signalingUrl || undefined,
    signalingUrl,
    // Full attach payload.
    sessionId,
    studioPersonaId: String(personaId || ''),
    anamPersonaId,
    engineHost,
    engineProtocol,
    signalingEndpoint,
    clientConfig: data?.clientConfig || null,
    iceServers: data?.clientConfig?.iceServers || null,
    createdAt: new Date().toISOString(),
  };
};
