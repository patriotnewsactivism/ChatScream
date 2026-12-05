/**
 * WebRTC Guest Camera Service — wireless cameras (Assembly Bible Phase 2,
 * item 9).
 *
 * Enables a second phone / laptop to join as a camera source via a QR code
 * or an expiring invite link (see services/guestInvites.ts). Works over any
 * internet connection using a lightweight WebSocket signaling server on the
 * backend plus server-issued ICE servers (STUN + TURN when configured —
 * see services/rtcConfig.ts).
 *
 * Architecture:
 *   Streamer (host)  ←→  /ws/signal/:room  ←→  Guest (camera)
 *
 * Join flow (waiting room):
 *   1. Guest opens the invite link and requests admission
 *      (`guest-join-request`). Until the director admits them they sit in
 *      the waiting room — no media flows.
 *   2. Director admits (`admitGuest`) or denies (`denyGuest`).
 *   3. Admitted guest creates an offer; the host answers; media flows over
 *      a per-guest RTCPeerConnection.
 *
 * SFU note: media currently flows peer-to-peer (one PeerConnection per
 * guest — a mesh). The negotiation is SFU-ready: the guest offers simulcast
 * encodings (high/medium/low) and the host polls per-guest getStats for
 * connection quality, so a selective-forwarding unit can take over routing
 * without changing the guest client. A production SFU server (LiveKit /
 * mediasoup) is still owed for large productions — see the header of
 * services/rtcConfig.ts and the item-9 report.
 *
 * Signaling messages (relayed verbatim by server/index.js):
 *   guest → host: guest-join-request, guest-offer, guest-ice, guest-left
 *   host → guest: admitted, denied, host-answer, host-ice, kick, guest-control
 */

import { buildWsUrl } from './apiClient';
import { getIceServers, deriveConnectionQuality, summarizePeerStats, type ConnectionQuality } from './rtcConfig';

export type { ConnectionQuality };

/** Remote-control actions the director may request of a guest camera. */
export type GuestControlAction =
  | 'flip-camera'
  | 'mute-mic'
  | 'unmute-mic'
  | 'mute-camera'
  | 'unmute-camera'
  /** Tally lights (Phase 3, item 14): program = on air (red), preview =
   * cued next (green), off = neither. */
  | 'tally-program'
  | 'tally-preview'
  | 'tally-off';

export interface GuestConnection {
  id: string;
  stream: MediaStream;
  displayName: string;
  connectedAt: Date;
  /** Latest polled connection quality (host side). */
  quality?: ConnectionQuality;
}

export interface WaitingGuest {
  id: string;
  displayName: string;
  requestedAt: Date;
}

type GuestStreamCallback = (guest: GuestConnection) => void;
type GuestLeaveCallback = (guestId: string) => void;
type GuestWaitingCallback = (guest: WaitingGuest) => void;
type GuestQualityCallback = (guestId: string, quality: ConnectionQuality) => void;

/** Simulcast layers the guest offers (SFU-ready; see header). */
const SIMULCAST_ENCODINGS: RTCRtpEncodingParameters[] = [
  { rid: 'h', maxBitrate: 2_500_000 },
  { rid: 'm', scaleResolutionDownBy: 2, maxBitrate: 800_000 },
  { rid: 'l', scaleResolutionDownBy: 4, maxBitrate: 200_000 },
];

export interface GuestHostOptions {
  onGuestWaiting?: GuestWaitingCallback;
  /** A waiting guest gave up / was removed before admission. */
  onWaitingGuestLeft?: GuestLeaveCallback;
  onGuestQuality?: GuestQualityCallback;
  /** Invite token to present when fetching server ICE servers. */
  inviteToken?: string;
  /** getStats poll interval in ms. Defaults to 2000. */
  qualityPollMs?: number;
}

export interface GuestJoinOptions {
  inviteToken?: string;
  /** Timeout waiting for admission, ms. Defaults to no timeout. */
  admitTimeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Waiting room — pure state, unit-tested without sockets or peers
// ---------------------------------------------------------------------------

export class GuestWaitingRoom {
  private waiting = new Map<string, WaitingGuest>();
  private admitted = new Set<string>();

