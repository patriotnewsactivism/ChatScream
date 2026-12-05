import { Destination } from '../types';
import { getCurrentSessionToken } from './backend';
import { computeBackoffDelay, BROADCAST_RECONNECT_BACKOFF, DESTINATION_RETRY_BACKOFF } from './streaming/backoff';
import { validateProgramStream } from './streaming/broadcastValidation';
import { explainDestinationError } from './destinations/destinationErrors';

export type RouterStatus = 'idle' | 'routing' | 'reconnecting' | 'error';
export type DestinationStatus = 'offline' | 'connecting' | 'live' | 'error';

/**
 * Aggregate broadcast health, derived from real relay feedback — never
 * from "the connect call succeeded".
 * - idle: no broadcast session.
 * - connecting: session is up, no destination has confirmed live yet.
 * - live: every enabled destination confirmed live by the relay.
 * - degraded: at least one destination live, at least one failed.
 * - reconnecting: socket down, automatic retry in progress (the relay is
 *   holding the session and feeding destinations a standby screen).
 * - failed: socket up but every destination failed, or the session could
 *   not be established.
 */
export type BroadcastHealth = 'idle' | 'connecting' | 'live' | 'degraded' | 'reconnecting' | 'failed';

export interface BroadcastStatus {
  state: BroadcastHealth;
  /** Destinations confirmed live by the relay. */
  live: number;
  /** Enabled destinations in this broadcast. */
  total: number;
  sessionId: string;
  /** 'server' when the session was created by the relay, 'legacy' when the
   *  client fell back to a client-generated id (old relay without the
   *  session endpoint). */
  sessionOwnership: 'server' | 'legacy';
  reconnectAttempts: number;
  /** MediaRecorder chunks dropped because the socket could not keep up. */
  droppedChunks: number;
  droppedBytes: number;
  /** Bytes queued while the socket is down, awaiting flush. */
  bufferedBytes: number;
}

export interface DestinationConnection {
  destination: Destination;
  status: DestinationStatus;
  connectedAt: number | null;
  bytesSent: number;
  error: string | null;
  retryCount: number;
  maxRetries: number;
}

export interface RouteOptions {
  /** Rejoin an existing server-owned session instead of creating a new one. */
  rejoinSessionId?: string;
}

/** Recording/DVR events the relay sends over the ingest socket. */
export type RecordingEvent =
  | {
      type: 'cloud_recordings_recovered';
      recordings: Array<{
        recordingId: string;
        userId: string;
        storageKey: string;
        url: string;
        sizeBytes: number;
        durationSeconds: number;
        startedAt: string;
      }>;
    }
  | {
      type: 'replay_clip_ready';
      recordingId: string;
      url: string;
      storageKey: string;
      sizeBytes: number;
      durationSeconds: number;
      registered: boolean;
    }
  | { type: 'replay_clip_error'; message: string }
  | {
      type: 'cloud_recording_saved';
      recordingId: string;
      sizeBytes: number;
      durationSeconds: number;
      format?: string;
    };

/** WebSocket send buffer (bytes) above which new media chunks are dropped
 *  instead of queueing unboundedly. */
const WS_HIGH_WATERMARK = 8 * 1024 * 1024;
/** Resume sending once the buffer drains below this. */
const WS_LOW_WATERMARK = 2 * 1024 * 1024;

