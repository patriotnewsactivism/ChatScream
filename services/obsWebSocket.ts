/**
 * OBS WebSocket integration — authenticated OBS Studio control
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools).
 *
 * Implements the obs-websocket v5 protocol directly (no dependency):
 * - op 0 Hello → op 1 Identify (with the SHA-256 challenge/response
 *   when the OBS server requires a password) → op 2 Identified;
 * - op 6 Request / op 7 RequestResponse, correlated by requestId;
 * - op 5 Event, forwarded to subscribers (stream state, scene changes).
 *
 * Two ways to reach OBS:
 * - Direct: the studio runs on the same machine as OBS, so the browser
 *   connects straight to ws://127.0.0.1:4455 (OBS speaks plain ws).
 * - Local bridge: the ChatScream server relays the browser to the OBS
 *   instance on its own host — connect to /ws/obs-bridge on the API host
 *   (see server/index.js). Use this when the studio is remote from OBS.
 *
 * The WebSocket factory and the SHA-256 function are injectable so the
 * protocol is unit-tested without a live OBS.
 */

export type ObsConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface ObsScene {
  sceneName: string;
  sceneIndex: number;
}

export interface ObsStreamStatus {
  outputActive: boolean;
  outputTimecode: string;
  outputDuration: number;
  outputCongestion: number;
  outputBytes: number;
  outputSkippedFrames: number;
  outputTotalFrames: number;
}

export interface ObsVersion {
  obsVersion: string;
  obsWebSocketVersion: string;
  rpcVersion: number;
}

export interface ObsEvent {
  eventType: string;
  eventData?: Record<string, unknown>;
}

type SocketLike = {
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
};

export type ObsSocketFactory = (url: string) => SocketLike;
export type Sha256Base64 = (input: string) => Promise<string>;

const defaultSocketFactory: ObsSocketFactory = (url) => new WebSocket(url) as unknown as SocketLike;

async function defaultSha256Base64(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const binary = String.fromCharCode(...new Uint8Array(hash));
  return btoa(binary);
}

/**
 * OBS auth response: base64( sha256( base64(sha256(password + salt)) +
 * challenge ) ). Pure given a hash function — unit-tested with a stub.
 */
export async function computeObsAuthResponse(
  password: string,
  salt: string,
  challenge: string,
  sha256Base64: Sha256Base64 = defaultSha256Base64,
): Promise<string> {
  const secret = await sha256Base64(password + salt);
  return sha256Base64(secret + challenge);
}

export const DEFAULT_OBS_WS_URL = 'ws://127.0.0.1:4455';

/** The local-bridge URL on the ChatScream API host. */
export function obsBridgeUrl(apiWsBase: string): string {
  return `${apiWsBase.replace(/\/$/, '')}/ws/obs-bridge`;
}

export interface ObsClientOptions {
  createSocket?: ObsSocketFactory;
  sha256Base64?: Sha256Base64;
  /** Reconnect attempts after an unexpected close. Default 0 (no retry). */
  maxReconnects?: number;
}

interface PendingRequest {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
}

export class OBSWebSocketClient {
  private createSocket: ObsSocketFactory;
  private hashFn: Sha256Base64;
  private maxReconnects: number;
  private socket: SocketLike | null = null;
  private url = '';
  private password: string | undefined;
  private status: ObsConnectionStatus = 'disconnected';
  private requestCounter = 0;
  private pending = new Map<string, PendingRequest>();
  private eventListeners = new Set<(event: ObsEvent) => void>();
  private statusListeners = new Set<(status: ObsConnectionStatus) => void>();
  private reconnects = 0;
  private identified = false;
  private intentionalClose = false;
  private version: ObsVersion | null = null;

  constructor(options: ObsClientOptions = {}) {
    this.createSocket = options.createSocket ?? defaultSocketFactory;
    this.hashFn = options.sha256Base64 ?? defaultSha256Base64;
    this.maxReconnects = options.maxReconnects ?? 0;
  }

  getStatus(): ObsConnectionStatus {
    return this.status;
  }

  getObsVersion(): ObsVersion | null {
    return this.version;
  }

