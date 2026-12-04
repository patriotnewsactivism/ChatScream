import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../backend', () => ({ getCurrentSessionToken: () => 'test-token' }));

import { DestinationRouter } from '../destinationRouter';
import type { Destination } from '../../types';

/** Controllable stand-in for the browser WebSocket (mirrors destinationRouter.test.ts). */
class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  url: string;
  readyState = 0;
  bufferedAmount = 0;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((evt: { data: any }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: any) {
    this.sent.push(data);
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  receive(msg: unknown) {
    this.onmessage?.({ data: typeof msg === 'string' ? msg : JSON.stringify(msg) });
  }

  sentJson(): any[] {
    return this.sent.filter((d) => typeof d === 'string').map((d) => JSON.parse(d));
  }
}

/** Controllable stand-in for MediaRecorder. */
class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported = () => true;

  state = 'inactive';
  ondataavailable: ((evt: { data: Blob }) => void) | null = null;

  constructor(
    public stream: any,
    public options?: any,
  ) {
    FakeMediaRecorder.instances.push(this);
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
  }

  pause() {
    this.state = 'paused';
  }

  resume() {
    this.state = 'recording';
  }

  emit(size: number) {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(size)]) });
  }
}

const liveTrack = (kind: string) => ({ kind, readyState: 'live', enabled: true });

const makeStream = (video = true, audio = true) =>
  ({
    getVideoTracks: () => (video ? [liveTrack('video')] : []),
    getAudioTracks: () => (audio ? [liveTrack('audio')] : []),
  }) as unknown as MediaStream;

const makeDest = (id: string, platform: any = 'youtube'): Destination => ({
  id,
  platform,
  name: `Dest ${id}`,
  streamKey: `key-${id}`,
  serverUrl: 'rtmp://example.com/live/',
  authType: 'manual',
  isEnabled: true,
  status: 'offline',
});

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('DestinationRouter encoder bitrate (item 5)', () => {
  let fetchMock: any;
  let origWebSocket: any;
  let origMediaRecorder: any;
  let origFetch: any;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    FakeMediaRecorder.instances = [];
    origWebSocket = (globalThis as any).WebSocket;
    origMediaRecorder = (globalThis as any).MediaRecorder;
    origFetch = (globalThis as any).fetch;
    (globalThis as any).WebSocket = FakeWebSocket;
    (globalThis as any).MediaRecorder = FakeMediaRecorder;
    fetchMock = vi.fn(async (url: string, init?: any) => {
      if (String(url).includes('/api/broadcast/sessions')) {
        const body = JSON.parse(String(init?.body || '{}'));
        return {
          ok: true,
          status: 201,
          json: async () => ({ sessionId: body.sessionId || 'relay_test_1', ticket: 'ticket-2' }),
          text: async () => '',
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    (globalThis as any).fetch = fetchMock;
  });

  afterEach(() => {
    (globalThis as any).WebSocket = origWebSocket;
    (globalThis as any).MediaRecorder = origMediaRecorder;
    (globalThis as any).fetch = origFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const startLive = async (dests: Destination[] = [makeDest('d1'), makeDest('d2')]) => {
    const router = new DestinationRouter('free');
    const promise = router.route(makeStream(), dests);
    await flush();
    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();
    ws.open();
    ws.receive({ type: 'authenticated', standbyActive: false });
    await promise;
    return { router, ws, dests };
  };

  it('creates the broadcast encoder with the staged bitrate', async () => {
    const router = new DestinationRouter('free');
    router.setEncoderBitrate(5_000_000);
    expect(router.getEncoderBitrate()).toBe(5_000_000);
    const promise = router.route(makeStream(), [makeDest('d1')]);
    await flush();
    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.receive({ type: 'authenticated', standbyActive: false });
    await promise;
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    expect(FakeMediaRecorder.instances[0].options.videoBitsPerSecond).toBe(5_000_000);
    expect(FakeMediaRecorder.instances[0].state).toBe('recording');
  });

  it('defaults the encoder to the Mobile-standard bitrate (2.5 Mbps)', async () => {
    await startLive([makeDest('d1')]);
    expect(FakeMediaRecorder.instances[0].options.videoBitsPerSecond).toBe(2_500_000);
  });

  it('controlled restart: resume first, then a fresh encoder at the new bitrate', async () => {
    const { router, ws } = await startLive();
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    const firstRecorder = FakeMediaRecorder.instances[0];

    const restarted = router.applyEncoderBitrate(600_000);
    expect(restarted).toBe(true);

    // The relay is told a new init segment is coming BEFORE the encoder
    // restarts, so it can respawn the destination feeds cleanly.
    const sent = ws.sentJson();
    expect(sent).toContainEqual({ type: 'resume' });

    // Old encoder stopped, new encoder recording at the new bitrate.
    expect(firstRecorder.state).toBe('inactive');
    expect(FakeMediaRecorder.instances).toHaveLength(2);
    const secondRecorder = FakeMediaRecorder.instances[1];
    expect(secondRecorder.state).toBe('recording');
    expect(secondRecorder.options.videoBitsPerSecond).toBe(600_000);
    expect(router.getEncoderBitrate()).toBe(600_000);
  });

  it('controlled restart preserves the session and the destinations', async () => {
    const { router, ws } = await startLive();
    ws.receive({ type: 'destination_connected', destId: 'd1' });
    ws.receive({ type: 'destination_connected', destId: 'd2' });
    expect(router.getBroadcastStatus()).toMatchObject({ state: 'live', live: 2, total: 2 });
    const sessionId = router.getSessionId();

    expect(router.applyEncoderBitrate(1_200_000)).toBe(true);

    // Same session, same socket, no reconnect: still 'live', still 2/2.
    expect(router.getSessionId()).toBe(sessionId);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(router.getBroadcastStatus()).toMatchObject({ state: 'live', live: 2, total: 2 });
    expect(router.isActive()).toBe(true);
  });

  it('suppresses the old encoder final chunk so it cannot become the new init segment', async () => {
    const { router } = await startLive();
    const firstRecorder = FakeMediaRecorder.instances[0];
    expect(firstRecorder.ondataavailable).not.toBeNull();

    router.applyEncoderBitrate(1_200_000);

    // Handler detached before stop(): the dead segment's trailing chunk
    // is dropped instead of being sent after the resume message.
    expect(firstRecorder.ondataavailable).toBeNull();
    expect(FakeMediaRecorder.instances[1].ondataavailable).not.toBeNull();
  });

  it('stages the bitrate without restarting when nothing is recording', async () => {
    const router = new DestinationRouter('free');
    expect(router.applyEncoderBitrate(8_000_000)).toBe(false);
    expect(router.getEncoderBitrate()).toBe(8_000_000);
    expect(FakeMediaRecorder.instances).toHaveLength(0);
  });

  it('reports socket queue depth for the quality controller', async () => {
    const { router, ws } = await startLive();
    ws.bufferedAmount = 1_234_567;
    expect(router.getStats()).toMatchObject({ socketBufferedBytes: 1_234_567 });
    expect(router.getStats().bufferedBytes).toBe(0);
  });
});
