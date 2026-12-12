import { buildApiUrl } from './apiClient';
import type { AnamClient } from '@anam-ai/js-sdk';

import { requestAnamSession } from './aiClient';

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
  inputAudioStream?: MediaStream;
  onDisconnect?: () => void;
  onHostSpeech?: () => void;
}

/** Keep the Anam input track stable when the host shares or unshares their mic. */
export function createAnchorAudioInput() {
  const context = new AudioContext();
  const destination = context.createMediaStreamDestination();
  let input: MediaStreamAudioSourceNode | undefined;

  const setSource = (stream?: MediaStream) => {
    input?.disconnect();
    input = stream ? context.createMediaStreamSource(stream) : undefined;
    input?.connect(destination);
  };

  // Called from the add-anchor gesture, before the network request begins.
  void context.resume().catch(() => {});
  return {
    stream: destination.stream,
    setSource,
    resume: () => context.resume(),
    close: () => {
      setSource();
      destination.stream.getTracks().forEach((track) => track.stop());
      void context.close().catch(() => {});
    },
  };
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
 * Anam session response (minted server-side). The server holds the Anam
 * API key and returns only a short-lived session token plus the
 * signalling details needed to attach media; the client never sees a key.
 */
export interface AnamSessionResponse {
  sessionToken: string;
  /** Absolute wss:// signalling URL to attach media from. */
  roomUrl?: string;
  signalingUrl?: string | null;
  sessionId?: string;
  anamPersonaId?: string;
  engineHost?: string | null;
  engineProtocol?: string | null;
  clientConfig?: Record<string, unknown> | null;
  iceServers?: unknown;
}

export interface AnamProviderConfig {
  /**
   * Session token for this app's `/api/avatar/anam/session` route. The
   * Anam API key itself lives on the server and never enters client code.
   * With no token the adapter reports not-configured and the studio keeps
   * working on the mock feed.
   */
  authToken?: string;
  /** Override the session route (custom deployments / tests). */
  sessionEndpoint?: string;
  /** fetch implementation, for tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

interface ConnectedAnamClient {
  client: AnamClient;
  dataReady: boolean;
  hostSpeaking: boolean;
  lastHostSpeechAt: number;
}

/** Exchange a short-lived Anam session token for WebRTC video and audio. */
export class AnamAvatarProvider implements AvatarProvider {
  readonly id = 'anam';
  readonly displayName = 'Anam';
  private readonly authToken: string;
  private readonly sessionEndpoint?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly clients = new WeakMap<AvatarSession, ConnectedAnamClient>();

  constructor(config: AnamProviderConfig = {}) {
    this.authToken = String(config.authToken || '').trim();
    this.sessionEndpoint = config.sessionEndpoint?.trim() || undefined;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  isConfigured(): boolean {
    return this.authToken.length > 0 || Boolean(this.sessionEndpoint);
  }

  async connect(personaId: string, options?: AvatarConnectOptions): Promise<AvatarSession> {
    if (!this.isConfigured()) {
      throw new AvatarProviderError(
        this.id,
        'not-configured',
        'Anam is not configured: the studio has no session token for the avatar session route. ' +
          'Sign in and configure Anam on the API server.',
      );
    }

    let payload: AnamSessionResponse;
    try {
      payload = this.sessionEndpoint
        ? await this.mintFromCustomEndpoint(personaId, options)
        : await requestAnamSession(this.authToken, personaId);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'network error';
      // The concurrent-session limit is a recoverable "close an anchor"
      // state, not a broken provider — surface it as its own code.
      const code = /concurrent session|session limit/i.test(message) ? 'disconnected' : 'connect-failed';
      throw new AvatarProviderError(this.id, code, `Anam session minting failed: ${message}`);
    }

    if (!payload?.sessionToken) {
      throw new AvatarProviderError(
        this.id,
        'connect-failed',
        'Anam returned no session token.',
      );
    }

    const { createClient, AnamEvent } = await import('@anam-ai/js-sdk');
    const client = createClient(payload.sessionToken, { disableInputAudio: !options?.inputAudioStream });
    const connection: ConnectedAnamClient = {
      client, dataReady: false, hostSpeaking: false, lastHostSpeechAt: -Infinity,
    };
    client.addListener(AnamEvent.DATA_CHANNEL_OPEN, () => {
      connection.dataReady = true;
    });
    client.addListener(AnamEvent.USER_SPEECH_STARTED, () => {
      connection.hostSpeaking = true;
      options?.onHostSpeech?.();
    });
    client.addListener(AnamEvent.USER_SPEECH_ENDED, () => {
      connection.hostSpeaking = false;
      connection.lastHostSpeechAt = Date.now();
    });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let connectedSession: AvatarSession | undefined;
    try {
      const disconnected = new Promise<never>((_, reject) => {
        client.addListener(AnamEvent.CONNECTION_CLOSED, () => {
          if (connectedSession?.status === 'connected') {
            this.disconnect(connectedSession);
            options?.onDisconnect?.();
          } else if (!connectedSession) {
            reject(new Error('Anam disconnected while opening the media feed.'));
          }
        });
        timeout = setTimeout(() => reject(new Error('Timed out waiting for anchor video and audio.')), 25_000);
      });
      const streams = await Promise.race([client.stream(options?.inputAudioStream), disconnected]);
      const stream = new MediaStream([...new Set(streams.flatMap((feed) => feed.getTracks()))]);
      if (!stream.getVideoTracks().length || !stream.getAudioTracks().length) {
        throw new Error('Anam did not provide both video and audio.');
      }
      connectedSession = {
        provider: this.id, personaId, stream, hasMedia: true, status: 'connected', connectedAt: nowIso(),
      };
      this.clients.set(connectedSession, connection);
      return connectedSession;
    } catch (error) {
      void client.stopStreaming().catch(() => {});
      throw new AvatarProviderError(
        this.id, 'connect-failed', error instanceof Error ? error.message : 'Anam could not connect.',
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private async mintFromCustomEndpoint(
    personaId: string,
    options?: AvatarConnectOptions,
  ): Promise<AnamSessionResponse> {
    const res = await this.fetchImpl(buildApiUrl(this.sessionEndpoint as string), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.authToken ? { authorization: `Bearer ${this.authToken}` } : {}),
      },
      body: JSON.stringify({
        personaId,
        avatarId: options?.avatarId,
        feedUrl: options?.feedUrl,
        roomName: options?.roomName,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Anam session route returned ${res.status}: ${text.slice(0, 200)}`);
    }
    return (await res.json()) as AnamSessionResponse;
  }

  disconnect(session: AvatarSession): void {
    // The session token expires on its own. Anam also caps concurrent
    // sessions per organisation, so taking an anchor off stage frees its
    // slot as soon as the session is dropped here.
    session.status = 'ended';
    session.stream?.getTracks().forEach((track) => track.stop());
    const client = this.clients.get(session)?.client;
    this.clients.delete(session);
    void client?.stopStreaming().catch(() => {});
  }

  async speak(session: AvatarSession, text: string): Promise<void> {
    const client = this.clients.get(session)?.client;
    if (!client || session.status !== 'connected') {
      throw new AvatarProviderError(this.id, 'disconnected', 'Connect the anchor before sending a script.');
    }
    await client.talk(text);
  }

  shareChatContext(session: AvatarSession, context: string): boolean {
    const connection = this.clients.get(session);
    if (session.status !== 'connected' || !connection?.dataReady) return false;
    connection.client.addContext(context);
    return true;
  }

  respondToChat(session: AvatarSession, prompt: string): boolean {
    const connection = this.clients.get(session);
    if (session.status !== 'connected' || !connection?.dataReady) return false;
    // Leave space for the host's turn and the anchor's immediate reply.
    if (connection.hostSpeaking || Date.now() - connection.lastHostSpeechAt < 8_000) {
      return false;
    }
    connection.client.sendUserMessage(prompt);
    return true;
  }
}

// ── Factory ──────────────────────────────────────────────────────────────

export type AvatarProviderFactoryOptions = {
  /** Server-side Anam session endpoint; unset uses this app's own route. */
  anamSessionEndpoint?: string;
  /** Session token for the avatar session route. */
  authToken?: string;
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
      return new AnamAvatarProvider({
        sessionEndpoint: options.anamSessionEndpoint,
        authToken: options.authToken,
      });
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