  onStatusChange(listener: (status: ObsConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onEvent(listener: (event: ObsEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  private setStatus(status: ObsConnectionStatus): void {
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }

  /** Connect and identify. Resolves once Identified (op 2) arrives. */
  async connect(url: string, password?: string): Promise<ObsVersion> {
    if (this.socket) this.disconnect();
    this.url = url;
    this.password = password;
    this.intentionalClose = false;
    this.reconnects = 0;
    this.setStatus('connecting');
    return this.openSocket();
  }

  private openSocket(): Promise<ObsVersion> {
    return new Promise<ObsVersion>((resolve, reject) => {
      let settled = false;
      const socket = this.createSocket(this.url);
      this.socket = socket;
      socket.onopen = () => {
        // Hello (op 0) arrives as the first message; identification
        // happens in onmessage.
      };
      socket.onmessage = (event) => {
        void this.handleMessage(event.data, resolve, reject, () => {
          settled = true;
        });
      };
      socket.onerror = () => {
        if (!settled) {
          settled = true;
          this.setStatus('error');
          reject(new Error('OBS WebSocket connection failed'));
        }
      };
      socket.onclose = () => {
        this.socket = null;
        this.identified = false;
        this.failPending(new Error('OBS WebSocket closed'));
        if (!this.intentionalClose && this.reconnects < this.maxReconnects) {
          this.reconnects++;
          this.setStatus('connecting');
          void this.openSocket().then(resolve, reject);
          return;
        }
        if (this.status !== 'error') this.setStatus('disconnected');
      };
    });
  }

  private async handleMessage(
    raw: string,
    resolve: (version: ObsVersion) => void,
    reject: (err: Error) => void,
    markSettled: () => void,
  ): Promise<void> {
    let msg: { op: number; d?: Record<string, unknown> };
    try {
      msg = JSON.parse(raw) as { op: number; d?: Record<string, unknown> };
    } catch {
      return;
    }
    const d = (msg.d ?? {}) as Record<string, unknown>;
    switch (msg.op) {
      case 0: {
        // Hello: identify, answering the auth challenge when present.
        const auth = d.authentication as { salt?: string; challenge?: string } | undefined;
        const identify: Record<string, unknown> = { rpcVersion: 1 };
        if (auth?.salt && auth?.challenge) {
          if (!this.password) {
            this.setStatus('error');
            reject(new Error('OBS requires a password'));
            return;
          }
          try {
            identify.authentication = await computeObsAuthResponse(
              this.password,
              auth.salt,
              auth.challenge,
              this.hashFn,
            );
          } catch (err) {
            this.setStatus('error');
            reject(err instanceof Error ? err : new Error('OBS auth failed'));
            return;
          }
        }
        this.socket?.send(JSON.stringify({ op: 1, d: identify }));
        break;
      }
      case 2: {
        // Identified.
        this.identified = true;
        this.version = {
          obsVersion: String(d.obsVersion ?? ''),
          obsWebSocketVersion: String(d.obsWebSocketVersion ?? ''),
          rpcVersion: Number(d.rpcVersion ?? 1),
        };
        this.setStatus('connected');
        markSettled();
        resolve(this.version);
        break;
      }
      case 5: {
        // Event.
        const event: ObsEvent = {
          eventType: String(d.eventType ?? ''),
          eventData: (d.eventData as Record<string, unknown> | undefined) ?? {},
        };
        for (const listener of this.eventListeners) listener(event);
        break;
      }
      case 7: {
        // RequestResponse.
        const requestId = String(d.requestId ?? '');
        const pending = this.pending.get(requestId);
        if (!pending) break;
        this.pending.delete(requestId);
        const status = d.requestStatus as { result?: boolean; code?: number; comment?: string } | undefined;
        if (status?.result === false) {
          pending.reject(
            new Error(
              `OBS request failed (${status.code ?? '?'}): ${status.comment ?? 'unknown error'}`,
            ),
          );
        } else {
          pending.resolve((d.responseData as Record<string, unknown> | undefined) ?? {});
        }
        break;
      }
      default:
        break;
    }
  }

  private failPending(err: Error): void {
    for (const pending of this.pending.values()) pending.reject(err);
    this.pending.clear();
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.failPending(new Error('OBS client disconnected'));
    try {
      this.socket?.close();
    } catch {
      // Close is best-effort.
    }
    this.socket = null;
    this.identified = false;
    this.setStatus('disconnected');
  }

  /** Send a request. Rejects when not identified or the socket is gone. */
  request<T extends Record<string, unknown> = Record<string, unknown>>(
    requestType: string,
    requestData: Record<string, unknown> = {},
  ): Promise<T> {
    if (!this.socket || !this.identified) {
      return Promise.reject(new Error('Not connected to OBS'));
    }
    const requestId = `req-${++this.requestCounter}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: (data) => resolve(data as T),
        reject,
      });
      try {
        this.socket?.send(
          JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }),
        );
      } catch (err) {
        this.pending.delete(requestId);
        reject(err instanceof Error ? err : new Error('OBS send failed'));
      }
    });
  }

  // ── Convenience calls ──────────────────────────────────────────────────

  async getSceneList(): Promise<{ scenes: ObsScene[]; currentProgramSceneName: string }> {
    const data = await this.request('GetSceneList');
    return {
      scenes: (data.scenes as ObsScene[] | undefined) ?? [],
      currentProgramSceneName: String(data.currentProgramSceneName ?? ''),
    };
  }

  async getCurrentProgramScene(): Promise<string> {
    const data = await this.request('GetCurrentProgramScene');
    return String(data.currentProgramSceneName ?? '');
  }

  async setCurrentProgramScene(sceneName: string): Promise<void> {
    await this.request('SetCurrentProgramScene', { sceneName });
  }

  async getStreamStatus(): Promise<ObsStreamStatus> {
    const data = await this.request('GetStreamStatus');
    return {
      outputActive: Boolean(data.outputActive),
      outputTimecode: String(data.outputTimecode ?? '00:00:00'),
      outputDuration: Number(data.outputDuration ?? 0),
      outputCongestion: Number(data.outputCongestion ?? 0),
      outputBytes: Number(data.outputBytes ?? 0),
      outputSkippedFrames: Number(data.outputSkippedFrames ?? 0),
      outputTotalFrames: Number(data.outputTotalFrames ?? 0),
    };
  }

  async startStream(): Promise<void> {
    await this.request('StartStream');
  }

  async stopStream(): Promise<void> {
    await this.request('StopStream');
  }

  async getRecordStatus(): Promise<{ outputActive: boolean; outputTimecode: string }> {
    const data = await this.request('GetRecordStatus');
    return {
      outputActive: Boolean(data.outputActive),
      outputTimecode: String(data.outputTimecode ?? '00:00:00'),
    };
  }

  async startRecord(): Promise<void> {
    await this.request('StartRecord');
  }

  async stopRecord(): Promise<void> {
    await this.request('StopRecord');
  }
}