  /** A guest asks to join. False when already waiting or admitted. */
  request(guest: WaitingGuest): boolean {
    if (this.waiting.has(guest.id) || this.admitted.has(guest.id)) return false;
    this.waiting.set(guest.id, guest);
    return true;
  }

  admit(guestId: string): WaitingGuest | null {
    const guest = this.waiting.get(guestId);
    if (!guest) return null;
    this.waiting.delete(guestId);
    this.admitted.add(guestId);
    return guest;
  }

  deny(guestId: string): WaitingGuest | null {
    const guest = this.waiting.get(guestId);
    if (!guest) return null;
    this.waiting.delete(guestId);
    return guest;
  }

  /** Remove a guest from every set (left, kicked, disconnected). */
  remove(guestId: string): void {
    this.waiting.delete(guestId);
    this.admitted.delete(guestId);
  }

  isWaiting(guestId: string): boolean {
    return this.waiting.has(guestId);
  }

  isAdmitted(guestId: string): boolean {
    return this.admitted.has(guestId);
  }

  listWaiting(): WaitingGuest[] {
    return [...this.waiting.values()];
  }
}

// ---------------------------------------------------------------------------
// Host side — manages a signaling room and accepts incoming guest connections
// ---------------------------------------------------------------------------

export class GuestHostService {
  private roomId: string;
  private ws: WebSocket | null = null;
  private peers = new Map<string, RTCPeerConnection>();
  private iceServers: RTCIceServer[] | null = null;
  private waitingRoom = new GuestWaitingRoom();
  private qualityTimer: ReturnType<typeof setInterval> | null = null;
  private prevBytesReceived = new Map<string, number>();
  private onGuestStream: GuestStreamCallback;
  private onGuestLeave: GuestLeaveCallback;
  private options: GuestHostOptions;

  constructor(
    roomId: string,
    onGuestStream: GuestStreamCallback,
    onGuestLeave: GuestLeaveCallback,
    options: GuestHostOptions = {},
  ) {
    this.roomId = roomId;
    this.onGuestStream = onGuestStream;
    this.onGuestLeave = onGuestLeave;
    this.options = options;
  }

  connect() {
    this.ws = new WebSocket(buildWsUrl(`/ws/signal/${this.roomId}`));

    this.ws.onopen = () => {
      this.send({ type: 'host-ready', roomId: this.roomId });
      console.log('[GuestHost] Connected to signaling room:', this.roomId);
    };

    this.ws.onmessage = (evt) => {
      const msg = JSON.parse(evt.data);
      void this.handleSignal(msg);
    };

    this.ws.onclose = () => {
      console.log('[GuestHost] Signaling disconnected');
    };

    this.startQualityPolling();
  }

  disconnect() {
    this.stopQualityPolling();
    this.peers.forEach((pc) => pc.close());
    this.peers.clear();
    this.prevBytesReceived.clear();
    this.ws?.close();
    this.ws = null;
  }

  /** Guests currently waiting for admission. */
  listWaitingGuests(): WaitingGuest[] {
    return this.waitingRoom.listWaiting();
  }

  /** Admit a waiting guest — they may now send their offer. */
  admitGuest(guestId: string): boolean {
    if (!this.waitingRoom.admit(guestId)) return false;
    this.send({ type: 'admitted', guestId });
    return true;
  }

  /** Deny a waiting guest — their client leaves the waiting room. */
  denyGuest(guestId: string): boolean {
    if (!this.waitingRoom.deny(guestId)) return false;
    this.send({ type: 'denied', guestId });
    return true;
  }

  /**
   * Ask a connected guest to change something on their side (flip camera,
   * mute mic/camera). The guest applies it only when they permit remote
   * control — see GuestClientService.setRemoteControlAllowed.
   */
  sendGuestControl(guestId: string, action: GuestControlAction): void {
    if (!this.peers.has(guestId)) return;
    this.send({ type: 'guest-control', guestId, action });
  }