export class DestinationRouter {
  private status: RouterStatus = 'idle';
  private activeConnections = new Map<string, DestinationConnection>();
  private stream: MediaStream | null = null;
  private onStatusUpdate: ((destId: string, status: DestinationStatus) => void) | null = null;
  private onStats: ((stats: { bitrate: number }) => void) | null = null;
  private onBroadcastStatus: ((status: BroadcastStatus) => void) | null = null;
  private onRecordingEvent: ((event: RecordingEvent) => void) | null = null;
  private ws: WebSocket | null = null;
  private recorder: MediaRecorder | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private intentionalDisconnect = false;
  private relaySessionId = '';
  private sessionOwnership: 'server' | 'legacy' = 'server';
  private destinations: Destination[] = [];
  private pendingChunks: Blob[] = [];
  private pendingBytes = 0;
  private readonly maxPendingBytes = 12 * 1024 * 1024;
  /** In-flight start; duplicate route() calls share it, never a 2nd broadcast. */
  private startPromise: Promise<void> | null = null;
  /** True once this session has authenticated at least once. A later
   *  re-attach is a resume (fresh encoder + keyframe), not a first start. */
  private everAuthenticated = false;
  /** Chunks dropped under backpressure, per broadcast. */
  private droppedChunks = 0;
  private droppedBytes = 0;
  /** Total bytes sent on the ingest socket this broadcast (item 16:
   *  the client-side half of usage metering — the relay meters the
   *  same stream server-side and the two should agree). */
  private bytesSentTotal = 0;
  private sessionStartedAtMs: number | null = null;
  /**
   * Target video bitrate for the broadcast encoder, bps (Assembly Bible
   * Phase 1, item 5). The MediaRecorder is created with this value; it
   * was previously created with NO videoBitsPerSecond, so the encoder
   * always ran at the browser default whatever the compositor rendered.
   * Default is the Mobile-standard profile (720p/30, 2.5 Mbps).
   */
  private videoBitsPerSecond = 2_500_000;
  /** Timer that watches the socket drain while the recorder is paused. */
  private backpressureTimer: number | null = null;
  private recorderPaused = false;
  private lastBroadcastStatus: BroadcastHealth | null = null;

  constructor(
    _userPlan: string,
    onStatusUpdate?: (destId: string, status: DestinationStatus) => void,
    onStats?: (stats: { bitrate: number }) => void,
    onBroadcastStatus?: (status: BroadcastStatus) => void,
    onRecordingEvent?: (event: RecordingEvent) => void,
  ) {
    this.onStatusUpdate = onStatusUpdate || null;
    this.onStats = onStats || null;
    this.onBroadcastStatus = onBroadcastStatus || null;
    this.onRecordingEvent = onRecordingEvent || null;
  }

