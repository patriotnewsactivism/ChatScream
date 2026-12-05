import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../backend', () => ({ getCurrentSessionToken: () => 'test-token' }));

import { DestinationRouter } from '../destinationRouter';
import type { Destination } from '../../types';

/** Controllable stand-in for the browser WebSocket. */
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

  fail() {
    this.onerror?.();
    this.close();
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

/** Flush the microtask queue (session fetch + res.json) so the fake socket exists. */
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('DestinationRouter (item 4)', () => {
  let fetchMode: 'ok' | 'legacy404' | 'unknownSession' = 'ok';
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
        if (fetchMode === 'legacy404') {
          return { ok: false, status: 404, text: async () => 'Not Found', json: async () => ({}) };
        }
        if (fetchMode === 'unknownSession') {
          return {
            ok: false,
            status: 404,
            text: async () => JSON.stringify({ code: 'unknown_session' }),
            json: async () => ({ code: 'unknown_session' }),
          };
        }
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
    fetchMode = 'ok';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const startLive = async (dests: Destination[] = [makeDest('d1'), makeDest('d2')]) => {
    const statuses: Array<[string, string]> = [];
    const health: any[] = [];
    const router = new DestinationRouter(
      'free',
      (id, status) => statuses.push([id, status]),
      undefined,
      (status) => health.push(status),
    );
    const promise = router.route(makeStream(), dests);
    // route() awaits the session fetch + res.json() before opening the
    // socket; flush those microtasks before touching the fake socket.
    await flush();
    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();
    ws.open();
    ws.receive({ type: 'authenticated', standbyActive: false });
    await promise;
    return { router, ws, statuses, health, dests };
  };

  it('is idempotent: duplicate starts share one session, never a second broadcast', async () => {
    const router = new DestinationRouter('free');
    const stream = makeStream();
    const dests = [makeDest('d1')];
    const p1 = router.route(stream, dests);
    const p2 = router.route(stream, dests);
    expect(p2).toBe(p1);
    await flush();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.receive({ type: 'authenticated', standbyActive: false });
    await p1;

    // Already live: a third start is a no-op.
    await router.route(stream, dests);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(router.getSessionId()).toBe('relay_test_1');
    expect(router.getBroadcastStatus().sessionOwnership).toBe('server');
  });

  it('starts with a server-owned session + ticket in the first auth message (never in the URL)', async () => {
    const { ws } = await startLive([makeDest('d1')]);
    expect(ws.url).toContain('session=relay_test_1');
    expect(ws.url).not.toContain('ticket=');
    // The single-use ticket travels in the first auth message, not the
    // query string, so it never lands in proxy access logs.
    expect(ws.sentJson()[0]).toEqual({ type: 'auth', ticket: 'ticket-2' });
    const sessionCall = fetchMock.mock.calls[0];
    expect(sessionCall[0]).toContain('/api/broadcast/sessions');
    expect(sessionCall[1].headers.authorization).toBe('Bearer test-token');
  });

  it('refuses to start when the program stream has no functioning audio track', async () => {
    const router = new DestinationRouter('free');
    await expect(router.route(makeStream(true, false), [makeDest('d1')])).rejects.toThrow(/audio/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('refuses to start when the program stream has no functioning video track', async () => {
    const router = new DestinationRouter('free');
    await expect(router.route(makeStream(false, true), [makeDest('d1')])).rejects.toThrow(/video/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to the legacy client-generated id when the relay has no session endpoint', async () => {
    fetchMode = 'legacy404';
    const router = new DestinationRouter('free');
    const promise = router.route(makeStream(), [makeDest('d1')]);
    await flush();
    const ws = FakeWebSocket.instances[0];
    ws.open();
    // Legacy flow: the client sends its token in an auth message.
    expect(ws.sentJson()[0]).toEqual({ type: 'auth', token: 'test-token' });
    ws.receive({ type: 'authenticated', standbyActive: false });
    await promise;
    expect(router.getSessionId()).toMatch(/^relay_/);
    expect(router.getBroadcastStatus().sessionOwnership).toBe('legacy');
  });

  it('rejoin mints a ticket for the existing session id', async () => {
    const router = new DestinationRouter('free');
    const promise = router.rejoin('relay_existing', makeStream(), [makeDest('d1')]);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body).toEqual({ sessionId: 'relay_existing' });
    await flush();
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toContain('session=relay_existing');
    ws.open();
    ws.receive({ type: 'authenticated', standbyActive: false });
    await promise;
    expect(router.getSessionId()).toBe('relay_existing');
  });

  it('rejoin of a dead session fails loudly instead of silently starting fresh', async () => {
    fetchMode = 'unknownSession';
    const router = new DestinationRouter('free');
    await expect(router.rejoin('relay_gone', makeStream(), [makeDest('d1')])).rejects.toThrow(
      /no longer live/,
    );
  });

  it('isolates a failing destination: others keep streaming, only it retries', async () => {
    vi.useFakeTimers();
    const { router, ws } = await startLive();
    ws.receive({ type: 'destination_connected', destId: 'd1' });
    expect(router.getBroadcastStatus()).toMatchObject({ state: 'degraded', live: 1, total: 2 });

    ws.receive({ type: 'destination_error', destId: 'd2', message: 'bad stream key' });
    expect(router.getDestinationStatus('d1')).toBe('live');
    expect(router.getDestinationStatus('d2')).toBe('connecting');
    expect(router.isActive()).toBe(true);

    await vi.advanceTimersByTimeAsync(5000);
    const retries = ws.sentJson().filter((m) => m.type === 'retry_destination');
    expect(retries).toEqual([{ type: 'retry_destination', destId: 'd2' }]);
    expect(router.getDestinationStatus('d1')).toBe('live');

    // Exhaust retries: d2 ends in error, d1 is still live, broadcast degraded.
    ws.receive({ type: 'destination_error', destId: 'd2', message: 'bad stream key' });
    await vi.advanceTimersByTimeAsync(10000);
    ws.receive({ type: 'destination_error', destId: 'd2', message: 'bad stream key' });
    await vi.advanceTimersByTimeAsync(20000);
    ws.receive({ type: 'destination_error', destId: 'd2', message: 'bad stream key' });
    expect(router.getDestinationStatus('d2')).toBe('error');
    expect(router.getDestinationStatus('d1')).toBe('live');
    expect(router.getBroadcastStatus()).toMatchObject({ state: 'degraded', live: 1, total: 2 });
    expect(router.isActive()).toBe(true);
  });

  it('reports real status: connecting -> degraded -> live -> failed', async () => {
    vi.useFakeTimers();
    const { router, ws, health } = await startLive();
    expect(router.getBroadcastStatus().state).toBe('connecting');
    ws.receive({ type: 'destination_connected', destId: 'd1' });
    expect(router.getBroadcastStatus().state).toBe('degraded');
    ws.receive({ type: 'destination_connected', destId: 'd2' });
    expect(router.getBroadcastStatus().state).toBe('live');
    expect(health.map((h) => h.state)).toContain('live');

    // Both destinations fail and exhaust retries -> failed, not "live".
    ws.receive({ type: 'destination_error', destId: 'd1', message: 'x' });
    ws.receive({ type: 'destination_error', destId: 'd2', message: 'x' });
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(40000);
      ws.receive({ type: 'destination_error', destId: 'd1', message: 'x' });
      ws.receive({ type: 'destination_error', destId: 'd2', message: 'x' });
    }
    expect(router.getBroadcastStatus().state).toBe('failed');
  });

  it('on reconnect with standby active, sends resume and restarts the encoder for a fresh init segment + keyframe', async () => {
    vi.useFakeTimers();
    const { router } = await startLive([makeDest('d1')]);
    const firstRecorder = FakeMediaRecorder.instances[0];
    expect(firstRecorder.state).toBe('recording');

    const ws = FakeWebSocket.instances[0];
    ws.close(); // drop the socket; reconnect is scheduled with backoff
    expect(router.getBroadcastStatus().state).toBe('reconnecting');

    await vi.advanceTimersByTimeAsync(1500);
    expect(FakeWebSocket.instances).toHaveLength(2);
    const ws2 = FakeWebSocket.instances[1];
    // Re-attach mints a fresh ticket for the SAME session.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1].body))).toEqual({ sessionId: 'relay_test_1' });

    ws2.open();
    ws2.receive({ type: 'authenticated', standbyActive: true, resumed: true });
    expect(ws2.sentJson()).toContainEqual({ type: 'resume' });
    expect(firstRecorder.state).toBe('inactive');
    expect(FakeMediaRecorder.instances).toHaveLength(2);
    expect(FakeMediaRecorder.instances[1].state).toBe('recording');
    expect(router.getBroadcastStatus().state).toBe('connecting');
  });

  it('on reconnect without standby, keeps the same encoder running (no resume needed)', async () => {
    vi.useFakeTimers();
    await startLive([makeDest('d1')]);
    const ws = FakeWebSocket.instances[0];
    ws.close();
    await vi.advanceTimersByTimeAsync(1500);
    const ws2 = FakeWebSocket.instances[1];
    ws2.open();
    ws2.receive({ type: 'authenticated', standbyActive: false, resumed: true });
    expect(ws2.sentJson()).not.toContainEqual({ type: 'resume' });
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    expect(FakeMediaRecorder.instances[0].state).toBe('recording');
  });

  it('drops chunks and pauses the encoder under WebSocket backpressure instead of queueing unboundedly', async () => {
    const { router, ws } = await startLive([makeDest('d1')]);
    const recorder = FakeMediaRecorder.instances[0];
    ws.bufferedAmount = 9 * 1024 * 1024; // above the high watermark
    recorder.emit(2048);
    expect(router.getStats().droppedChunks).toBe(1);
    expect(recorder.state).toBe('paused');
    expect(ws.sent.filter((d) => d instanceof Blob)).toHaveLength(0);

    ws.bufferedAmount = 0; // socket drains
    await new Promise((r) => setTimeout(r, 600));
    expect(recorder.state).toBe('recording');
    recorder.emit(1024);
    expect(ws.sent.filter((d) => d instanceof Blob)).toHaveLength(1);
  });

  it('route() while a reconnect is pending is a no-op, not a second broadcast', async () => {
    vi.useFakeTimers();
    const { router } = await startLive([makeDest('d1')]);
    FakeWebSocket.instances[0].close();
    expect(router.getBroadcastStatus().state).toBe('reconnecting');
    await router.route(makeStream(), [makeDest('d1')]);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