  /** Kick a specific guest out of the room. */
  kickGuest(guestId: string) {
    this.waitingRoom.remove(guestId);
    this.peers.get(guestId)?.close();
    this.peers.delete(guestId);
    this.prevBytesReceived.delete(guestId);
    this.send({ type: 'kick', guestId });
    this.onGuestLeave(guestId);
  }

  private send(msg: object) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private async getIce(): Promise<RTCIceServer[]> {
    if (!this.iceServers) this.iceServers = await getIceServers(this.options.inviteToken);
    return this.iceServers;
  }

  private startQualityPolling() {
    this.stopQualityPolling();
    const intervalMs = this.options.qualityPollMs ?? 2000;
    if (!this.options.onGuestQuality || intervalMs <= 0) return;
    this.qualityTimer = setInterval(() => {
      void this.pollQuality();
    }, intervalMs);
  }

  private stopQualityPolling() {
    if (this.qualityTimer) {
      clearInterval(this.qualityTimer);
      this.qualityTimer = null;
    }
  }

  private async pollQuality() {
    const intervalSeconds = (this.options.qualityPollMs ?? 2000) / 1000;
    for (const [guestId, pc] of this.peers) {
      try {
        const report = await pc.getStats();
        const prevBytes = this.prevBytesReceived.get(guestId);
        const snapshot = summarizePeerStats(
          report as unknown as Iterable<Record<string, unknown>>,
          prevBytes,
          prevBytes === undefined ? undefined : intervalSeconds,
        );
        snapshot.iceState = pc.iceConnectionState;
        // Track inbound bytes for the next poll's bitrate.
        let bytes = 0;
        for (const entry of report as unknown as Iterable<Record<string, unknown>>) {
          if (entry.type === 'inbound-rtp' && typeof entry.bytesReceived === 'number') {
            bytes += entry.bytesReceived;
          }
        }
        if (bytes > 0) this.prevBytesReceived.set(guestId, bytes);
        this.options.onGuestQuality?.(guestId, deriveConnectionQuality(snapshot));
      } catch {
        // A peer that will not report stats is not a reason to drop it.
      }
    }
  }

