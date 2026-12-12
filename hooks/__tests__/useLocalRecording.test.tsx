/**
 * useLocalRecording tests — chunked local recording streams to IndexedDB
 * (no in-memory Blob), exports on stop, and surfaces crash-recovered
 * sessions from previous tabs.
 */
import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { act, renderHook } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useLocalRecording } from '../useLocalRecording';
import { recordingChunkStore } from '../../services/recordingChunkStore';

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported = () => true;

  state = 'inactive';
  ondataavailable: ((evt: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(
    public stream: unknown,
    public options?: unknown,
  ) {
    FakeMediaRecorder.instances.push(this);
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
    this.onstop?.();
  }

  pause() {
    this.state = 'paused';
  }

  resume() {
    this.state = 'recording';
  }

  requestData() {}
  emit(size: number) {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(size)], { type: 'video/webm' }) });
  }
}

const makeStream = () => ({}) as unknown as MediaStream;

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

/** Poll until `check()` passes or the timeout elapses. */
const waitFor = async (check: () => boolean | Promise<boolean>, label: string, timeoutMs = 5000) => {
  const start = Date.now();
  for (;;) {
    if (await check()) return;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

describe('useLocalRecording', () => {
  let origMediaRecorder: unknown;

  beforeEach(() => {
    // jsdom's Blob cannot round-trip through fake-indexeddb; use Node's.
    vi.stubGlobal('Blob', NodeBlob);
    FakeMediaRecorder.instances = [];
    origMediaRecorder = (globalThis as Record<string, unknown>).MediaRecorder;
    (globalThis as Record<string, unknown>).MediaRecorder = FakeMediaRecorder;
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:fake'),
      revokeObjectURL: vi.fn(),
    });
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, ...args: unknown[]) => {
      const el = origCreateElement(tag as never, ...(args as never[])) as HTMLAnchorElement;
      if (tag === 'a') el.click = vi.fn();
      return el as never;
    }) as never);
  });

  afterEach(async () => {
    (globalThis as Record<string, unknown>).MediaRecorder = origMediaRecorder;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    // Clean up any sessions the test left behind.
    for (const session of await recordingChunkStore.listSessions()) {
      await recordingChunkStore.deleteSession(session.id);
    }
  });

  it('streams chunks to IndexedDB and exports on stop without a memory Blob', async () => {
    const { result } = renderHook(() => useLocalRecording({ mimeType: 'video/webm' }, 'green'));
    await act(async () => {
      await result.current.startRecording(makeStream());
    });
    expect(result.current.isRecording).toBe(true);

    await act(async () => {
      FakeMediaRecorder.instances[0].emit(1000);
      FakeMediaRecorder.instances[0].emit(2000);
      await flush();
    });
    expect(result.current.chunkCount).toBe(2);
    expect(result.current.totalSizeMB).toBeCloseTo(3000 / (1024 * 1024), 1);

    const sessions = await recordingChunkStore.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].chunkCount).toBe(2);
    expect(sessions[0].totalBytes).toBe(3000);

    await act(async () => {
      result.current.stopRecording();
      await flush();
    });
    expect(result.current.isRecording).toBe(false);
    // Export consumed and deleted the stored session (async: poll).
    await waitFor(
      async () => (await recordingChunkStore.listSessions()).length === 0,
      'exported session to be deleted',
    );
    expect(await recordingChunkStore.listSessions()).toHaveLength(0);
  });

  it('falls back when a supported encoder rejects startup and removes the empty attempt', async () => {
    vi.spyOn(FakeMediaRecorder.prototype, 'start').mockImplementationOnce(() => {
      throw new DOMException('Encoder unavailable', 'NotSupportedError');
    });
    const { result } = renderHook(() => useLocalRecording());
    await act(async () => {
      await result.current.startRecording(makeStream());
    });

    expect(result.current.isRecording).toBe(true);
    expect(FakeMediaRecorder.instances).toHaveLength(2);
    expect(await recordingChunkStore.listSessions()).toHaveLength(1);

    await act(async () => {
      result.current.stopRecording();
      await flush();
    });
    await waitFor(
      async () => (await recordingChunkStore.listSessions()).length === 0,
      'empty session to be removed',
    );
  });

  it('leaves recording inactive when the requested encoder cannot start', async () => {
    vi.spyOn(FakeMediaRecorder.prototype, 'start').mockImplementation(() => {
      throw new DOMException('Encoder unavailable', 'NotSupportedError');
    });
    const { result } = renderHook(() => useLocalRecording({ mimeType: 'video/webm' }));
    await act(async () => {
      await expect(result.current.startRecording(makeStream())).rejects.toMatchObject({
        name: 'NotSupportedError',
      });
    });

    expect(result.current.isRecording).toBe(false);
    expect(await recordingChunkStore.listSessions()).toHaveLength(0);
  });

  it('surfaces crash-recovered sessions and can export one', async () => {
    // Simulate a tab that died mid-recording.
    const crashed = await recordingChunkStore.createSession('video/webm');
    await recordingChunkStore.appendChunk(crashed.id, new Blob(['data'], { type: 'video/webm' }));

    const { result } = renderHook(() => useLocalRecording({}, 'green'));
    await act(async () => {
      await flush();
    });
    expect(result.current.recoverableRecordings.map((s) => s.id)).toContain(crashed.id);

    await act(async () => {
      await result.current.recoverRecording(crashed.id);
      await flush();
    });
    expect(await recordingChunkStore.getSession(crashed.id)).toBeNull();
  });

  it('can discard a recovered recording without exporting', async () => {
    const crashed = await recordingChunkStore.createSession('video/webm');
    const { result } = renderHook(() => useLocalRecording({}, 'green'));
    await act(async () => {
      await flush();
    });
    expect(result.current.recoverableRecordings).toHaveLength(1);
    await act(async () => {
      await result.current.discardRecovered(crashed.id);
      await flush();
    });
    expect(result.current.recoverableRecordings).toHaveLength(0);
    expect(await recordingChunkStore.getSession(crashed.id)).toBeNull();
  });
});
