import { describe, it, expect, vi } from 'vitest';
import {
  computeObsAuthResponse,
  DEFAULT_OBS_WS_URL,
  obsBridgeUrl,
  OBSWebSocketClient,
} from '../obsWebSocket';

/** Deterministic stand-in hash: "sha256:<input>". */
const fakeHash = async (input: string) => `sha256:${input}`;

class FakeSocket {
  sent: string[] = [];
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  closed = false;
  send = vi.fn((data: string) => {
    this.sent.push(data);
  });
  close = vi.fn(() => {
    this.closed = true;
    this.onclose?.({});
  });
  /** Deliver a message from the (fake) OBS server. */
  receive(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
  open() {
    this.onopen?.({});
  }
}

const hello = (auth?: { salt: string; challenge: string }) => ({
  op: 0,
  d: { obsVersion: '30.0.0', obsWebSocketVersion: '5.4.0', rpcVersion: 1, ...(auth ? { authentication: auth } : {}) },
});

describe('obsWebSocket', () => {
  it('computes the v5 auth response from password + salt + challenge', async () => {
    const response = await computeObsAuthResponse('secret', 'salt123', 'challenge456', fakeHash);
    expect(response).toBe('sha256:sha256:secretsalt123challenge456');
  });

  it('uses the localhost default and builds bridge URLs', () => {
    expect(DEFAULT_OBS_WS_URL).toBe('ws://127.0.0.1:4455');
    expect(obsBridgeUrl('ws://api.example.com')).toBe('ws://api.example.com/ws/obs-bridge');
    expect(obsBridgeUrl('wss://api.example.com/')).toBe('wss://api.example.com/ws/obs-bridge');
  });

  it('identifies without auth when the server asks for none', async () => {
    const socket = new FakeSocket();
    const client = new OBSWebSocketClient({
      createSocket: () => socket as never,
      sha256Base64: fakeHash,
    });
    const connected = client.connect('ws://127.0.0.1:4455');
    socket.open();
    socket.receive(hello());
    // Identify (op 1) is sent in response to Hello.
    const identify = JSON.parse(socket.sent[0]);
    expect(identify.op).toBe(1);
    expect(identify.d.rpcVersion).toBe(1);
    expect(identify.d.authentication).toBeUndefined();
    socket.receive({ op: 2, d: { obsVersion: '30.0.0', obsWebSocketVersion: '5.4.0', rpcVersion: 1 } });
    await expect(connected).resolves.toMatchObject({ obsVersion: '30.0.0' });
    expect(client.getStatus()).toBe('connected');
  });

  it('answers the auth challenge with the hashed response', async () => {
    const socket = new FakeSocket();
    const client = new OBSWebSocketClient({
      createSocket: () => socket as never,
      sha256Base64: fakeHash,
    });
    const connected = client.connect('ws://127.0.0.1:4455', 'hunter2');
    socket.open();
    socket.receive(hello({ salt: 's1', challenge: 'c1' }));
    // The auth hash is async — flush microtasks before reading the send.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const identify = JSON.parse(socket.sent[0]);
    expect(identify.d.authentication).toBe('sha256:sha256:hunter2s1c1');
    socket.receive({ op: 2, d: { obsVersion: '30.0.0', obsWebSocketVersion: '5.4.0', rpcVersion: 1 } });
    await expect(connected).resolves.toBeDefined();
  });

  it('rejects connect when OBS requires a password and none is given', async () => {
    const socket = new FakeSocket();
    const client = new OBSWebSocketClient({
      createSocket: () => socket as never,
      sha256Base64: fakeHash,
    });
    const connected = client.connect('ws://127.0.0.1:4455');
    socket.open();
    socket.receive(hello({ salt: 's1', challenge: 'c1' }));
    await expect(connected).rejects.toThrow('OBS requires a password');
    expect(client.getStatus()).toBe('error');
  });

  it('correlates requests with responses and forwards events', async () => {
    const socket = new FakeSocket();
    const client = new OBSWebSocketClient({
      createSocket: () => socket as never,
      sha256Base64: fakeHash,
    });
    const connected = client.connect('ws://127.0.0.1:4455');
    socket.open();
    socket.receive(hello());
    socket.receive({ op: 2, d: { obsVersion: '30.0.0', obsWebSocketVersion: '5.4.0', rpcVersion: 1 } });
    await connected;

    const events: Array<{ eventType: string }> = [];
    client.onEvent((e) => events.push(e));

    const scenesPromise = client.getSceneList();
    const request = JSON.parse(socket.sent[1]);
    expect(request.op).toBe(6);
    expect(request.d.requestType).toBe('GetSceneList');
    socket.receive({
      op: 7,
      d: {
        requestType: 'GetSceneList',
        requestId: request.d.requestId,
        requestStatus: { result: true, code: 100 },
        responseData: {
          scenes: [{ sceneName: 'Main', sceneIndex: 0 }],
          currentProgramSceneName: 'Main',
        },
      },
    });
    await expect(scenesPromise).resolves.toEqual({
      scenes: [{ sceneName: 'Main', sceneIndex: 0 }],
      currentProgramSceneName: 'Main',
    });

    socket.receive({ op: 5, d: { eventType: 'CurrentProgramSceneChanged', eventData: { sceneName: 'Main' } } });
    expect(events).toEqual([
      { eventType: 'CurrentProgramSceneChanged', eventData: { sceneName: 'Main' } },
    ]);
  });

  it('rejects requests when not connected', async () => {
    const client = new OBSWebSocketClient({ createSocket: () => new FakeSocket() as never });
    await expect(client.getSceneList()).rejects.toThrow('Not connected to OBS');
  });

  it('rejects a failed OBS request with the server comment', async () => {
    const socket = new FakeSocket();
    const client = new OBSWebSocketClient({
      createSocket: () => socket as never,
      sha256Base64: fakeHash,
    });
    const connected = client.connect('ws://127.0.0.1:4455');
    socket.open();
    socket.receive(hello());
    socket.receive({ op: 2, d: { obsVersion: '30.0.0', obsWebSocketVersion: '5.4.0', rpcVersion: 1 } });
    await connected;
    const failing = client.setCurrentProgramScene('Missing');
    const request = JSON.parse(socket.sent[1]);
    socket.receive({
      op: 7,
      d: {
        requestType: 'SetCurrentProgramScene',
        requestId: request.d.requestId,
        requestStatus: { result: false, code: 600, comment: 'No scene with that name.' },
      },
    });
    await expect(failing).rejects.toThrow('No scene with that name.');
  });
});