  private async handleSignal(msg: any) {
    const { type, guestId } = msg;

    if (type === 'guest-join-request') {
      const added = this.waitingRoom.request({
        id: guestId,
        displayName: msg.displayName || `Guest ${this.waitingRoom.listWaiting().length + 1}`,
        requestedAt: new Date(),
      });
      if (added) this.options.onGuestWaiting?.(this.waitingRoom.listWaiting().find((g) => g.id === guestId)!);
      return;
    }

    if (type === 'guest-offer') {
      // No media before admission — the waiting room gates entry.
      if (!this.waitingRoom.isAdmitted(guestId)) return;
      const pc = new RTCPeerConnection({ iceServers: await this.getIce() });
      this.peers.set(guestId, pc);

      pc.onicecandidate = (evt) => {
        if (evt.candidate) {
          this.send({ type: 'host-ice', guestId, candidate: evt.candidate });
        }
      };

      pc.ontrack = (evt) => {
        const stream = evt.streams[0];
        if (stream) {
          this.onGuestStream({
            id: guestId,
            stream,
            displayName: msg.displayName || `Guest ${this.peers.size}`,
            connectedAt: new Date(),
          });
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (
          pc.iceConnectionState === 'disconnected' ||
          pc.iceConnectionState === 'failed' ||
          pc.iceConnectionState === 'closed'
        ) {
          this.waitingRoom.remove(guestId);
          this.peers.delete(guestId);
          this.prevBytesReceived.delete(guestId);
          this.onGuestLeave(guestId);
        }
      };

      await pc.setRemoteDescription(new RTCSessionDescription(msg.offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.send({ type: 'host-answer', guestId, answer });
    }

    if (type === 'guest-ice') {
      const pc = this.peers.get(guestId);
      if (pc && msg.candidate) {
        await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
      }
    }

    if (type === 'guest-left') {
      const wasWaiting = this.waitingRoom.isWaiting(guestId);
      this.waitingRoom.remove(guestId);
      this.peers.get(guestId)?.close();
      this.peers.delete(guestId);
      this.prevBytesReceived.delete(guestId);
      if (wasWaiting) {
        this.options.onWaitingGuestLeft?.(guestId);
      } else {
        this.onGuestLeave(guestId);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Guest side — joins a room and streams their camera to the host
// ---------------------------------------------------------------------------

export class GuestClientService {
  private roomId: string;
  private displayName: string;
  private guestId: string;
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private stream: MediaStream | null = null;
  private facingMode: 'user' | 'environment' = 'user';
  private remoteControlAllowed = true;
  private admitResolve: (() => void) | null = null;
  private admitReject: ((err: Error) => void) | null = null;

  constructor(roomId: string, displayName = 'Guest') {
    this.roomId = roomId;
    this.displayName = displayName;
    this.guestId = `guest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /** The guest's id, so the host can address remote-control messages at it. */
  get id(): string {
    return this.guestId;
  }

  /** The stream currently being sent (after flips it is a new MediaStream). */
  getStream(): MediaStream | null {
    return this.stream;
  }

  /**
   * Whether the director may flip/mute this camera remotely. Defaults to
   * true; the guest page exposes a toggle and the guest can turn it off at
   * any time — remote control only ever happens where the guest permits it.
   */
  setRemoteControlAllowed(allowed: boolean): void {
    this.remoteControlAllowed = allowed;
  }

  get isRemoteControlAllowed(): boolean {
    return this.remoteControlAllowed;
  }

  /**
   * Join the room: request admission, wait in the waiting room until the
   * director admits, then offer the camera stream. Rejects when denied.
   */
  async join(stream: MediaStream, opts: GuestJoinOptions = {}): Promise<void> {
    this.stream = stream;
    this.ws = new WebSocket(buildWsUrl(`/ws/signal/${this.roomId}`));

    await new Promise<void>((resolve, reject) => {
      this.ws!.onopen = () => resolve();
      this.ws!.onerror = () => reject(new Error('Signaling connection failed'));
    });

    this.ws.onmessage = (evt) => {
      const msg = JSON.parse(evt.data);
      void this.handleSignal(msg);
    };

    this.send({ type: 'guest-join-request', guestId: this.guestId, displayName: this.displayName });

    await new Promise<void>((resolve, reject) => {
      this.admitResolve = resolve;
      this.admitReject = reject;
      if (opts.admitTimeoutMs && opts.admitTimeoutMs > 0) {
        setTimeout(() => {
          if (this.admitReject) {
            this.admitReject(new Error('Admission timed out — the director did not respond'));
            this.admitResolve = null;
            this.admitReject = null;
          }
        }, opts.admitTimeoutMs);
      }
    });

    await this.startStreaming(opts.inviteToken);
  }

  /** Flip between front and rear cameras (also used by remote control). */
  async flipCamera(): Promise<boolean> {
    if (!this.stream) return false;
    const newFacing = this.facingMode === 'user' ? 'environment' : 'user';
    try {
      const newStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: newFacing },
        audio: false,
      });
      const [newVideoTrack] = newStream.getVideoTracks();
      const sender = this.pc
        ?.getSenders()
        ?.find((s: RTCRtpSender) => s.track?.kind === 'video');
      if (sender && newVideoTrack) await sender.replaceTrack(newVideoTrack);
      const oldVideoTrack = this.stream.getVideoTracks()[0];
      if (oldVideoTrack) oldVideoTrack.stop();
      // Rebind the page-facing stream. Prefer mutating the existing stream
      // (addTrack/removeTrack) so anything already holding it — the guest
      // page preview, the host's registry attachment — keeps working.
      // Fall back to a fresh MediaStream when the object is not mutable
      // (plain fakes in tests, some browsers).
      const audioTracks = this.stream.getAudioTracks();
      const mutable = this.stream as MediaStream & {
        removeTrack?: (track: MediaStreamTrack) => void;
        addTrack?: (track: MediaStreamTrack) => void;
      };
      if (
        oldVideoTrack &&
        newVideoTrack &&
        typeof mutable.removeTrack === 'function' &&
        typeof mutable.addTrack === 'function'
      ) {
        mutable.removeTrack(oldVideoTrack);
        mutable.addTrack(newVideoTrack);
      } else {
        try {
          this.stream = new MediaStream([...audioTracks, ...(newVideoTrack ? [newVideoTrack] : [])]);
        } catch {
          // No MediaStream constructor (non-browser env): keep the old
          // stream object; the sender already carries the new track.
        }
      }
      this.facingMode = newFacing;
      return true;
    } catch (err) {
      console.error('[Guest] Camera flip failed:', err);
      return false;
    }
  }

  leave() {
    this.send({ type: 'guest-left', guestId: this.guestId });
    this.admitReject?.(new Error('Left before admission'));
    this.admitResolve = null;
    this.admitReject = null;
    this.pc?.close();
    this.pc = null;
    this.ws?.close();
    this.ws = null;
  }

  private send(msg: object) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private async startStreaming(inviteToken?: string) {
    const stream = this.stream;
    if (!stream) throw new Error('No local stream to send');
    this.pc = new RTCPeerConnection({ iceServers: await getIceServers(inviteToken) });

    // Simulcast-ready video: three encodings so an SFU can forward the
    // right layer per viewer without re-encoding. Falls back to a plain
    // track when the browser does not support sendEncodings.
    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      try {
        this.pc.addTransceiver(videoTrack, {
          direction: 'sendonly',
          streams: [stream],
          sendEncodings: SIMULCAST_ENCODINGS,
        });
      } catch {
        this.pc.addTrack(videoTrack, stream);
      }
    }
    stream.getAudioTracks().forEach((track) => this.pc!.addTrack(track, stream));

    this.pc.onicecandidate = (evt) => {
      if (evt.candidate) {
        this.send({ type: 'guest-ice', guestId: this.guestId, candidate: evt.candidate });
      }
    };

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.send({
      type: 'guest-offer',
      guestId: this.guestId,
      displayName: this.displayName,
      offer,
    });
  }

  private async handleSignal(msg: any) {
    if (msg.type === 'admitted' && msg.guestId === this.guestId) {
      this.admitResolve?.();
      this.admitResolve = null;
      this.admitReject = null;
    }
    if (msg.type === 'denied' && msg.guestId === this.guestId) {
      this.admitReject?.(new Error('Admission denied by the director'));
      this.admitResolve = null;
      this.admitReject = null;
    }
    if (msg.type === 'host-answer' && this.pc) {
      await this.pc.setRemoteDescription(new RTCSessionDescription(msg.answer));
    }
    if (msg.type === 'host-ice' && this.pc && msg.candidate) {
      await this.pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
    }
    if (msg.type === 'kick' && (!msg.guestId || msg.guestId === this.guestId)) {
      console.log('[Guest] Kicked by host');
      this.leave();
    }
    if (msg.type === 'guest-control' && msg.guestId === this.guestId) {
      await this.applyRemoteControl(msg.action as GuestControlAction);
    }
  }

  private async applyRemoteControl(action: GuestControlAction): Promise<void> {
    if (!this.remoteControlAllowed) {
      console.log('[Guest] Remote control not permitted — ignoring', action);
      return;
    }
    const stream = this.stream;
    if (!stream) return;
    switch (action) {
      case 'flip-camera':
        await this.flipCamera();
        break;
      case 'mute-mic':
        stream.getAudioTracks().forEach((t) => {
          t.enabled = false;
        });
        break;
      case 'unmute-mic':
        stream.getAudioTracks().forEach((t) => {
          t.enabled = true;
        });
        break;
      case 'mute-camera':
        stream.getVideoTracks().forEach((t) => {
          t.enabled = false;
        });
        break;
      case 'unmute-camera':
        stream.getVideoTracks().forEach((t) => {
          t.enabled = true;
        });
        break;
      default:
        break;
    }
  }
}

// ---------------------------------------------------------------------------
// Utility: generate invite link (legacy bare link — prefer the expiring
// invites in services/guestInvites.ts; kept for back-compat)
// ---------------------------------------------------------------------------

export function generateGuestInviteUrl(roomId: string): string {
  return `${window.location.origin}/guest/${roomId}`;
}

export function generateRoomId(): string {
  return Math.random().toString(36).slice(2, 10);
}
