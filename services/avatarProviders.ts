/**
 * Avatar provider adapters (ChatScream Assembly Bible Phase 6, item 23:
 * virtual anchors and AI avatars).
 *
 * One interface for every way an avatar's face + voice can reach the
 * studio, so the director UI and the compositor never care which service
 * renders the anchor:
 *
 * - `MockAvatarProvider` — a stand-in feed for tests and for running the
 *   studio with no provider configured. In a real browser it serves an
 *   animated canvas frame (persona initials on the persona colour);
 *   where no canvas capture exists it reports a connected session with
 *   no media, and the compositor degrades to a labelled placeholder
 *   instead of failing the scene.
 * - `AnamAvatarProvider` — Anam (https://anam.ai) session minting. The
 *   Anam API key is server-side ONLY and is never read, held or sent by
 *   this client code: the adapter talks to a server-side session
 *   endpoint (`POST <endpoint> { personaId }` -> `{ sessionToken,
 *   roomUrl? }`) that the operator runs on the Hermes API. With no
 *   endpoint configured the adapter reports not-configured and
 *   `connect()` rejects with a typed `AvatarProviderError`
 *   (`not-configured`) — the studio shows "Anam not configured" and
 *   keeps working on the mock feed instead of crashing or hanging.
 * - LiveKit-compatible feeds have no provider class here yet: there is
 *   no `livekit-client` dependency in the repo and no LiveKit room
 *   token endpoint. `validateLiveKitFeedDescriptor` (in
 *   services/avatarSources.ts) is the seam that checks a descriptor
 *   before anything tries to join a room; a real LiveKit adapter is
 *   owed work, not a silent fake.
 *
 * No adapter ever hardcodes a key, token or credential. Session tokens
 * are minted per connect and held only for the life of the session.
 */

/** Typed failure from a provider adapter. `code` is what the UI switches on. */
export class AvatarProviderError extends Error {
  code: 'not-configured' | 'not-implemented' | 'connect-failed' | 'disconnected';
  provider: string;

  constructor(
    provider: string,
    code: AvatarProviderError['code'],
    message: string,
  ) {
    super(message);
    this.name = 'AvatarProviderError';
    this.provider = provider;
    this.code = code;
  }
}

export type AvatarSessionStatus = 'connecting' | 'connected' | 'degraded' | 'ended';

/** One live avatar session. `stream` is null when the provider is
 * connected but has no media to show yet (mock without canvas capture,
 * or a minted Anam session whose media attach is still owed) — callers
 * must treat null as "placeholder", never as an error. */
export interface AvatarSession {
  provider: string;
  personaId: string;
  /** Session token minted for this connect, if the provider issues one. */
  sessionToken?: string;
  /** Room / feed URL the session lives in, when the provider has one. */
  roomUrl?: string;
  stream: MediaStream | null;
  /** False when `stream` is null: the avatar shows as a placeholder. */
  hasMedia: boolean;
  status: AvatarSessionStatus;
  connectedAt: string;
}

export interface AvatarConnectOptions {
  /** LiveKit room URL / feed URL, when the persona's transport needs one. */
  feedUrl?: string;
  /** LiveKit room name, when the persona's transport is `livekit`. */
  roomName?: string;
  /** Provider-side avatar id override for this connect. */
  avatarId?: string;
}

export interface AvatarProvider {
  /** Stable id: `mock`, `anam`, `webrtc`, `livekit`. */
  readonly id: string;
  readonly displayName: string;
  /** True when the operator has configured everything this provider
   * needs. False means `connect()` will reject `not-configured`. */
  isConfigured(): boolean;
  connect(personaId: string, options?: AvatarConnectOptions): Promise<AvatarSession>;
  /** End a session. Never throws. */
  disconnect(session: AvatarSession): void;
  /**
   * Feed a line of script to the avatar to speak (provider TTS / lip
   * sync). The mock records it; providers without a speak path resolve
   * immediately so the teleprompter stays the source of truth.
   */
  speak(session: AvatarSession, text: string): Promise<void>;
}

const nowIso = () => new Date().toISOString();

// ── Mock provider ────────────────────────────────────────────────────────

/** Lines the mock provider "spoke", per session — tests assert on this. */
export interface MockAvatarSession extends AvatarSession {
  spokenLines: string[];
}

/**
 * A stand-in avatar feed. In a browser it draws the persona's initials
 * on a coloured canvas and serves `canvas.captureStream()` as the feed,
 * so the compositor, layout and audio paths can be exercised end to end
 * with no provider at all. Outside a browser (tests, SSR) canvas
 * capture is unavailable and the session connects with `stream: null`
 * and `status: 'degraded'` — still a successful connect, still
 * placeholder-safe.
 */
export class MockAvatarProvider implements AvatarProvider {
  readonly id = 'mock';
  readonly displayName = 'Mock Avatar (no provider)';

  isConfigured(): boolean {
    return true;
  }

  async connect(personaId: string, _options?: AvatarConnectOptions): Promise<MockAvatarSession> {
    const stream = this.makePlaceholderStream(personaId);
    return {
      provider: this.id,
      personaId,
      stream,
      hasMedia: stream !== null,
      status: stream ? 'connected' : 'degraded',
      connectedAt: nowIso(),
      spokenLines: [],
    };
  }

  disconnect(session: AvatarSession): void {
    try {
      session.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      // A mock stream that will not stop is not a reason to throw.
    }
    session.status = 'ended';
  }

  async speak(session: AvatarSession, text: string): Promise<void> {
    const mock = session as MockAvatarSession;
    if (Array.isArray(mock.spokenLines)) mock.spokenLines.push(text);
  }

