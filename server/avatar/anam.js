/** Anam's server-side session token exchange for the studio anchors. */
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

/** Resolve a registered studio persona id to an Anam persona id. */
export const resolveAnamPersonaId = (studioPersonaId) => {
  const raw = String(studioPersonaId || '').trim();
  if (!raw) return null;
  if (!Object.hasOwn(BUILT_IN_PERSONAS, raw)) return null;
  return envPersonaOverride(raw) || BUILT_IN_PERSONAS[raw];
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

/** Exchange the server key for the SDK token for one configured persona. */
export const mintAnamSession = async ({ personaId } = {}) => {
  if (!isAnamConfigured()) {
    throw new AnamError('not-configured', 'Anam is not configured on the API server.', 503);
  }
  const anamPersonaId = resolveAnamPersonaId(personaId);
  if (!anamPersonaId) {
    throw new AnamError('unknown-persona', 'That anchor is unavailable in this studio.', 400);
  }

  const response = await fetch(`${ANAM_BASE_URL}/v1/auth/session-token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getAnamKey()}`,
    },
    body: JSON.stringify({ personaConfig: { personaId: anamPersonaId } }),
    signal: AbortSignal.timeout(12_000),
  }).catch(() => {
    throw new AnamError('connect-failed', 'Anam did not respond. Try connecting again.');
  });
  if (response.status === 429) {
    throw new AnamError('session-limit', 'Anam is at its session limit. Remove an anchor and try again.', 429);
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok || typeof payload?.sessionToken !== 'string' || !payload.sessionToken) {
    throw new AnamError('connect-failed', 'Anam could not create a session. Check the provider configuration.');
  }
  return { sessionToken: payload.sessionToken };
};