  /**
   * Ask the relay to cut an instant-replay clip from the replay buffer
   * (Assembly Bible Phase 3, item 13). `secondsBack` is how far back
   * from now the clip ends; `durationSeconds` is its length. The
   * broadcast and the cloud archive keep running untouched. Returns
   * false when no socket is open to send on.
   */
  public requestReplayClip(secondsBack = 0, durationSeconds = 30): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ type: 'create_clip', startSecondsAgo: secondsBack, durationSeconds }));
    return true;
  }

  /** Tell the relay crash-recovered recordings were registered, so it can forget them. */
  public acknowledgeRecovered(recordings: string[]): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ type: 'recovered_registered', recordingIds: recordings }));
  }

  private getRelayBase() {
    const configured = String(import.meta.env.VITE_RELAY_BASE_URL || '').trim();
    return configured || 'https://chatscream-relay.onrender.com';
  }

  private buildRelayWsUrl() {
    const relay = this.getRelayBase().replace(/\/$/, '');
    const wsBase = relay.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:');
    // The connection ticket is NOT in the URL: it travels in the first
    // `auth` message instead, so it never lands in proxy access logs.
    // (The relay still accepts a query-string ticket from older clients.)
    const params = new URLSearchParams({ session: this.relaySessionId });
    return `${wsBase}/ws/ingest?${params.toString()}`;
  }

  private sessionTicket = '';

  /**
   * Ask the relay to create a server-owned broadcast session (or mint a
   * fresh ticket for an existing session the caller owns, for rejoin).
   * Returns the session id + single-use ticket. Throws when the relay
   * cannot be reached or the caller is not signed in.
   */
  private async createServerSession(rejoinSessionId?: string): Promise<{ sessionId: string; ticket: string }> {
    const token = getCurrentSessionToken();
    if (!token) throw new Error('You must be signed in to start a broadcast.');
    const relay = this.getRelayBase().replace(/\/$/, '');
    const res = await fetch(`${relay}/api/broadcast/sessions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(rejoinSessionId ? { sessionId: rejoinSessionId } : {}),
    });
    if (res.status === 404 || res.status === 405) {
      // A new relay answers a rejoin of a dead session with 404 +
      // { code: 'unknown_session' } — that is a real error, not an old
      // relay, and must not silently fall back.
      const bodyText = await res.text().catch(() => '');
      let code = '';
      try { code = JSON.parse(bodyText)?.code || ''; } catch {}
      if (code === 'unknown_session') {
        throw new Error('That broadcast session is no longer live on the relay. Start a new broadcast instead.');
      }
      // Old relay without the session endpoint: fall back to the legacy
      // client-generated id + auth-message flow so a staged deploy (new
      // client, old relay) keeps working. Flagged in status, never silent.
      console.warn('[broadcast] Relay has no session endpoint; using legacy client-generated session id.');
      return {
        sessionId:
          rejoinSessionId ||
          `relay_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        ticket: '',
      };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Broadcast session could not be created (${res.status}) ${text}`.trim());
    }
    const data = await res.json();
    if (!data?.sessionId || !data?.ticket) throw new Error('Relay returned an invalid broadcast session.');
    return { sessionId: String(data.sessionId), ticket: String(data.ticket) };
  }

  private flushPendingChunks() {
    if (this.ws?.readyState !== WebSocket.OPEN || this.pendingChunks.length === 0) return;
    for (const chunk of this.pendingChunks) {
      this.ws.send(chunk);
      this.bytesSentTotal += chunk.size;
    }
    this.pendingChunks = [];
    this.pendingBytes = 0;
  }

  private emitBroadcastStatus(force = false) {
    const status = this.getBroadcastStatus();
    if (!force && status.state === this.lastBroadcastStatus) return;
    this.lastBroadcastStatus = status.state;
    this.onBroadcastStatus?.(status);
  }

  public getBroadcastStatus(): BroadcastStatus {
    const values = Array.from(this.activeConnections.values());
    const live = values.filter((c) => c.status === 'live').length;
    const total = values.length;
    let state: BroadcastHealth;
    if (this.status === 'idle') state = 'idle';
    else if (this.status === 'reconnecting') state = 'reconnecting';
    else if (this.status === 'error') state = 'failed';
    else if (total === 0) state = 'connecting';
    else if (live === total) state = 'live';
    else if (live > 0) state = 'degraded';
    else if (values.some((c) => c.status === 'error')) state = 'failed';
    else state = 'connecting';
    return {
      state,
      live,
      total,
      sessionId: this.relaySessionId,
      sessionOwnership: this.sessionOwnership,
      reconnectAttempts: this.reconnectAttempts,
      droppedChunks: this.droppedChunks,
      droppedBytes: this.droppedBytes,
      bufferedBytes: this.pendingBytes,
    };
  }

  private async openRelaySocket(): Promise<void> {
    const token = getCurrentSessionToken();
    if (!token) throw new Error('You must be signed in to start a broadcast.');

    const ws = new WebSocket(this.buildRelayWsUrl());
    this.ws = ws;
    // Single-use ticket: never reuse it for a later reconnect. Capture
    // the value for the auth message, then clear the field.
    const ticket = this.sessionTicket;
    this.sessionTicket = '';

    await new Promise<void>((resolve, reject) => {
      let authenticated = false;
      let settled = false;
      const timeout = window.setTimeout(
        () => fail(new Error('Relay connection timed out')),
        12000,
      );
      // A socket failure is not terminal when an automatic reconnect is
      // already scheduled: the session is alive and retries are underway,
      // so the start resolves and the status callback reports
      // 'reconnecting' until the socket comes back (or the director stops
      // it). Only fail when no retry is pending.
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        if (this.status === 'reconnecting') resolve();
        else reject(err);
      };

      ws.onopen = () => {
        // Ticket flow authenticates at attach with the ticket in the
        // first message; legacy flow sends the bearer token.
        if (this.sessionTicketUsed) ws.send(JSON.stringify({ type: 'auth', ticket }));
        else ws.send(JSON.stringify({ type: 'auth', token }));
      };

      ws.onerror = () => {
        // onclose follows onerror; let it run first so the reconnect
        // scheduler can claim the failure before we decide.
        window.setTimeout(() => fail(new Error('Broadcast relay connection failed')), 0);
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === 'authenticated') {
            authenticated = true;
            settled = true;
            window.clearTimeout(timeout);
            this.reconnectAttempts = 0;
            this.status = 'routing';
            const resuming = this.everAuthenticated;
            this.everAuthenticated = true;
            ws.send(JSON.stringify({
              type: 'start',
              destinations: this.destinations.map((d) => ({
                id: d.id,
                serverUrl: d.serverUrl,
                streamKey: d.streamKey,
                platform: d.platform,
                name: d.name,
                // Item 16: format override for the relay's shared-encode
                // grouping; absent means the platform default.
                ...(d.format ? { format: d.format } : {}),
              })),
            }));
            if (resuming && msg.standbyActive) {
              // The relay swapped the feed for a standby slate while we
              // were gone. Tell it to cut back to the live feed, then
              // restart the encoder so the resumed stream opens with a
              // fresh init segment + keyframe it can decode from.
              ws.send(JSON.stringify({ type: 'resume' }));
              this.restartRecorder();
            } else if (!this.recorder) {
              this.startRecording();
            }
            this.flushPendingChunks();
            this.emitBroadcastStatus(true);
            resolve();
            return;
          }
          this.handleRelayMessage(msg);
        } catch {}
      };

      ws.onclose = () => {
        window.clearTimeout(timeout);
        if (!authenticated && this.status !== 'reconnecting') {
          fail(new Error('Relay authentication failed'));
        }
        if (!this.intentionalDisconnect && this.stream) this.scheduleReconnect();
      };
    });
  }

  /** Whether the current socket authenticated with a ticket (no auth msg). */
  private sessionTicketUsed = false;

  private handleRelayMessage(msg: any) {
    if (msg.type === 'destination_connected') {
      const conn = this.activeConnections.get(msg.destId);
      if (conn) {
        conn.status = 'live';
        conn.connectedAt = conn.connectedAt || Date.now();
      }
      this.updateDestinationStatus(msg.destId, 'live');
      this.emitBroadcastStatus();
    } else if (msg.type === 'destination_error') {
      const conn = this.activeConnections.get(msg.destId);
      if (conn) {
        conn.status = 'error';
        // Relay errors arrive as raw FFmpeg lines; explain them in plain
        // language with the fix, so the studio can show more than
        // "Connection refused". The raw line stays inside the summary for
        // unknown failures, so nothing is lost.
        const explained = explainDestinationError(
          conn.destination.platform,
          msg.message || 'Connection failed',
        );
        conn.error = explained.fix ? `${explained.summary} ${explained.fix}` : explained.summary;
        // Per-destination isolation: only this destination retries. The
        // broadcast and every other destination keep running.
        if (conn.retryCount < conn.maxRetries && this.ws?.readyState === WebSocket.OPEN) {
          conn.retryCount++;
          conn.status = 'connecting';
          const delay = computeBackoffDelay(conn.retryCount - 1, DESTINATION_RETRY_BACKOFF);
          this.updateDestinationStatus(msg.destId, 'connecting');
          window.setTimeout(() => {
            if (this.ws?.readyState === WebSocket.OPEN && conn.status !== 'live') {
              this.ws.send(JSON.stringify({ type: 'retry_destination', destId: msg.destId }));
            }
          }, delay);
        } else {
          this.updateDestinationStatus(msg.destId, 'error');
        }
      }
      this.emitBroadcastStatus();
    } else if (msg.type === 'stats' && this.onStats) {
      this.onStats({ bitrate: msg.bitrate });
    } else if (msg.type === 'backpressure') {
      console.warn(`[broadcast] Relay is dropping media (server backpressure): ${msg.droppedChunks ?? 0} chunks dropped`);
    } else if (msg.type === 'resumed') {
      console.log('[broadcast] Relay resumed the live feed from standby');
    } else if (
      msg.type === 'cloud_recordings_recovered' ||
      msg.type === 'replay_clip_ready' ||
      msg.type === 'replay_clip_error' ||
      msg.type === 'cloud_recording_saved'
    ) {
      // Recording/DVR events (Assembly Bible Phase 3, item 13) — handed
      // to the app, which registers recovered recordings and surfaces
      // clip results. The broadcast path never touches these.
      this.onRecordingEvent?.(msg as RecordingEvent);
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || this.intentionalDisconnect) return;
    this.status = 'reconnecting';
    this.emitBroadcastStatus();
    const delay = computeBackoffDelay(this.reconnectAttempts, BROADCAST_RECONNECT_BACKOFF);
    this.reconnectAttempts++;
    this.reconnectTimer = window.setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.intentionalDisconnect || !this.stream) return;
      try {
        // A re-attach needs a fresh single-use ticket for the same session.
        const created = await this.createServerSession(this.relaySessionId);
        this.relaySessionId = created.sessionId;
        this.sessionTicket = created.ticket;
        this.sessionTicketUsed = Boolean(created.ticket);
        this.sessionOwnership = created.ticket ? 'server' : 'legacy';
        await this.openRelaySocket();
      } catch {
        this.scheduleReconnect();
      }
    }, delay);
  }

  private startRecording() {
    if (!this.stream || this.recorder) return;
    let options: MediaRecorderOptions = {
      mimeType: 'video/webm;codecs=vp8,opus',
      videoBitsPerSecond: this.videoBitsPerSecond,
    };
    if (MediaRecorder.isTypeSupported('video/webm;codecs=h264,aac')) {
      options = { mimeType: 'video/webm;codecs=h264,aac', videoBitsPerSecond: this.videoBitsPerSecond };
    } else if (MediaRecorder.isTypeSupported('video/mp4;codecs=h264,aac')) {
      options = { mimeType: 'video/mp4;codecs=h264,aac', videoBitsPerSecond: this.videoBitsPerSecond };
    }
    try {
      this.recorder = new MediaRecorder(this.stream, options);
    } catch {
      this.recorder = new MediaRecorder(this.stream);
    }
    this.recorder.ondataavailable = (evt) => {
      if (evt.data.size <= 0) return;
      if (this.ws?.readyState === WebSocket.OPEN) {
        // Backpressure: never let the socket buffer grow without bound.
        // Above the high watermark the chunk is dropped (and counted) and
        // the encoder pauses until the socket drains below the low mark.
        if (this.ws.bufferedAmount > WS_HIGH_WATERMARK) {
          this.droppedChunks++;
          this.droppedBytes += evt.data.size;
          this.pauseRecorderForBackpressure();
          return;
        }
        try {
          this.ws.send(evt.data);
          this.bytesSentTotal += evt.data.size;
        } catch {
          this.queuePendingChunk(evt.data);
        }
        return;
      }
      this.queuePendingChunk(evt.data);
    };
    this.recorder.start(500);
  }

  private queuePendingChunk(chunk: Blob) {
    this.pendingChunks.push(chunk);
    this.pendingBytes += chunk.size;
    while (this.pendingBytes > this.maxPendingBytes && this.pendingChunks.length > 1) {
      const removed = this.pendingChunks.shift();
      if (removed) this.pendingBytes -= removed.size;
    }
  }

  private pauseRecorderForBackpressure() {
    if (this.recorderPaused || !this.recorder) return;
    try {
      if (this.recorder.state === 'recording') this.recorder.pause();
      this.recorderPaused = true;
    } catch {}
    if (this.backpressureTimer) return;
    this.backpressureTimer = window.setInterval(() => {
      const buffered = this.ws?.bufferedAmount ?? 0;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || buffered <= WS_LOW_WATERMARK) {
        this.resumeRecorderAfterBackpressure();
      }
    }, 250);
  }

  private resumeRecorderAfterBackpressure() {
    if (this.backpressureTimer) {
      window.clearInterval(this.backpressureTimer);
      this.backpressureTimer = null;
    }
    if (!this.recorderPaused) return;
    this.recorderPaused = false;
    try {
      if (this.recorder?.state === 'paused') this.recorder.resume();
    } catch {}
  }

  /** Stop the current encoder and start a fresh one: the new stream opens
   *  with a fresh init segment + keyframe. Used after a resume, when the
   *  relay restarted the destination processes and needs a decodable
   *  stream from frame zero. Stale buffered chunks from the old encoder
   *  are dropped — they belong to a dead init segment. */
  private restartRecorder() {
    this.stopRecorderOnly();
    this.startRecording();
  }

  /** Target video bitrate the encoder is currently (re)started with. */
  public getEncoderBitrate(): number {
    return this.videoBitsPerSecond;
  }

  /**
   * Stage a target encoder bitrate for the NEXT recorder start (e.g. set
   * at broadcast start before route()). Does not restart anything.
   */
  public setEncoderBitrate(videoBitsPerSecond: number): void {
    this.videoBitsPerSecond = videoBitsPerSecond;
  }

  /**
   * Controlled encoder restart for a quality step (Assembly Bible Phase 1,
   * item 5): apply a new target bitrate WITHOUT terminating the cloud
   * broadcast.
   *
   * Why this is safe, and why a bare recorder restart would NOT be: the
   * relay writes binary chunks straight into the running destination
   * FFmpeg procs' stdin, so a new MediaRecorder init segment arriving
   * mid-stream would corrupt the matroska feed. The relay's `resume`
   * message exists for exactly this case (its comment: "or the encoder
   * restarted"): it clears the cached init segment, respawns every
   * destination feed process, and rotates the cloud archive, so the new
   * encoder's first chunk becomes a clean init segment. This method sends
   * `resume` FIRST, then restarts the recorder — reusing the Item 4
   * resume machinery, not inventing a second one.
   *
   * What survives the restart: the relay WebSocket (never closed), the
   * server-owned session id, and every destination record — no destination
   * is removed, no 'reconnecting' state is entered, and the standby slate
   * never shows (standby only arms on socket close, which does not happen
   * here). What does NOT survive untouched: each destination's RTMP feed
   * process restarts to accept the new init segment, so viewers may see a
   * brief rebuffer. That is the honest cost of a mid-broadcast bitrate
   * change; the broadcast itself stays live.
   *
   * Returns true when the encoder was restarted, false when the bitrate
   * was only staged (no active recorder, or the socket is down — in the
   * latter case the reconnect/resume path restarts the encoder anyway, and
   * the caller should retry once the socket is back). The old encoder's
   * final ondataavailable chunk is suppressed: it belongs to the dead init
   * segment and must not become the relay's new init segment.
   */
  public applyEncoderBitrate(videoBitsPerSecond: number): boolean {
    this.videoBitsPerSecond = videoBitsPerSecond;
    if (!this.recorder || this.recorder.state === 'inactive') return false;
    if (this.status !== 'routing' || this.ws?.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify({ type: 'resume' }));
    } catch {
      return false;
    }
    try {
      this.recorder.ondataavailable = null;
    } catch {}
    this.restartRecorder();
    return true;
  }

  private stopRecorderOnly() {
    if (this.backpressureTimer) {
      window.clearInterval(this.backpressureTimer);
      this.backpressureTimer = null;
    }
    this.recorderPaused = false;
    if (this.recorder && this.recorder.state !== 'inactive') {
      try { this.recorder.stop(); } catch {}
    }
    this.recorder = null;
    this.pendingChunks = [];
    this.pendingBytes = 0;
  }

  /**
   * Start (or join) a broadcast. Idempotent: a second call while a start
   * is in flight returns the same promise, and a call while already live
   * is a no-op returning the existing session — it never starts a second
   * broadcast. Refuses to start when the program stream has no
   * functioning video or audio track.
   */
  public route(stream: MediaStream, destinations: Destination[], options: RouteOptions = {}): Promise<void> {
    if (this.startPromise) return this.startPromise;
    if (this.isActive()) return Promise.resolve();
    this.startPromise = this.routeInner(stream, destinations, options)
      .catch((err) => {
        // A scheduled reconnect owns the failure — the session is still
        // alive and retrying; do not report it as a dead broadcast.
        if (this.status !== 'reconnecting') {
          this.status = 'error';
          this.emitBroadcastStatus();
        }
        throw err;
      })
      .finally(() => {
        this.startPromise = null;
      });
    return this.startPromise;
  }

  private async routeInner(stream: MediaStream, destinations: Destination[], options: RouteOptions): Promise<void> {
    const enabled = destinations.filter((d) => d.isEnabled);
    if (enabled.length === 0) throw new Error('No destinations enabled');

    const validation = validateProgramStream(stream);
    if (!validation.ok) {
      throw new Error(`Cannot start broadcast: ${validation.issues.join(' ')}`);
    }

    this.intentionalDisconnect = false;
    this.stream = stream;
    this.destinations = enabled;
    this.droppedChunks = 0;
    this.droppedBytes = 0;
    this.bytesSentTotal = 0;
    this.sessionStartedAtMs = Date.now();

    const created = await this.createServerSession(options.rejoinSessionId);
    this.relaySessionId = created.sessionId;
    this.sessionTicket = created.ticket;
    this.sessionTicketUsed = Boolean(created.ticket);
    this.sessionOwnership = created.ticket ? 'server' : 'legacy';

    this.activeConnections.clear();
    for (const d of enabled) {
      this.activeConnections.set(d.id, {
        destination: d,
        status: 'connecting',
        connectedAt: null,
        bytesSent: 0,
        error: null,
        retryCount: 0,
        maxRetries: 3,
      });
      this.updateDestinationStatus(d.id, 'connecting');
    }
    this.emitBroadcastStatus(true);

    await this.openRelaySocket();
  }

  /** Rejoin an existing live session (same stream + destinations, new ticket). */
  public rejoin(sessionId: string, stream: MediaStream, destinations: Destination[]): Promise<void> {
    return this.route(stream, destinations, { rejoinSessionId: sessionId });
  }

  public getSessionId(): string {
    return this.relaySessionId;
  }

  /** Relay-reported status of one destination ('offline' when unknown). */
  public getDestinationStatus(destId: string): DestinationStatus {
    return this.activeConnections.get(destId)?.status ?? 'offline';
  }

  /** Human-readable error for one destination (null when it has none).
   *  Already enriched by explainDestinationError — plain language plus the
   *  fix — not the raw FFmpeg line. */
  public getDestinationError(destId: string): string | null {
    return this.activeConnections.get(destId)?.error ?? null;
  }

  public async disconnectAll(): Promise<void> {
    this.intentionalDisconnect = true;
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws?.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ type: 'stop' })); } catch {}
    }
    this.stopRecorderOnly();
    try { this.ws?.close(); } catch {}
    this.ws = null;
    for (const destId of this.activeConnections.keys()) this.updateDestinationStatus(destId, 'offline');
    this.activeConnections.clear();
    this.stream = null;
    this.destinations = [];
    this.relaySessionId = '';
    this.sessionTicket = '';
    this.sessionTicketUsed = false;
    this.everAuthenticated = false;
    this.reconnectAttempts = 0;
    this.bytesSentTotal = 0;
    this.sessionStartedAtMs = null;
    this.status = 'idle';
    this.emitBroadcastStatus(true);
  }

  public async addDestination(destination: Destination): Promise<void> {
    this.destinations.push(destination);
    this.activeConnections.set(destination.id, {
      destination,
      status: 'connecting',
      connectedAt: null,
      bytesSent: 0,
      error: null,
      retryCount: 0,
      maxRetries: 3,
    });
    this.syncDestinations();
    this.emitBroadcastStatus();
  }

  public async removeDestination(destId: string): Promise<void> {
    this.destinations = this.destinations.filter((d) => d.id !== destId);
    this.activeConnections.delete(destId);
    this.syncDestinations();
    this.updateDestinationStatus(destId, 'offline');
    this.emitBroadcastStatus();
  }

  private syncDestinations() {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({
      type: 'update_destinations',
      destinations: this.destinations.map((d) => ({
        id: d.id,
        serverUrl: d.serverUrl,
        streamKey: d.streamKey,
        platform: d.platform,
        name: d.name,
        ...(d.format ? { format: d.format } : {}),
      })),
    }));
  }

  private updateDestinationStatus(destId: string, status: DestinationStatus) {
    this.onStatusUpdate?.(destId, status);
  }

  public isActive(): boolean {
    return this.status === 'routing' || this.status === 'reconnecting';
  }

  public isStarting(): boolean {
    return this.startPromise !== null;
  }

  public getStats() {
    const values = Array.from(this.activeConnections.values());
    return {
      total: values.length,
      live: values.filter((c) => c.status === 'live').length,
      reconnecting: this.status === 'reconnecting',
      bufferedBytes: this.pendingBytes,
      /** Bytes sitting in the WebSocket send buffer (queue-depth signal). */
      socketBufferedBytes: this.ws?.bufferedAmount ?? 0,
      droppedChunks: this.droppedChunks,
      droppedBytes: this.droppedBytes,
      /** Total bytes sent on the ingest socket this broadcast. */
      bytesSent: this.bytesSentTotal,
      error: values.some((c) => c.status === 'error') ? 1 : 0,
    };
  }

  /**
   * Client-side usage snapshot for cost metering (item 16). The relay
   * meters the same session server-side; this is the director-side
   * view (ingest bytes + encoder bitrate + drops), for live cost
   * display and for reconciling against the relay's record.
   */
  public getUsageSnapshot() {
    return {
      sessionId: this.relaySessionId,
      startedAtMs: this.sessionStartedAtMs,
      bytesSent: this.bytesSentTotal,
      bitrateBps: this.videoBitsPerSecond,
      droppedChunks: this.droppedChunks,
      droppedBytes: this.droppedBytes,
      bufferedBytes: this.pendingBytes,
    };
  }
}
