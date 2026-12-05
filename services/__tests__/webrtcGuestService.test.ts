import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../rtcConfig', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../rtcConfig')>();
  return {
    ...actual,
    getIceServers: vi.fn(async () => [{ urls: 'stun:stun.l.google.com:19302' }]),
  };
});

import {
  GuestClientService,
  GuestHostService,
  GuestWaitingRoom,
} from '../webrtcGuestService';

// ── fakes ──────────────────────────────────────────────────────────────────

class MockWebSocket {
  static OPEN = 1;
  static instances: MockWebSocket[] = [];
  readyState = 1;
  url: string;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((evt: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
  }

  /** Deliver a signaling message from a peer. */
  receive(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }

  sentOfType(type: string): Record<string, unknown>[] {
    return this.sent.map((s) => JSON.parse(s)).filter((m) => m.type === type);
  }
}

class MockPeerConnection {
  static instances: MockPeerConnection[] = [];
  iceConnectionState = 'new';
  config: RTCConfiguration;
  onicecandidate: ((evt: { candidate: unknown }) => void) | null = null;
  ontrack: ((evt: { streams: MediaStream[] }) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  senders: { track?: { kind: string }; replaceTrack?: (...args: unknown[]) => Promise<void> }[] = [];
  addTransceiver = vi.fn(() => ({ sender: {} }));
  addTrack = vi.fn(() => ({}));
  getStats = vi.fn(async () => []);

  constructor(config: RTCConfiguration) {
    this.config = config;
    MockPeerConnection.instances.push(this);
  }

  async createOffer() {
    return { type: 'offer', sdp: 'mock-offer' };
  }

  async createAnswer() {
    return { type: 'answer', sdp: 'mock-answer' };
  }

  async setLocalDescription(_desc: unknown) {}
  async setRemoteDescription(_desc: unknown) {}
  async addIceCandidate(_candidate: unknown) {}
  getSenders() {
    return this.senders as unknown as RTCRtpSender[];
  }
  close() {
    this.iceConnectionState = 'closed';
  }
}

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const fakeTrack = (kind: 'audio' | 'video') =>
  ({ kind, enabled: true, stop: vi.fn(), getSettings: () => ({}) }) as unknown as MediaStreamTrack;

// jsdom ships no MediaStream — the flip path builds one, so provide a
// minimal constructor for tests (real browsers have the real one).
class FakeMediaStream {
  tracks: MediaStreamTrack[];
  constructor(tracks: MediaStreamTrack[] = []) {
    this.tracks = tracks;
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getTracks() {
    return this.tracks;
  }
}

const fakeStream = () => {
  const video = fakeTrack('video');
  const audio = fakeTrack('audio');
  return {
    stream: {
      getTracks: () => [video, audio],
      getVideoTracks: () => [video],
      getAudioTracks: () => [audio],
    } as unknown as MediaStream,
    video,
    audio,
  };
};

describe('GuestWaitingRoom', () => {
  it('gates entry: request → admit → offer, deny removes', () => {
    const room = new GuestWaitingRoom();
    expect(room.request({ id: 'g1', displayName: 'Phone', requestedAt: new Date() })).toBe(true);
    // A second request from the same guest is a no-op, not a duplicate.
    expect(room.request({ id: 'g1', displayName: 'Phone', requestedAt: new Date() })).toBe(false);
    expect(room.listWaiting()).toHaveLength(1);
    expect(room.isWaiting('g1')).toBe(true);
    expect(room.isAdmitted('g1')).toBe(false);

    expect(room.admit('g1')?.id).toBe('g1');
    expect(room.isAdmitted('g1')).toBe(true);
    expect(room.listWaiting()).toHaveLength(0);
    expect(room.admit('g1')).toBeNull();

    expect(room.request({ id: 'g2', displayName: 'Laptop', requestedAt: new Date() })).toBe(true);
    expect(room.deny('g2')?.id).toBe('g2');
    expect(room.isWaiting('g2')).toBe(false);

    room.remove('g1');
    expect(room.isAdmitted('g1')).toBe(false);
  });
});

describe('GuestHostService waiting room', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    MockPeerConnection.instances = [];
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWebSocket;
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = MockPeerConnection;
    (globalThis as unknown as { RTCSessionDescription: unknown }).RTCSessionDescription = class {
      constructor(init: Record<string, unknown>) {
        Object.assign(this, init);
      }
    };
    (globalThis as unknown as { RTCIceCandidate: unknown }).RTCIceCandidate = class {
      constructor(init: Record<string, unknown>) {
        Object.assign(this, init);
      }
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const connectHost = () => {
    const onStream = vi.fn();
    const onLeave = vi.fn();
    const onWaiting = vi.fn();
    const onQuality = vi.fn();
    const host = new GuestHostService('room1', onStream, onLeave, {
      onGuestWaiting: onWaiting,
      onGuestQuality: onQuality,
      qualityPollMs: 0,
    });
    host.connect();
    const ws = MockWebSocket.instances.at(-1)!;
    ws.onopen?.();
    return { host, ws, onStream, onLeave, onWaiting, onQuality };
  };

  it('holds a guest in the waiting room until admitted, then answers the offer', async () => {
    const { host, ws, onStream, onWaiting } = connectHost();

    ws.receive({ type: 'guest-join-request', guestId: 'g1', displayName: 'Phone' });
    expect(onWaiting).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'g1', displayName: 'Phone' }),
    );
    expect(host.listWaitingGuests()).toHaveLength(1);

    // An offer before admission is ignored — no media, no answer.
    ws.receive({ type: 'guest-offer', guestId: 'g1', displayName: 'Phone', offer: { type: 'offer', sdp: 'x' } });
    await flush();
    expect(ws.sentOfType('host-answer')).toHaveLength(0);
    expect(MockPeerConnection.instances).toHaveLength(0);

    // Admit, then the offer is answered.
    expect(host.admitGuest('g1')).toBe(true);
    expect(ws.sentOfType('admitted')).toHaveLength(1);
    expect(host.listWaitingGuests()).toHaveLength(0);
    ws.receive({ type: 'guest-offer', guestId: 'g1', displayName: 'Phone', offer: { type: 'offer', sdp: 'x' } });
    await flush();
    expect(ws.sentOfType('host-answer')).toHaveLength(1);
    expect(MockPeerConnection.instances).toHaveLength(1);

    // A track delivers the guest stream to the studio.
    const { stream } = fakeStream();
    MockPeerConnection.instances[0].ontrack?.({ streams: [stream] });
    expect(onStream).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'g1', stream, displayName: 'Phone' }),
    );