  /**
   * Animated placeholder frame for a persona: initials on a dark card.
   * Null when the environment has no canvas capture (jsdom, SSR) — the
   * caller degrades to a labelled placeholder instead.
   */
  makePlaceholderStream(personaId: string): MediaStream | null {
    try {
      if (typeof document === 'undefined') return null;
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#111827';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#e5e7eb';
      ctx.font = 'bold 96px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const initials = personaId
        .split(/[-_\s]+/)
        .map((part) => part[0] ?? '')
        .join('')
        .slice(0, 2)
        .toUpperCase();
      ctx.fillText(initials || '?', canvas.width / 2, canvas.height / 2);
      const capture = (canvas as HTMLCanvasElement & {
        captureStream?: (fps?: number) => MediaStream;
      }).captureStream;
      if (typeof capture !== 'function') return null;
      return capture.call(canvas, 15);
    } catch {
      return null;
    }
  }
}

// ── Anam provider (stub — session endpoint owed) ─────────────────────────

/**
 * Anam session endpoint response (server-side minting). The server holds
 * the Anam API key and returns only a short-lived session token; the
 * client never sees the key.
 */
export interface AnamSessionResponse {
  sessionToken: string;
  /** Room / stream URL to attach media from, when the server knows it. */
  roomUrl?: string;
}

export interface AnamProviderConfig {
  /**
   * Server-side session endpoint, e.g. `/api/avatar/anam/session`
   * (relative to the API host). Unset = Anam is not configured.
   * There is deliberately NO apiKey field here: the key lives on the
   * server and must never enter client code or a Vite bundle.
   */
  sessionEndpoint?: string;
  /** fetch implementation, for tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Anam adapter stub. With no `sessionEndpoint` configured it reports
 * not-configured and `connect()` rejects `not-configured` — the studio
 * shows the provider as unavailable and keeps the mock feed. With an
 * endpoint configured it mints a session token from the server; media
 * attach (Anam SDK / LiveKit room join) is still owed work, so a minted
 * session returns `stream: null` and `status: 'degraded'` until that
 * lands — it never pretends to have video it does not have.
 */
export class AnamAvatarProvider implements AvatarProvider {
  readonly id = 'anam';
  readonly displayName = 'Anam';
  private readonly sessionEndpoint?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: AnamProviderConfig = {}) {
    this.sessionEndpoint = config.sessionEndpoint?.trim() || undefined;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.sessionEndpoint);
  }

  async connect(personaId: string, options?: AvatarConnectOptions): Promise<AvatarSession> {
    if (!this.sessionEndpoint) {
      throw new AvatarProviderError(
        this.id,
        'not-configured',
        'Anam is not configured: no server-side session endpoint is set. ' +
          'Set ANAM_SESSION_ENDPOINT on the API server (the Anam API key stays server-side) ' +
          'or use the mock avatar feed.',
      );
    }
    let res: Response;
    try {
      res = await this.fetchImpl(this.sessionEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          personaId,
          avatarId: options?.avatarId,
          feedUrl: options?.feedUrl,
          roomName: options?.roomName,
        }),
      });
    } catch (err) {
      throw new AvatarProviderError(
        this.id,
        'connect-failed',
        `Anam session minting failed: ${err instanceof Error ? err.message : 'network error'}`,
      );
    }
    if (!res.ok) {
      throw new AvatarProviderError(
        this.id,
        'connect-failed',
        `Anam session minting failed: server returned ${res.status}`,
      );
    }
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new AvatarProviderError(this.id, 'connect-failed', 'Anam session minting failed: bad response');
    }
    const session = data as Partial<AnamSessionResponse>;
    if (!session || typeof session.sessionToken !== 'string' || !session.sessionToken) {
      throw new AvatarProviderError(
        this.id,
        'connect-failed',
        'Anam session minting failed: server returned no session token',
      );
    }
    // Media attach is owed: the Anam SDK / LiveKit room join is not wired
    // yet, so this session carries the token but no video. The compositor
    // shows the avatar placeholder until that lands.
    return {
      provider: this.id,
      personaId,
      sessionToken: session.sessionToken,
      roomUrl: typeof session.roomUrl === 'string' ? session.roomUrl : undefined,
      stream: null,
      hasMedia: false,
      status: 'degraded',
      connectedAt: nowIso(),
    };
  }

  disconnect(session: AvatarSession): void {
    session.status = 'ended';
  }

  async speak(_session: AvatarSession, _text: string): Promise<void> {
    // No speak path until the Anam session media is attached; the
    // teleprompter remains the source of truth for the script.
  }
}

// ── Factory ──────────────────────────────────────────────────────────────

export type AvatarProviderFactoryOptions = {
  /** Server-side Anam session endpoint; unset keeps Anam unconfigured. */
  anamSessionEndpoint?: string;
};

/**
 * Build the provider for an id. Unknown ids fall back to the mock
 * provider rather than throwing — the studio degrades, it never dies
 * on a bad provider name in a saved scene.
 */
export function createAvatarProvider(
  providerId: string,
  options: AvatarProviderFactoryOptions = {},
): AvatarProvider {
  switch (providerId) {
    case 'anam':
      return new AnamAvatarProvider({ sessionEndpoint: options.anamSessionEndpoint });
    case 'mock':
    default:
      return new MockAvatarProvider();
  }
}

/** Is this failure the "provider is not configured" case the UI shows
 * as an unavailable-provider notice rather than an error? */
export function isAvatarNotConfigured(error: unknown): boolean {
  return error instanceof AvatarProviderError && error.code === 'not-configured';
}