    host.disconnect();
  });

  it('denies a waiting guest and ignores further offers from them', async () => {
    const { host, ws } = connectHost();
    ws.receive({ type: 'guest-join-request', guestId: 'g2', displayName: 'Laptop' });
    expect(host.denyGuest('g2')).toBe(true);
    expect(ws.sentOfType('denied')).toHaveLength(1);
    ws.receive({ type: 'guest-offer', guestId: 'g2', displayName: 'Laptop', offer: { type: 'offer', sdp: 'x' } });
    await flush();
    expect(ws.sentOfType('host-answer')).toHaveLength(0);
    host.disconnect();
  });

  it('forwards remote-control actions to a connected guest', async () => {
    const { host, ws } = connectHost();
    ws.receive({ type: 'guest-join-request', guestId: 'g1', displayName: 'Phone' });
    host.admitGuest('g1');
    ws.receive({ type: 'guest-offer', guestId: 'g1', displayName: 'Phone', offer: { type: 'offer', sdp: 'x' } });
    await flush();
    host.sendGuestControl('g1', 'flip-camera');
    expect(ws.sentOfType('guest-control')).toEqual([
      expect.objectContaining({ guestId: 'g1', action: 'flip-camera' }),
    ]);
    // Unknown guest: nothing sent.
    host.sendGuestControl('nope', 'mute-mic');
    expect(ws.sentOfType('guest-control')).toHaveLength(1);
    host.disconnect();
  });
});

describe('GuestClientService', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    MockPeerConnection.instances = [];
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWebSocket;
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = MockPeerConnection;
    (globalThis as unknown as { MediaStream: unknown }).MediaStream = FakeMediaStream;
    (globalThis as unknown as { RTCSessionDescription: unknown }).RTCSessionDescription = class {
      constructor(init: Record<string, unknown>) {
        Object.assign(this, init);
      }
    };
    (globalThis as unknown as { RTCIceCandidate: unknown }).RTCIceCandidate = class {
      constructor(init: Record<string, unknown>) {
        Object.assign(this, init);
      }
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('waits for admission before offering, then streams with simulcast', async () => {
    const { stream } = fakeStream();
    const guest = new GuestClientService('room1', 'Phone');
    const joining = guest.join(stream);
    const ws = MockWebSocket.instances.at(-1)!;
    ws.onopen?.();
    await flush();
    expect(ws.sentOfType('guest-join-request')).toHaveLength(1);
    // Still waiting: no offer yet.
    expect(ws.sentOfType('guest-offer')).toHaveLength(0);

    ws.receive({ type: 'admitted', guestId: guest.id });
    await joining;
    expect(ws.sentOfType('guest-offer')).toHaveLength(1);
    // Simulcast: the video track went out as a transceiver with 3 encodings.
    const pc = MockPeerConnection.instances.at(-1)!;
    expect(pc.addTransceiver).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'video' }),
      expect.objectContaining({
        sendEncodings: expect.arrayContaining([
          expect.objectContaining({ rid: 'h' }),
          expect.objectContaining({ rid: 'm' }),
          expect.objectContaining({ rid: 'l' }),
        ]),
      }),
    );
    guest.leave();
  });

  it('rejects when the director denies admission', async () => {
    const { stream } = fakeStream();
    const guest = new GuestClientService('room1', 'Phone');
    const joining = guest.join(stream);
    const ws = MockWebSocket.instances.at(-1)!;
    ws.onopen?.();
    await flush();
    ws.receive({ type: 'denied', guestId: guest.id });
    await expect(joining).rejects.toThrow(/denied/i);
    expect(ws.sentOfType('guest-offer')).toHaveLength(0);
    guest.leave();
  });

  it('applies remote control only when the guest permits it', async () => {
    const { stream, audio, video } = fakeStream();
    const guest = new GuestClientService('room1', 'Phone');
    const joining = guest.join(stream);
    const ws = MockWebSocket.instances.at(-1)!;
    ws.onopen?.();
    await flush();
    ws.receive({ type: 'admitted', guestId: guest.id });
    await joining;

    ws.receive({ type: 'guest-control', guestId: guest.id, action: 'mute-mic' });
    await flush();
    expect(audio.enabled).toBe(false);

    guest.setRemoteControlAllowed(false);
    ws.receive({ type: 'guest-control', guestId: guest.id, action: 'unmute-mic' });
    await flush();
    expect(audio.enabled).toBe(false);

    guest.setRemoteControlAllowed(true);
    ws.receive({ type: 'guest-control', guestId: guest.id, action: 'mute-camera' });
    await flush();
    expect(video.enabled).toBe(false);
    guest.leave();
  });

  it('flips the camera by replacing the video track', async () => {
    const { stream, video } = fakeStream();
    const newVideo = fakeTrack('video');
    const newStream = {
      getVideoTracks: () => [newVideo],
      getAudioTracks: () => [],
      getTracks: () => [newVideo],
    } as unknown as MediaStream;
    const replaceTrack = vi.fn(async () => {});
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn(async () => newStream) },
      configurable: true,
    });

    const guest = new GuestClientService('room1', 'Phone');
    const joining = guest.join(stream);
    const ws = MockWebSocket.instances.at(-1)!;
    ws.onopen?.();
    await flush();
    ws.receive({ type: 'admitted', guestId: guest.id });
    await joining;

    const pc = MockPeerConnection.instances.at(-1)!;
    pc.senders = [{ track: video, replaceTrack }];
    expect(await guest.flipCamera()).toBe(true);
    expect(replaceTrack).toHaveBeenCalledWith(newVideo);
    expect(video.stop).toHaveBeenCalled();
    expect(guest.getStream()?.getVideoTracks()).toEqual([newVideo]);
    guest.leave();
  });
});
